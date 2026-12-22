import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { performance } from 'perf_hooks';
import { buildFat32Metadata, planFat32 } from './fat32';
import {
	ReadonlyFilesystem,
	type DirectoryListing,
	type FilePreview,
} from './filesystem';
import { storageVolumes } from './volumes';
import { createEmptyState } from './state';
import type { BusDiagnosis, BusDiagnosticAttempt } from './bus-diagnosis';
import { createBusDiagnosis } from './bus-diagnosis';
import type { CidInfo, ExtCsdInfo, GptPartition } from './protocol';
import {
	BYTES_PER_SECTOR,
	MIB,
	formatBytes,
	parseCid,
	parseExtCsd,
	parseGpt,
	parseMbr,
} from './protocol';
import { UsbDevice, UsbDeviceError, hasUsbDevicePresent } from './usb-device';

interface RawEmmcArea {
	Node?: string;
	Label?: string;
	Cid?: string;
	Model?: string;
	Bytes?: number | string;
	ReadOnly?: boolean;
}

export interface EmmcAreaInfo {
	node: string;
	label: string;
	cid: string;
	model: string;
	bytes: number;
	readOnly: boolean;
	target: string;
}

export interface EmmcRpmbInfo {
	status: string;
	counter?: number;
	result?: number | string;
}

export interface EmmcSnapshot {
	area: EmmcAreaInfo;
	areas: EmmcAreaInfo[];
	cid: CidInfo;
	extCsd: ExtCsdInfo | null;
	partitionTable: 'GPT' | 'MBR' | '';
	partitions: GptPartition[];
	partitionsError?: string;
	rpmb: EmmcRpmbInfo | null;
	rpmbError?: string;
}

export interface FirmwareInfo {
	firmware?: string;
	protocol?: number;
	id?: string;
	boot?: string;
	[key: string]: unknown;
}

export interface A7aLogEntry {
	id: number;
	time: string;
	level: 'info' | 'success' | 'warning' | 'error';
	message: string;
}

export interface A7aProgress {
	label: string;
	completed: number;
	total: number;
	bytesPerSec?: number;
}

export type FormatMode = 'erase' | 'zero' | 'fat32';

export interface FormatResult {
	mode: FormatMode;
	elapsedMs: number;
	filesystem?: 'FAT32';
	partitionStartLba?: number;
	partitionSectors?: number;
	clusterSizeBytes?: number;
	volumeLabel?: string;
	finishedAt: string;
}

export interface SpeedTestResult {
	offsetSector: number;
	sizeBytes: number;
	writeMs: number;
	readMs: number;
	writeMiBPerSec: number;
	readMiBPerSec: number;
	crc32: string;
	verified: boolean;
	cleaned: boolean;
	finishedAt: string;
}

export interface BurnResult {
	fileName: string;
	filePath: string;
	sizeBytes: number;
	writeMs: number;
	verifyMs?: number;
	writeMiBPerSec: number;
	verified: boolean;
	elapsedMs: number;
	finishedAt: string;
}

export interface A7aState {
	connected: boolean;
	busy: boolean;
	backend: 'A7A USB3' | '';
	firmware: FirmwareInfo | null;
	firmwareStatus: Record<string, unknown> | null;
	power: Record<string, unknown> | null;
	emmc: EmmcSnapshot | null;
	error: string;
	progress: A7aProgress | null;
	logs: A7aLogEntry[];
	lastRefresh: string;
	lastFormat: FormatResult | null;
	speedTest: SpeedTestResult | null;
	burnResult: BurnResult | null;
	busDiagnosis: BusDiagnosis | null;
}

const EMPTY_STATE = createEmptyState();

const TEST_PATTERN_TEMPLATE = (() => {
	const block = Buffer.allocUnsafe(4096);
	for (let index = 0; index < block.length; index++) {
		block[index] = ((index * 37) ^ (index >>> 5) ^ 0x5a) & 0xff;
	}
	return block;
})();
const ZERO_CHUNK = Buffer.alloc(1024 * 1024);

export class A7aService {
	private reader = new UsbDevice();
	private state: A7aState = cloneState(EMPTY_STATE);
	private nextLogId = 1;
	private lastIdentity = '';
	private lastProgressEmit = 0;
	private operationCancelled = false;

	constructor(private readonly emit: (state: A7aState) => void) {}

	public getState(): A7aState {
		return cloneState(this.state);
	}

	public async listFiles(
		volumeId: string,
		filePath: string,
	): Promise<DirectoryListing> {
		return this.run('浏览分区文件', async () => {
			const filesystem = await this.openFilesystem(volumeId);
			return filesystem.list(filePath);
		});
	}

	public async previewFile(
		volumeId: string,
		filePath: string,
	): Promise<FilePreview> {
		return this.run('打开分区文件', async () => {
			const filesystem = await this.openFilesystem(volumeId);
			return filesystem.preview(filePath);
		});
	}

