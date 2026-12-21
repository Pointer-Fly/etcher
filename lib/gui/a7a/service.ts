import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import type { CidInfo, ExtCsdInfo, GptPartition } from './protocol';
import {
	BYTES_PER_SECTOR,
	MIB,
	formatBytes,
	parseCid,
	parseExtCsd,
	parseGpt,
} from './protocol';
import { SkufsDevice, SkufsDeviceError } from './skufs-device';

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
}

export interface A7aState {
	connected: boolean;
	busy: boolean;
	backend: 'SKUFS 006' | '';
	firmware: FirmwareInfo | null;
	firmwareStatus: Record<string, unknown> | null;
	power: Record<string, unknown> | null;
	emmc: EmmcSnapshot | null;
	error: string;
	progress: A7aProgress | null;
	logs: A7aLogEntry[];
	lastRefresh: string;
}

const EMPTY_STATE: A7aState = {
	connected: false,
	busy: false,
	backend: '',
	firmware: null,
	firmwareStatus: null,
	power: null,
	emmc: null,
	error: '',
	progress: null,
	logs: [],
	lastRefresh: '',
};

export class A7aService {
	private reader = new SkufsDevice();
	private state: A7aState = cloneState(EMPTY_STATE);
	private nextLogId = 1;
	private lastIdentity = '';
	private lastProgressEmit = 0;

	constructor(private readonly emit: (state: A7aState) => void) {}

	public getState(): A7aState {
		return cloneState(this.state);
	}

	public async refresh(): Promise<A7aState> {
		await this.runPublic('刷新设备信息', () => this.refreshCore());
		return this.getState();
	}

	public async rescanEmmc(): Promise<A7aState> {
		await this.runPublic('重新枚举 eMMC', async () => {
			await this.ensureConnected();
			const width = this.state.emmc?.extCsd?.busWidthBits || 8;
			const hz = width === 1 ? 12_000_000 : 200_000_000;
			this.log(`重新绑定 eMMC 控制器（${width}-bit / ${hz / 1_000_000} MHz）`);
			try {
				await this.reader.execute('emmc.configure', {
					isp: hz === 200_000_000,
					hz,
					clockOnly: false,
					busWidth: width,
				});
			} catch (error) {
				if (!isProtocolFailure(error)) {
					throw error;
				}
				this.log(`eMMC 重新枚举：${errorMessage(error)}`, 'warning');
			}
			this.lastIdentity = '';
			await this.refreshCore();
		});
		return this.getState();
	}