	public async exportFile(
		volumeId: string,
		filePath: string,
		destination: string,
	): Promise<void> {
		return this.run('导出分区文件', async () => {
			const filesystem = await this.openFilesystem(volumeId);
			const partial = `${destination}.partial`;
			let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
			let created = false;
			try {
				handle = await fs.open(partial, 'wx');
				created = true;
				let written = 0;
				for await (const chunk of filesystem.file(filePath)) {
					this.checkOperationCancelled();
					let pos = 0;
					while (pos < chunk.length) {
						const { bytesWritten } = await handle.write(
							chunk,
							pos,
							chunk.length - pos,
						);
						if (!bytesWritten) {
							throw new Error('本机文件写入失败');
						}
						pos += bytesWritten;
					}
					written += chunk.length;
					this.reportProgress(`已导出 ${formatBytes(written)}`, 0, 0);
				}
				this.checkOperationCancelled();
				await handle.close();
				handle = undefined;
				await fs.rename(partial, destination);
				this.log(
					`导出 ${filePath} · ${formatBytes(written)} · ${destination}`,
					'success',
				);
			} catch (error) {
				if (handle) {
					await handle.close().catch(() => undefined);
				}
				if (created) {
					await fs.unlink(partial).catch(() => undefined);
				}
				throw error;
			}
		});
	}

	private checkOperationCancelled(): void {
		if (this.operationCancelled) {
			throw new UsbDeviceError('操作已取消', 'CANCELLED');
		}
	}

	private async openFilesystem(volumeId: string): Promise<ReadonlyFilesystem> {
		const emmc = this.requireEmmc();
		const volume = storageVolumes(emmc).find(
			(item) => item.id === volumeId && item.browsable,
		);
		if (!volume) {
			throw new Error('芯片或分区已变更，请重新选择');
		}
		const area = emmc.areas.find((item) => item.node === volume.node);
		if (
			!area ||
			!Number.isSafeInteger(volume.offset) ||
			!Number.isSafeInteger(volume.bytes) ||
			volume.offset < 0 ||
			volume.bytes <= 0 ||
			volume.offset + volume.bytes > area.bytes
		) {
			throw new Error('分区范围无效');
		}
		const filesystem = new ReadonlyFilesystem(async (offset, length) => {
			this.checkOperationCancelled();
			const absolute = volume.offset + offset;
			const aligned = Math.floor(absolute / 512) * 512;
			const end = Math.ceil((absolute + length) / 512) * 512;
			const chunks: Buffer[] = [];
			await this.reader.readRange(
				area.target,
				aligned,
				end - aligned,
				(chunk) => chunks.push(chunk),
			);
			return Buffer.concat(chunks).subarray(
				absolute - aligned,
				absolute - aligned + length,
			);
		}, volume.bytes);
		await filesystem.open();
		return filesystem;
	}

	public async refresh(): Promise<A7aState> {
		if (!this.state.connected && !hasUsbDevicePresent()) {
			return this.getState();
		}
		await this.runPublic('刷新设备信息', () => this.refreshCore());
		return this.getState();
	}

	public async rescanEmmc(): Promise<A7aState> {
		await this.runPublic('重新扫描 eMMC', async () => {
			await this.ensureConnected();
			await this.scanEmmcPrimaryOnly();
		});
		return this.getState();
	}

	public async diagnoseEmmc(): Promise<A7aState> {
		await this.runPublic('1-bit 故障诊断', async () => {
			await this.ensureConnected();
			await this.rebindWithDiagnostics();
		});
		return this.getState();
	}

	public async readImage(
		offsetSector: number,
		lengthMiB: number,
		filePath: string,
	): Promise<A7aState> {
		await this.runPublic('读取镜像', async () => {
			const emmc = this.requireEmmc();
			const offset = safeMultiply(offsetSector, BYTES_PER_SECTOR);
			const length = safeMultiply(lengthMiB, MIB);
			this.validateRange(emmc, offset, length);
			const partialPath = `${filePath}.partial`;
			try {
				const result = await this.reader.readToFile(
					emmc.area.target,
					offset,
					length,
					partialPath,
					(completed, total) =>
						this.reportProgress('读取镜像', completed, total),
				);
				await fs.rename(partialPath, filePath);
				this.reportProgress('读取镜像', length, length);
				this.log(
					`读取 ${formatBytes(length)} 完成，CRC32 ${result.crc32}`,
					'success',
				);
				this.log(`保存至 ${filePath}`);
			} catch (error) {
				await fs.unlink(partialPath).catch(() => undefined);
				throw error;
			}
		});
		return this.getState();
	}

	public async writeImage(
		offsetSector: number,
		filePath: string,
	): Promise<A7aState> {
		await this.runPublic('写入镜像', async () => {
			const emmc = this.requireEmmc();
			const stat = await fs.stat(filePath);
			const offset = safeMultiply(offsetSector, BYTES_PER_SECTOR);
			this.validateRange(emmc, offset, stat.size);
			const result = await this.reader.writeFromFile(
				emmc.area.target,
				offset,
				filePath,
				(completed, total) => this.reportProgress('写入镜像', completed, total),
			);
			this.reportProgress('写入镜像', stat.size, stat.size);
			await this.reader.flush(emmc.area.target);
			this.log(
				`写入 ${formatBytes(stat.size)} 并刷新缓存完成，CRC32 ${result.crc32}`,
				'success',
			);
		});
		return this.getState();
	}

	public async verifyImage(
		offsetSector: number,
		filePath: string,
	): Promise<A7aState> {
		await this.runPublic('校验镜像', async () => {
			const emmc = this.requireEmmc();
			const stat = await fs.stat(filePath);
			const offset = safeMultiply(offsetSector, BYTES_PER_SECTOR);
			this.validateRange(emmc, offset, stat.size);
			const fileSha256 = await hashFileSha256(filePath);
			const deviceHash = createHash('sha256');
			await this.reader.readRange(
				emmc.area.target,
				offset,
				stat.size,
				(chunk, completed, total) => {
					deviceHash.update(chunk);
					this.reportProgress('校验镜像', completed, total);
				},
			);
			const deviceSha256 = deviceHash.digest('hex');
			if (fileSha256.toLowerCase() !== deviceSha256.toLowerCase()) {
				throw new Error(`校验失败：文件 ${fileSha256}，设备 ${deviceSha256}`);
			}
			this.reportProgress('校验镜像', stat.size, stat.size);
			this.log(`校验通过：SHA-256 ${deviceSha256}`, 'success');
		});
		return this.getState();
	}

	public async eraseRange(
		offsetSector: number,
		lengthMiB: number,
	): Promise<A7aState> {
		await this.runPublic('擦除范围', async () => {
			const emmc = this.requireEmmc();
			const offset = safeMultiply(offsetSector, BYTES_PER_SECTOR);
			const length = safeMultiply(lengthMiB, MIB);
			this.validateRange(emmc, offset, length);
			this.progressIndeterminate('擦除范围');
			await this.reader.erase(emmc.area.target, offset, length);
			await this.reader.flush(emmc.area.target);
			this.state.progress = { label: '擦除范围', completed: 1, total: 1 };
			this.emitState();
			this.log(
				`擦除 ${formatBytes(length)} 完成（LBA ${offsetSector}）`,
				'success',
			);
		});
		return this.getState();
	}

	public async formatEmmc(mode: FormatMode): Promise<A7aState> {
		await this.runPublic('格式化 eMMC', async () => {
			const emmc = this.requireEmmc();
			if (emmc.area.readOnly) {
				throw new Error('当前 eMMC USER 区为只读，无法格式化');
			}
			const started = performance.now();
			this.state.lastFormat = null;
			if (mode === 'erase') {
				this.progressIndeterminate('快速擦除');
				await this.reader.erase(emmc.area.target, 0, emmc.area.bytes);
				await this.reader.flush(emmc.area.target);
				const elapsedMs = performance.now() - started;
				this.state.lastFormat = {
					mode,
					elapsedMs,
					finishedAt: new Date().toISOString(),
				};
				this.log(
					`快速擦除完成 · ${formatBytes(emmc.area.bytes)} · ${formatDuration(elapsedMs)}`,
					'success',
				);
				return;
			}

			if (mode === 'zero') {
				const result = await this.reader.writeGenerated(
					emmc.area.target,
					0,
					emmc.area.bytes,
					(_index, _offset, count) =>
						count === ZERO_CHUNK.length
							? ZERO_CHUNK
							: ZERO_CHUNK.subarray(0, count),
					(completed, total) =>
						this.reportProgress('全盘清零', completed, total),
				);
				await this.reader.flush(emmc.area.target);
				const elapsedMs = performance.now() - started;
				this.state.lastFormat = {
					mode,
					elapsedMs,
					finishedAt: new Date().toISOString(),
				};
				this.log(
					`全盘清零完成 · ${formatBytes(emmc.area.bytes)} · ${formatDuration(elapsedMs)} · CRC32 ${result.crc32}`,
					'success',
				);
				return;
			}

			const totalSectors = Math.floor(emmc.area.bytes / BYTES_PER_SECTOR);
			const layout = planFat32(totalSectors);
			this.progressIndeterminate('擦除旧分区');
			await this.reader.erase(emmc.area.target, 0, emmc.area.bytes);
			await this.reader.flush(emmc.area.target);
			const writes = buildFat32Metadata(layout);
			for (let index = 0; index < writes.length; index++) {
				const write = writes[index];
				await this.reader.writeBuffer(
					emmc.area.target,
					write.sectorOffset * BYTES_PER_SECTOR,
					write.data,
				);
				this.reportProgress('写入 FAT32 元数据', index + 1, writes.length);
			}
			await this.reader.flush(emmc.area.target);
			const partition: GptPartition = {
				index: 1,
				name: 'FAT32',
				firstLba: String(layout.partitionStartLba),
				lastLba: String(layout.partitionStartLba + layout.partitionSectors - 1),
				sectors: String(layout.partitionSectors),
				sizeBytes: String(layout.partitionSectors * BYTES_PER_SECTOR),
				sizeDisplay: formatBytes(layout.partitionSectors * BYTES_PER_SECTOR),
			};
			emmc.partitionTable = 'MBR';
			emmc.partitions = [partition];
			const elapsedMs = performance.now() - started;
			this.state.lastFormat = {
				mode,
				elapsedMs,
				filesystem: 'FAT32',
				partitionStartLba: layout.partitionStartLba,
				partitionSectors: layout.partitionSectors,
				clusterSizeBytes: layout.clusterSizeBytes,
				volumeLabel: layout.volumeLabel,
				finishedAt: new Date().toISOString(),
			};
			this.log(
				`FAT32 格式化完成 · 起始 LBA ${layout.partitionStartLba} · 簇 ${formatBytes(layout.clusterSizeBytes)} · ${formatDuration(elapsedMs)}`,
				'success',
			);
		});
		return this.getState();
	}