	public async readImage(offsetSector: number, lengthMiB: number, filePath: string): Promise<A7aState> {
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
					(completed, total) => this.reportProgress('读取镜像', completed, total),
				);
				await fs.rename(partialPath, filePath);
				this.reportProgress('读取镜像', length, length);
				this.log(`读取 ${formatBytes(length)} 完成，CRC32 ${result.crc32}`, 'success');
				this.log(`保存至 ${filePath}`);
			} catch (error) {
				await fs.unlink(partialPath).catch(() => undefined);
				throw error;
			}
		});
		return this.getState();
	}

	public async writeImage(offsetSector: number, filePath: string): Promise<A7aState> {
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
			this.log(`写入 ${formatBytes(stat.size)} 并刷新缓存完成，CRC32 ${result.crc32}`, 'success');
		});
		return this.getState();
	}

	public async verifyImage(offsetSector: number, filePath: string): Promise<A7aState> {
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

	public async eraseRange(offsetSector: number, lengthMiB: number): Promise<A7aState> {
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
			this.log(`擦除 ${formatBytes(length)} 完成（LBA ${offsetSector}）`, 'success');
		});
		return this.getState();
	}

	public cancel(): A7aState {
		if (this.state.busy) {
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

	private async runPublic(label: string, task: () => Promise<void>): Promise<void> {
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
				if (error instanceof SkufsDeviceError && error.code !== 'PROTOCOL_ERROR') {
					await this.reader.close();
					this.state.connected = false;
					this.state.backend = '';
					this.state.emmc = null;
					this.lastIdentity = '';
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
		await this.reader.connect();
		this.state.connected = true;
		this.state.backend = 'SKUFS 006';
	}

	private async refreshCore(): Promise<void> {
		await this.ensureConnected();
		this.state.error = '';
		const info = await this.reader.execute<FirmwareInfo>('info');
		this.state.firmware = info && typeof info === 'object' ? info : null;

		try {
			this.state.firmwareStatus = await this.reader.execute<Record<string, unknown>>('firmware.status');
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.firmwareStatus = null;
		}
		try {
			this.state.power = await this.reader.execute<Record<string, unknown>>('power.status');
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.power = null;
		}

		let rawAreas: RawEmmcArea[] = [];
		try {
			const discovered = await this.reader.execute<RawEmmcArea[] | { areas?: RawEmmcArea[] }>('emmc.discover');
			rawAreas = Array.isArray(discovered)
				? discovered
				: Array.isArray(discovered?.areas)
					? discovered.areas
					: [];
		} catch (error) {
			if (!isProtocolFailure(error)) {
				throw error;
			}
			this.state.emmc = null;
			this.lastIdentity = '';
			this.log('已连接 SKUFS 006，未检测到 eMMC', 'warning');
			this.state.lastRefresh = new Date().toISOString();
			return;
		}

		const areas = rawAreas.map(mapArea).filter((item) => item.node && item.cid.length === 32);
		const userArea = areas.find((area) => area.label.toUpperCase() === 'USER');
		if (!userArea) {
			this.state.emmc = null;
			this.lastIdentity = '';
			this.log('SKUFS 006 没有返回 eMMC USER 区', 'warning');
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
			if (!isProtocolFailure(error) && !(error instanceof Error && error.message.includes('EXT_CSD'))) {
				throw error;
			}
			this.log(`EXT_CSD 暂不可用：${errorMessage(error)}`, 'warning');
		}

		let partitions: GptPartition[] = [];
		let partitionsError: string | undefined;
		const headerLength = Math.min(65536, userArea.bytes - (userArea.bytes % BYTES_PER_SECTOR));
		if (headerLength >= 34 * BYTES_PER_SECTOR) {
			const headerChunks: Buffer[] = [];
			try {
				this.state.progress = { label: '读取分区表', completed: 0, total: 0 };
				this.emitState();
				await this.reader.readRange(userArea.target, 0, headerLength, (chunk) => headerChunks.push(chunk));
				partitions = parseGpt(Buffer.concat(headerChunks, headerLength));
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
			partitions,
			partitionsError,
			rpmb,
			rpmbError,
		};
		this.state.lastRefresh = new Date().toISOString();

		const identity = `${userArea.node}:${userArea.cid}`;
		if (identity !== this.lastIdentity) {
			this.lastIdentity = identity;
			this.log(
				`识别 eMMC：${parsedCid.manufacturer} ${userArea.model || parsedCid.productName} · ${formatBytes(userArea.bytes)}`,
				'success',
			);
			if (parsedExtCsd) {
				this.log(
					`${parsedExtCsd.mmcVersion} · ${parsedExtCsd.interfaceMode} ${parsedExtCsd.busWidthBits}-bit · ${Math.floor(parsedExtCsd.capacityBytes / BYTES_PER_SECTOR)} sectors`,
				);
			}
			if (partitions.length > 0) {
				this.log(`GPT：发现 ${partitions.length} 个分区`);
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

	private validateRange(emmc: EmmcSnapshot, offset: number, length: number): void {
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
			throw new Error(`范围超出 eMMC USER 区容量 ${formatBytes(emmc.area.bytes)}`);
		}
	}

	private progressIndeterminate(label: string): void {
		this.state.progress = { label, completed: 0, total: 0 };
		this.emitState();
	}

	private reportProgress(label: string, completed: number, total: number): void {
		const now = Date.now();
		if (completed < total && now - this.lastProgressEmit < 80) {
			return;
		}
		this.lastProgressEmit = now;
		this.state.progress = { label, completed, total };
		this.emitState();
	}

	private log(message: string, level: A7aLogEntry['level'] = 'info'): void {
		this.state.logs = [
			{
				id: this.nextLogId++,
				time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
				level,
				message,
			},
			...this.state.logs,
		].slice(0, 200);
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

function emmcArgs(area: EmmcAreaInfo, action: string, bootPartition: number): Record<string, unknown> {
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

function isProtocolFailure(error: unknown): boolean {
	return error instanceof SkufsDeviceError && error.code === 'PROTOCOL_ERROR';
}

function isCancelled(error: unknown): boolean {
	return error instanceof SkufsDeviceError && error.code === 'CANCELLED';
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
			!((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']')))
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
		status: String(record.status ?? record.RPMB_STATUS ?? (Number.isFinite(counter) ? 'ok' : 'unknown')),
		counter: Number.isFinite(counter) ? counter : undefined,
		result: typeof result === 'string' || typeof result === 'number' ? result : undefined,
	};
}