	public async runSpeedTest(
		offsetSector: number,
		sizeMiB: number,
		cleanup: boolean,
	): Promise<A7aState> {
		await this.runPublic('读写速度测试', async () => {
			const emmc = this.requireEmmc();
			const offset = safeMultiply(offsetSector, BYTES_PER_SECTOR);
			const length = safeMultiply(sizeMiB, MIB);
			this.validateRange(emmc, offset, length);
			this.state.speedTest = null;

			const writeStarted = performance.now();
			const writeThroughput = createLiveThroughput();
			const writeResult = await this.reader.writeGenerated(
				emmc.area.target,
				offset,
				length,
				(_index, _absoluteOffset, count) => buildPatternChunk(count),
				(completed, total) => {
					this.reportProgress(
						'测速写入',
						completed,
						total,
						writeThroughput(completed),
					);
				},
			);
			// CMD_WRITE acknowledges only after the firmware's bounded flush finishes.
			const writeMs = Math.max(0.001, performance.now() - writeStarted);

			const readStarted = performance.now();
			const readThroughput = createLiveThroughput();
			const readResult = await this.reader.readRange(
				emmc.area.target,
				offset,
				length,
				(_chunk, completed, total) =>
					this.reportProgress(
						'测速读取',
						completed,
						total,
						readThroughput(completed),
					),
			);
			const readMs = performance.now() - readStarted;
			const verified = writeResult.crc32 === readResult.crc32;
			const result: SpeedTestResult = {
				offsetSector,
				sizeBytes: length,
				writeMs,
				readMs,
				writeMiBPerSec: throughputMiB(writeMs, length),
				readMiBPerSec: throughputMiB(readMs, length),
				crc32: readResult.crc32,
				verified,
				cleaned: false,
				finishedAt: new Date().toISOString(),
			};
			this.state.speedTest = result;
			if (!verified) {
				throw new Error(
					`测速回读校验失败：写入 CRC32 ${writeResult.crc32}，读取 CRC32 ${readResult.crc32}`,
				);
			}
			if (cleanup) {
				this.progressIndeterminate('清理测试区');
				await this.reader.erase(emmc.area.target, offset, length);
				await this.reader.flush(emmc.area.target);
				result.cleaned = true;
				this.state.speedTest = { ...result };
			}
			this.log(
				`测速完成 · ${formatBytes(length)} · 写入 ${result.writeMiBPerSec.toFixed(1)} MiB/s · 读取 ${result.readMiBPerSec.toFixed(1)} MiB/s${cleanup ? ' · 测试区已擦除' : ''}`,
				'success',
			);
		});
		return this.getState();
	}

	public async burnImage(filePath: string, verify: boolean): Promise<A7aState> {
		await this.runPublic('烧录镜像', async () => {
			const emmc = this.requireEmmc();
			const stat = await fs.stat(filePath);
			this.validateRange(emmc, 0, stat.size);
			this.state.burnResult = null;
			const totalWork = verify ? stat.size * 2 : stat.size;
			const started = performance.now();
			const writeStarted = performance.now();
			await this.reader.writeFromFile(
				emmc.area.target,
				0,
				filePath,
				(completed) => this.reportProgress('写入镜像', completed, totalWork),
			);
			await this.reader.flush(emmc.area.target);
			const writeMs = performance.now() - writeStarted;
			let verifyMs: number | undefined;
			let verified = false;
			if (verify) {
				const verifyStarted = performance.now();
				const fileSha256 = await hashFileSha256(filePath);
				const deviceHash = createHash('sha256');
				await this.reader.readRange(
					emmc.area.target,
					0,
					stat.size,
					(chunk, completed, total) => {
						deviceHash.update(chunk);
						this.reportProgress(
							'校验镜像',
							stat.size + completed,
							stat.size + total,
						);
					},
				);
				const deviceSha256 = deviceHash.digest('hex');
				if (fileSha256.toLowerCase() !== deviceSha256.toLowerCase()) {
					throw new Error(
						`烧录校验失败：文件 ${fileSha256}，设备 ${deviceSha256}`,
					);
				}
				verifyMs = performance.now() - verifyStarted;
				verified = true;
			}
			const elapsedMs = performance.now() - started;
			const fileName = filePath.split(/[\\/]/).pop() || filePath;
			this.state.burnResult = {
				fileName,
				filePath,
				sizeBytes: stat.size,
				writeMs,
				verifyMs,
				writeMiBPerSec: throughputMiB(writeMs, stat.size),
				verified,
				elapsedMs,
				finishedAt: new Date().toISOString(),
			};
			this.log(
				`烧录完成 · ${fileName} · ${formatBytes(stat.size)} · 写入 ${this.state.burnResult.writeMiBPerSec.toFixed(1)} MiB/s${verified ? ' · SHA-256 校验通过' : ''} · ${formatDuration(elapsedMs)}`,
				'success',
			);
		});
		return this.getState();
	}

	public cancel(): A7aState {
		if (this.state.busy) {
			this.operationCancelled = true;
			this.reader.cancelPending();
		}
		return this.getState();
	}

	public clearLogs(): A7aState {
		this.state.logs = [];
		this.emitState();
		return this.getState();
	}

	public async disconnect(): Promise<A7aState> {
		if (this.state.busy) {
			return this.getState();
		}
		await this.reader.close();
		this.state = cloneState(EMPTY_STATE);
		this.lastIdentity = '';
		this.emitState();
		return this.getState();
	}

	private async runPublic(
		label: string,
		task: () => Promise<void>,
	): Promise<void> {
		if (this.state.busy) {
			return;
		}
		try {
			await this.run(label, task);
		} catch {
			// run() records the error in the snapshot returned to the renderer.
		}
	}

	private async run<T>(label: string, task: () => Promise<T>): Promise<T> {
		if (this.state.busy) {
			throw new Error('已有操作正在执行');
		}
		this.state.busy = true;
		this.operationCancelled = false;
		this.state.progress = { label, completed: 0, total: 0 };
		this.state.error = '';
		this.lastProgressEmit = 0;
		this.emitState();
		try {
			return await task();
		} catch (error) {
			const message = errorMessage(error);
			if (isCancelled(error)) {
				this.log('操作已取消', 'warning');
			} else {
				this.state.error = message;
				this.log(message, 'error');
				if (
					error instanceof UsbDeviceError &&
					error.code !== 'PROTOCOL_ERROR'
				) {
					await this.reader.close();
					this.state.connected = false;
					this.state.backend = '';
					this.clearChipSnapshot();
				}
			}
			throw error;
		} finally {
			this.state.busy = false;
			this.state.progress = null;
			this.emitState();
		}
	}

	private async ensureConnected(): Promise<void> {
		const deadline = Date.now() + 4000;
		let lastError: unknown;
		while (Date.now() < deadline) {
			try {
				await this.reader.connect();
				this.state.connected = true;
				this.state.backend = 'A7A USB3';
				return;
			} catch (error) {
				lastError = error;
				if (
					error instanceof UsbDeviceError &&
					error.code === 'DEVICE_NOT_FOUND' &&
					Date.now() >= deadline
				) {
					throw error;
				}
				await sleep(250);
			}
		}
		throw lastError instanceof Error
			? lastError
			: new Error('A7A USB3 设备未恢复');
	}

	private async scanEmmcPrimaryOnly(): Promise<void> {
		this.state.busDiagnosis = null;
		const candidate = { width: 8 as const, hz: 200_000_000, isp: true };
		this.state.progress = { label: '检测 8-bit eMMC', completed: 0, total: 0 };
		this.emitState();
		this.log('扫描 eMMC · 8-bit · 200 MHz · ISP');
		const attempt = await this.runConfigureAttempt(candidate);
		if (attempt.discovered) {
			const diagnosis = createBusDiagnosis(8, [attempt], attempt);
			this.state.busDiagnosis = diagnosis;
			this.lastIdentity = '';
			await this.refreshCore();
			this.log(`总线诊断：${diagnosis.headline}`, 'success');
			return;
		}

		this.clearChipSnapshot();
		this.state.connected = this.reader.isConnected;
		this.state.backend = this.reader.isConnected ? 'A7A USB3' : '';
		this.state.progress = { label: '扫描完成', completed: 1, total: 1 };
		this.emitState();
		this.log(
			`未检测到 eMMC${attempt.error ? `：${compactError(attempt.error)}` : ''}`,
			'warning',
		);
	}

	private async rebindWithDiagnostics(): Promise<void> {
		const currentWidth = this.state.emmc?.extCsd?.busWidthBits;
		const primaryWidth = currentWidth === 4 ? 4 : 8;
		const candidates: Array<{ width: 1 | 4 | 8; hz: number; isp: boolean }> =
			primaryWidth === 4
				? [
						{ width: 4, hz: 50_000_000, isp: true },
						{ width: 1, hz: 12_000_000, isp: false },
						{ width: 1, hz: 4_000_000, isp: false },
						{ width: 1, hz: 1_000_000, isp: false },
						{ width: 1, hz: 400_000, isp: false },
					]
				: [
						{ width: 8, hz: 200_000_000, isp: true },
						{ width: 1, hz: 12_000_000, isp: false },
						{ width: 1, hz: 4_000_000, isp: false },
						{ width: 1, hz: 1_000_000, isp: false },
						{ width: 1, hz: 400_000, isp: false },
					];
		const attempts: BusDiagnosticAttempt[] = [];
		let active: BusDiagnosticAttempt | undefined;
		this.state.busDiagnosis = null;
		for (const candidate of candidates) {
			const busLabel = `${candidate.width}-bit · ${candidate.hz / 1_000_000} MHz${candidate.isp ? ' · ISP' : ''}`;
			this.state.progress = {
				label: `尝试 ${busLabel}`,
				completed: 0,
				total: 0,
			};
			this.emitState();
			this.log(`尝试 eMMC ${busLabel}`);
			const attempt = await this.runConfigureAttempt(candidate);
			attempts.push(attempt);
			if (attempt.discovered) {
				active = attempt;
				this.log(`eMMC ${busLabel} 识别成功`, 'success');
				break;
			}
			const detail = attempt.error ? `：${compactError(attempt.error)}` : '';
			this.log(`eMMC ${busLabel} 失败${detail}`, 'warning');
		}

		const diagnosis = createBusDiagnosis(primaryWidth, attempts, active);
		this.state.busDiagnosis = diagnosis;
		if (!active) {
			this.clearChipSnapshot();
			this.state.connected = this.reader.isConnected;
			this.state.backend = this.reader.isConnected ? 'A7A USB3' : '';
			this.state.progress = { label: '诊断完成', completed: 1, total: 1 };
			this.emitState();
			this.log(
				`总线诊断：${diagnosis.headline}。${diagnosis.summary}`,
				'error',
			);
			return;
		}

		await this.refreshCore();
		this.log(
			`总线诊断：${diagnosis.headline}。${diagnosis.summary}`,
			diagnosis.status === 'healthy' ? 'success' : 'warning',
		);
	}

	private clearChipSnapshot(): void {
		this.state.emmc = null;
		this.state.lastFormat = null;
		this.state.speedTest = null;
		this.state.burnResult = null;
		this.lastIdentity = '';
	}

	private async runConfigureAttempt(candidate: {
		width: 1 | 4 | 8;
		hz: number;
		isp: boolean;
	}): Promise<BusDiagnosticAttempt> {
		let configureOk = false;
		let error = '';
		let usbReset = false;
		try {
			await this.reader.execute('emmc.configure', {
				isp: candidate.isp,
				hz: candidate.hz,
				clockOnly: false,
				busWidth: candidate.width,
			});
			configureOk = true;
		} catch (caught) {
			error = errorMessage(caught);
			usbReset = looksLikeUsbReset(caught, error);
			if (!usbReset && !isProtocolFailure(caught)) {
				await this.closeReaderQuietly();
				this.state.connected = false;
				this.state.backend = '';
			}
		}

		if (usbReset || !this.reader.isConnected) {
			try {
				await this.reconnectAfterUsbCycle();
			} catch (caught) {
				return {
					...candidate,
					configureOk,
					usbReset: true,
					discovered: false,
					error: joinErrors(error, errorMessage(caught)),
				};
			}
		}

		let areas: EmmcAreaInfo[] = [];
		try {
			areas = await this.discoverEmmcAreas();
		} catch (caught) {
			if (!usbReset) {
				usbReset = true;
				error = joinErrors(error, errorMessage(caught));
				try {
					await this.reconnectAfterUsbCycle();
					areas = await this.discoverEmmcAreas();
				} catch (reconnectError) {
					return {
						...candidate,
						configureOk,
						usbReset: true,
						discovered: false,
						error: joinErrors(error, errorMessage(reconnectError)),
					};
				}
			} else {
				return {
					...candidate,
					configureOk,
					usbReset: true,
					discovered: false,
					error: joinErrors(error, errorMessage(caught)),
				};
			}
		}

		const discovered = areas.some(
			(area) => area.label.toUpperCase() === 'USER',
		);
		return {
			...candidate,
			configureOk,
			usbReset,
			discovered,
			error: discovered ? undefined : error || '未发现 eMMC USER 区',
		};
	}

	private async discoverEmmcAreas(): Promise<EmmcAreaInfo[]> {
		const discovered = await this.reader.execute<
			RawEmmcArea[] | { areas?: RawEmmcArea[] }
		>('emmc.discover');
		const rawAreas = Array.isArray(discovered)
			? discovered
			: Array.isArray(discovered?.areas)
				? discovered.areas
				: [];
		return rawAreas
			.map(mapArea)
			.filter((item) => item.node && item.cid.length === 32);
	}

	private async reconnectAfterUsbCycle(): Promise<void> {
		await this.closeReaderQuietly();
		this.reader = new UsbDevice();
		this.state.connected = false;
		this.state.backend = '';
		this.state.progress = {
			label: '等待 A7A USB3 恢复',
			completed: 0,
			total: 0,
		};
		this.emitState();
		await sleep(250);
		const deadline = Date.now() + 9000;
		while (Date.now() < deadline) {
			if (hasUsbDevicePresent()) {
				try {
					await this.reader.connect();
					this.state.connected = true;
					this.state.backend = 'A7A USB3';
					return;
				} catch {
					// The composite gadget may still be re-enumerating.
				}
			}
			await sleep(200);
		}
		throw new Error('eMMC 重新配置后 A7A USB3 未恢复，请断电重启开发板');
	}

	private async closeReaderQuietly(): Promise<void> {
		const reader = this.reader;
		try {
			await reader.close();
		} catch {
			// The old handle is expected to be invalid after a gadget reset.
		}
	}

	private async refreshCore(): Promise<void> {
		await this.ensureConnected();
		this.state.error = '';
		const info = await this.reader.execute<FirmwareInfo>('info');
		this.state.firmware = info && typeof info === 'object' ? info : null;

		try {
			this.state.firmwareStatus =
				await this.reader.execute<Record<string, unknown>>('firmware.status');
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.firmwareStatus = null;
		}
		try {
			this.state.power =
				await this.reader.execute<Record<string, unknown>>('power.status');
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.power = null;
		}

		let rawAreas: RawEmmcArea[] = [];
		try {
			const discovered = await this.reader.execute<
				RawEmmcArea[] | { areas?: RawEmmcArea[] }
			>('emmc.discover');
			rawAreas = Array.isArray(discovered)
				? discovered
				: Array.isArray(discovered?.areas)
					? discovered.areas
					: [];
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.busDiagnosis = null;
			this.clearChipSnapshot();
			this.log('已连接 A7A USB3，未检测到 eMMC', 'warning');
			this.state.lastRefresh = new Date().toISOString();
			return;
		}

		const areas = rawAreas
			.map(mapArea)
			.filter((item) => item.node && item.cid.length === 32);
		const userArea = areas.find((area) => area.label.toUpperCase() === 'USER');
		if (!userArea) {
			this.state.busDiagnosis = null;
			this.clearChipSnapshot();
			this.log('A7A USB3 没有返回 eMMC USER 区', 'warning');
			this.state.lastRefresh = new Date().toISOString();
			return;
		}

		const parsedCid = parseCid(userArea.cid);
		let parsedExtCsd: ExtCsdInfo | null = null;
		this.state.progress = { label: '读取 EXT_CSD', completed: 0, total: 0 };
		this.emitState();
		try {
			const extRaw = await this.reader.execute<unknown>(
				'emmc.maintain',
				emmcArgs(userArea, 'read-ext', 0),
			);
			const extText = stringifyControlValue(extRaw);
			const match = /EXT_CSD=([0-9a-f]{1024})/i.exec(extText);
			if (!match) {
				throw new Error('固件没有返回完整的 512 字节 EXT_CSD');
			}
			parsedExtCsd = parseExtCsd(match[1]);
		} catch (error) {
			if (
				!isProtocolFailure(error) &&
				!(error instanceof Error && error.message.includes('EXT_CSD'))
			) {
				throw error;
			}
			this.log(`EXT_CSD 暂不可用：${errorMessage(error)}`, 'warning');
		}

		let partitions: GptPartition[] = [];
		let partitionTable: EmmcSnapshot['partitionTable'] = '';
		let partitionsError: string | undefined;
		const headerLength = Math.min(
			65536,
			userArea.bytes - (userArea.bytes % BYTES_PER_SECTOR),
		);
		if (headerLength >= 34 * BYTES_PER_SECTOR) {
			const headerChunks: Buffer[] = [];
			try {
				this.state.progress = { label: '读取分区表', completed: 0, total: 0 };
				this.emitState();
				await this.reader.readRange(userArea.target, 0, headerLength, (chunk) =>
					headerChunks.push(chunk),
				);
				const header = Buffer.concat(headerChunks, headerLength);
				partitions = parseGpt(header);
				if (partitions.length > 0) {
					partitionTable = 'GPT';
				} else {
					partitions = parseMbr(header);
					if (partitions.length > 0) {
						partitionTable = 'MBR';
					}
				}
			} catch (error) {
				if (!isProtocolFailure(error)) {
					throw error;
				}
				partitionsError = errorMessage(error);
			}
		}

		let rpmb: EmmcRpmbInfo | null = null;
		let rpmbError: string | undefined;
		try {
			const raw = await this.reader.execute<unknown>(
				'emmc.maintain',
				emmcArgs(userArea, 'read-rpmb-counter', 0),
			);
			rpmb = normalizeRpmb(raw);
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			rpmbError = errorMessage(error);
		}

		this.state.emmc = {
			area: userArea,
			areas,
			cid: parsedCid,
			extCsd: parsedExtCsd,
			partitionTable,
			partitions,
			partitionsError,
			rpmb,
			rpmbError,
		};
		this.state.lastRefresh = new Date().toISOString();

		const identity = `${userArea.node}:${userArea.cid}`;
		if (identity !== this.lastIdentity) {
			this.lastIdentity = identity;
			this.state.lastFormat = null;
			this.state.speedTest = null;
			this.state.burnResult = null;
			this.log(
				`识别 eMMC：${parsedCid.manufacturer} ${userArea.model || parsedCid.productName} · ${formatBytes(userArea.bytes)}`,
				'success',
			);
			if (parsedExtCsd) {
				const fallback =
					this.state.busDiagnosis?.status === 'fallback'
						? this.state.busDiagnosis
						: null;
				const busMode = fallback
					? `${fallback.activeWidth}-bit · ${(fallback.activeHz ?? 0) / 1_000_000} MHz（诊断降级）`
					: `${parsedExtCsd.interfaceMode} ${parsedExtCsd.busWidthBits}-bit`;
				this.log(
					`${parsedExtCsd.mmcVersion} · ${busMode} · ${Math.floor(parsedExtCsd.capacityBytes / BYTES_PER_SECTOR)} sectors`,
				);
			}
			if (partitions.length > 0) {
				this.log(`${partitionTable}：发现 ${partitions.length} 个分区`);
			}
		}
		if (partitionsError) {
			this.log(`分区表读取失败：${partitionsError}`, 'warning');
		}
		if (rpmbError) {
			this.log(`RPMB counter：${rpmbError}`, 'warning');
		}
		this.state.progress = { label: '读取完成', completed: 1, total: 1 };
		this.emitState();
	}

	private requireEmmc(): EmmcSnapshot {
		if (!this.state.emmc) {
			throw new Error('当前没有已识别的 eMMC');
		}
		return this.state.emmc;
	}

	private validateRange(
		emmc: EmmcSnapshot,
		offset: number,
		length: number,
	): void {
		if (
			!Number.isSafeInteger(offset) ||
			!Number.isSafeInteger(length) ||
			offset < 0 ||
			length <= 0 ||
			offset % BYTES_PER_SECTOR !== 0 ||
			length % BYTES_PER_SECTOR !== 0
		) {
			throw new Error('偏移和长度必须是 512 字节的正整数倍');
		}
		if (offset + length > emmc.area.bytes) {
			throw new Error(
				`范围超出 eMMC USER 区容量 ${formatBytes(emmc.area.bytes)}`,
			);
		}
	}

	private progressIndeterminate(label: string): void {
		this.state.progress = { label, completed: 0, total: 0 };
		this.emitState();
	}

	private reportProgress(
		label: string,
		completed: number,
		total: number,
		bytesPerSec?: number,
	): void {
		const now = Date.now();
		if (completed < total && now - this.lastProgressEmit < 80) {
			return;
		}
		this.lastProgressEmit = now;
		this.state.progress = { label, completed, total, bytesPerSec };
		this.emitState();
	}

	private log(message: string, level: A7aLogEntry['level'] = 'info'): void {
		const next = {
			id: this.nextLogId++,
			time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
			level,
			message,
		};
		const logs = [...this.state.logs, next];
		this.state.logs = logs.length > 200 ? logs.slice(-200) : logs;
		this.emitState();
	}

	private emitState(): void {
		this.emit(cloneState(this.state));
	}
}

function mapArea(area: RawEmmcArea): EmmcAreaInfo {
	const node = String(area.Node ?? '');
	const cid = String(area.Cid ?? '').toLowerCase();
	return {
		node,
		label: String(area.Label ?? ''),
		cid,
		model: String(area.Model ?? ''),
		bytes: Number(area.Bytes ?? 0),
		readOnly: Boolean(area.ReadOnly),
		target: `emmc:${node}:${cid}`,
	};
}

function emmcArgs(
	area: EmmcAreaInfo,
	action: string,
	bootPartition: number,
): Record<string, unknown> {
	return {
		node: area.node,
		cid: area.cid,
		capacity: area.bytes,
		action,
		lease: '',
		offset: 0,
		length: 0,
		changes: [],
		bootPartition,
	};
}

function cloneState(state: A7aState): A7aState {
	return JSON.parse(JSON.stringify(state)) as A7aState;
}

function safeMultiply(a: number, b: number): number {
	if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0) {
		throw new Error('数值超出范围');
	}
	const value = a * b;
	if (!Number.isSafeInteger(value)) {
		throw new Error('数值超出范围');
	}
	return value;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function joinErrors(first: string, second: string): string {
	return first ? `${first}; ${second}` : second;
}

function compactError(message: string): string {
	const lines = message
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const line = lines[lines.length - 1] || message;
	return line.length > 150 ? `${line.slice(0, 150)}…` : line;
}

function looksLikeUsbReset(error: unknown, message: string): boolean {
	if (error instanceof UsbDeviceError && error.code === 'USB_ERROR') {
		return true;
	}
	return /魔数不匹配|request_id 不匹配|LIBUSB|USB 写入失败|USB 读取失败|操作已取消/.test(
		message,
	);
}

function sleep(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function throughputMiB(elapsedMs: number, bytes: number): number {
	if (elapsedMs <= 0) {
		return 0;
	}
	return bytes / MIB / (elapsedMs / 1000);
}

function createLiveThroughput(): (bytes: number) => number {
	const started = performance.now();
	const samples = [{ time: started, bytes: 0 }];
	let anchorIndex = 0;
	return (bytes: number) => {
		const now = performance.now();
		if (now - started < 160) {
			return 0;
		}
		samples.push({ time: now, bytes });
		const cutoff = now - 500;
		while (
			anchorIndex + 1 < samples.length &&
			samples[anchorIndex + 1].time <= cutoff
		) {
			anchorIndex++;
		}
		const anchor = samples[anchorIndex];
		if (anchorIndex > 96) {
			samples.splice(0, anchorIndex);
			anchorIndex = 0;
		}
		const elapsed = (now - anchor.time) / 1000;
		return elapsed > 0 ? Math.max(0, bytes - anchor.bytes) / elapsed : 0;
	};
}

function formatDuration(milliseconds: number): string {
	if (milliseconds < 1000) {
		return `${Math.round(milliseconds)} ms`;
	}
	const seconds = milliseconds / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(1)} s`;
	}
	const minutes = Math.floor(seconds / 60);
	return `${minutes} 分 ${Math.round(seconds % 60)} 秒`;
}

function buildPatternChunk(count: number): Buffer {
	const chunk = Buffer.allocUnsafe(count);
	for (let offset = 0; offset < count; offset += TEST_PATTERN_TEMPLATE.length) {
		TEST_PATTERN_TEMPLATE.copy(
			chunk,
			offset,
			0,
			Math.min(TEST_PATTERN_TEMPLATE.length, count - offset),
		);
	}
	return chunk;
}

function isProtocolFailure(error: unknown): boolean {
	return error instanceof UsbDeviceError && error.code === 'PROTOCOL_ERROR';
}

function isCancelled(error: unknown): boolean {
	return error instanceof UsbDeviceError && error.code === 'CANCELLED';
}

async function hashFileSha256(filePath: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(filePath)) {
		hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return hash.digest('hex');
}

function unwrapJson(value: unknown): unknown {
	let current = value;
	for (let index = 0; index < 3 && typeof current === 'string'; index++) {
		const text = current.trim();
		if (
			text.length < 2 ||
			!(
				(text.startsWith('{') && text.endsWith('}')) ||
				(text.startsWith('[') && text.endsWith(']'))
			)
		) {
			break;
		}
		try {
			current = JSON.parse(text);
		} catch {
			break;
		}
	}
	return current;
}

function stringifyControlValue(value: unknown): string {
	const unwrapped = unwrapJson(value);
	if (typeof unwrapped === 'string') {
		return unwrapped;
	}
	if (unwrapped && typeof unwrapped === 'object') {
		const record = unwrapped as Record<string, unknown>;
		if (typeof record.output === 'string') {
			return record.output;
		}
	}
	return JSON.stringify(unwrapped);
}

function normalizeRpmb(raw: unknown): EmmcRpmbInfo {
	const value = unwrapJson(raw);
	if (!value || typeof value !== 'object') {
		return { status: typeof value === 'string' ? value : 'unknown' };
	}
	const record = value as Record<string, unknown>;
	const counter = Number(record.counter ?? record.RPMB_COUNTER);
	const result = record.result ?? record.RPMB_RESULT;
	return {
		status: String(
			record.status ??
				record.RPMB_STATUS ??
				(Number.isFinite(counter) ? 'ok' : 'unknown'),
		),
		counter: Number.isFinite(counter) ? counter : undefined,
		result:
			typeof result === 'string' || typeof result === 'number'
				? result
				: undefined,
	};
}
