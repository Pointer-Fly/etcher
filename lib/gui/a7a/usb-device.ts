import { promises as fs } from 'fs';
import { createHash } from 'crypto';
import { Crc32 } from './protocol';

type UsbModule = typeof import('usb');
let loadedUsb: UsbModule | null = null;

function getUsb(): UsbModule {
	if (!loadedUsb) {
		loadedUsb = require('usb') as UsbModule;
	}
	return loadedUsb;
}

export function hasUsbDevicePresent(): boolean {
	try {
		return (getUsb().getDeviceList() as unknown as DeviceLike[]).some(
			(device) =>
				device.deviceDescriptor.idVendor === 0x1d6b &&
				device.deviceDescriptor.idProduct === 0x0107,
		);
	} catch {
		return false;
	}
}

const REQUEST_HEADER = 32;
const RESPONSE_HEADER = 24;
const MAGIC_REQUEST = 'SKUO';
const MAGIC_RESPONSE = 'SKR1';
const CMD_PING = 0;
const CMD_EXEC = 1;
const CMD_READ = 2;
const CMD_WRITE = 3;
const CMD_ERASE = 4;
const CMD_FLUSH = 5;
const CMD_TEST_PUSH = 6;
const MAX_CONTROL_PAYLOAD = 4096;
const IO_CHUNK = 1024 * 1024;
const READ_QUEUE_DEPTH = 4;
// Raw reads have no firmware cancel frame; each command is bounded so a
// cancelled read can drain its remainder and keep the next command aligned.
const READ_SEGMENT_BYTES = 256 * 1024 * 1024;
const STREAM_CANCEL_FRAME = Buffer.from([0xff, 0xff, 0xff, 0xff]);
// Existing board handshake bytes are part of the wire contract.
const FIRMWARE_SIGNATURE = Buffer.from('534b55465f4f50454e5f303036', 'hex');

interface EndpointDescriptorLike {
	bmAttributes: number;
	wMaxPacketSize: number;
}

interface EndpointLike {
	address: number;
	descriptor?: EndpointDescriptorLike;
	endpointDescriptor?: EndpointDescriptorLike;
	timeout?: number;
	transferAsync(length: number): Promise<Buffer | undefined>;
	transferAsync(buffer: Buffer): Promise<number>;
	transferWithZLP?(buffer: Buffer, callback: (error?: Error) => void): void;
}

interface InterfaceLike {
	interfaceNumber: number;
	endpoints: EndpointLike[];
	claim(): void;
	release(closeEndpoints: boolean, callback: (error?: Error) => void): void;
}

interface DeviceLike {
	deviceDescriptor: {
		idVendor: number;
		idProduct: number;
		serialNumber?: string;
	};
	open(): void;
	close(): void;
	reset?(callback: (error?: Error) => void): void;
	interfaces: InterfaceLike[];
}

export class UsbDeviceError extends Error {
	constructor(
		message: string,
		public readonly code:
			| 'DEVICE_NOT_FOUND'
			| 'DEVICE_BUSY'
			| 'USB_ERROR'
			| 'PROTOCOL_ERROR'
			| 'SESSION_ERROR'
			| 'CANCELLED',
	) {
		super(message);
		this.name = 'UsbDeviceError';
	}
}

export interface TransferSummary {
	offset: number;
	bytes: number;
	crc32: string;
}

export class UsbDevice {
	private device?: DeviceLike;
	private intf?: InterfaceLike;
	private outEp?: EndpointLike;
	private inEp?: EndpointLike;
	private nextRequestId = 0;
	private queue: Promise<unknown> = Promise.resolve();
	private outMaxPacket = 1024;
	private cancelRequested = false;

	public get isConnected(): boolean {
		return Boolean(this.device && this.intf && this.outEp && this.inEp);
	}

	public async connect(): Promise<void> {
		if (this.isConnected) {
			return;
		}
		await this.connectInternal(true);
	}

	private async connectInternal(allowReset: boolean): Promise<void> {
		const candidates = (getUsb().getDeviceList() as unknown as DeviceLike[]).filter(
			(device) =>
				device.deviceDescriptor.idVendor === 0x1d6b &&
				device.deviceDescriptor.idProduct === 0x0107,
		);
		if (candidates.length === 0) {
			throw new UsbDeviceError(
				'未找到 A7A USB3 设备。请确认设备已上电，并已安装官方 WinUSB 驱动。',
				'DEVICE_NOT_FOUND',
			);
		}
		let lastError: unknown;
		for (const candidate of candidates) {
			try {
				candidate.open();
				const intf = candidate.interfaces.find((item) =>
					item.endpoints.some((endpoint) => bulkAttribute(endpoint) === 2),
				);
				if (!intf) {
					throw new Error('没有找到 Bulk 接口');
				}
				intf.claim();
				const outEp = intf.endpoints.find(
					(endpoint) => (endpoint.address & 0x80) === 0 && bulkAttribute(endpoint) === 2,
				);
				const inEp = intf.endpoints.find(
					(endpoint) => (endpoint.address & 0x80) !== 0 && bulkAttribute(endpoint) === 2,
				);
				if (!outEp || !inEp) {
					throw new Error('Bulk IN/OUT 端点不完整');
				}
				outEp.timeout = 60000;
				inEp.timeout = 60000;
				const maxPacket = (endpointDescriptor(outEp)?.wMaxPacketSize ?? 1024) & 0x07ff;
				this.outMaxPacket = maxPacket > 0 ? maxPacket : 1024;
				this.device = candidate;
				this.intf = intf;
				this.outEp = outEp;
				this.inEp = inEp;
				await this.drainInput();
				await this.enqueue(async () => {
					for (let attempt = 0; attempt < 2; attempt++) {
						outEp.timeout = 3000;
						inEp.timeout = 3000;
						try {
							const product = await this.requestRaw(
								CMD_PING,
								0,
								0,
								0,
								Buffer.alloc(0),
								Buffer.alloc(0),
							);
							if (!product.subarray(0, FIRMWARE_SIGNATURE.length).equals(FIRMWARE_SIGNATURE)) {
								throw new UsbDeviceError(
									'设备固件协议不兼容',
									'PROTOCOL_ERROR',
								);
							}
							return;
						} catch (error) {
							if (
								attempt === 0 &&
								error instanceof UsbDeviceError &&
								(error.code === 'PROTOCOL_ERROR' || error.code === 'SESSION_ERROR')
							) {
								await this.drainInput();
								continue;
							}
							throw error;
						} finally {
							outEp.timeout = 60000;
							inEp.timeout = 60000;
						}
					}
				});
				return;
			} catch (error) {
				lastError = error;
				try {
					candidate.interfaces.forEach((item) => {
						try {
							item.release(true, () => undefined);
						} catch {
							// Interface may not have been claimed.
						}
					});
				} catch {
					// Ignore cleanup errors while trying the next interface.
				}
				try {
					candidate.close();
				} catch {
					// Ignore cleanup errors while trying the next interface.
				}
				this.device = undefined;
				this.intf = undefined;
				this.outEp = undefined;
				this.inEp = undefined;
			}
		}
		const recoverable =
			lastError instanceof UsbDeviceError &&
			(lastError.code === 'SESSION_ERROR' ||
				lastError.code === 'USB_ERROR' ||
				lastError.code === 'PROTOCOL_ERROR');
		if (allowReset && recoverable) {
			await sleep(150);
		}
		if (allowReset && recoverable && (await resetProgrammerUsbDevice())) {
			await sleep(1200);
			await this.connectInternal(false);
			return;
		}
		const detail = lastError instanceof Error ? lastError.message : String(lastError);
		throw new UsbDeviceError(
			`无法打开 A7A USB3 接口：${detail}。若设备仍由 usbprint 占用，请点击“安装 WinUSB 驱动”。`,
			'DEVICE_BUSY',
		);
	}

	public async close(): Promise<void> {
		this.cancelRequested = true;
		await this.queue.catch(() => undefined);
		const intf = this.intf;
		const device = this.device;
		this.device = undefined;
		this.intf = undefined;
		this.outEp = undefined;
		this.inEp = undefined;
		if (intf) {
			await new Promise<void>((resolve) => {
				let settled = false;
				const finish = () => {
					if (!settled) {
						settled = true;
						resolve();
					}
				};
				try {
					intf.release(true, finish);
					setTimeout(finish, 800);
				} catch {
					finish();
				}
			});
		}
		if (device) {
			try {
				device.close();
			} catch {
				// The handle may already be invalid after unplug.
			}
		}
		this.cancelRequested = false;
	}

	public cancelPending(): void {
		this.cancelRequested = true;
	}

	public execute<T = unknown>(operation: string, args: Record<string, unknown> = {}): Promise<T> {
		return this.enqueue(async () => {
			const payload = Buffer.from(JSON.stringify({ operation, arguments: args }), 'utf8');
			if (payload.length === 0 || payload.length > MAX_CONTROL_PAYLOAD) {
				throw new UsbDeviceError('控制命令必须是 1 到 4096 字节的 JSON', 'PROTOCOL_ERROR');
			}
			const response = await this.requestRaw(
				CMD_EXEC,
				0,
				0,
				payload.length,
				Buffer.alloc(0),
				payload,
			);
			try {
				return JSON.parse(response.toString('utf8')) as T;
			} catch (error) {
				throw new UsbDeviceError(
					`固件控制响应不是有效 JSON：${error instanceof Error ? error.message : String(error)}`,
					'PROTOCOL_ERROR',
				);
			}
		});
	}

	public readRange(
		target: string,
		offset: number,
		length: number,
		onChunk?: (chunk: Buffer, completed: number, total: number) => void,
	): Promise<TransferSummary> {
		return this.enqueue(async () => {
			if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0) {
				throw new Error('读取范围无效');
			}
			let completed = 0;
			const hash = new Crc32();
			while (completed < length) {
				this.throwIfCancelled();
				const segmentLength = Math.min(READ_SEGMENT_BYTES, length - completed);
				await this.readRawSegment(target, offset + completed, segmentLength, (data) => {
					completed += data.length;
					hash.update(data);
					onChunk?.(data, completed, length);
				});
			}
			return { offset, bytes: completed, crc32: hash.hex() };
		});
	}

	public readToFile(
		target: string,
		offset: number,
		length: number,
		filePath: string,
		onProgress?: (completed: number, total: number) => void,
	): Promise<TransferSummary> {
		return this.enqueue(async () => {
			if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0) {
				throw new Error('读取范围无效');
			}
			const handle = await fs.open(filePath, 'w');
			const hash = new Crc32();
			let completed = 0;
			try {
				while (completed < length) {
					this.throwIfCancelled();
					const segmentLength = Math.min(READ_SEGMENT_BYTES, length - completed);
					await this.readRawSegment(target, offset + completed, segmentLength, async (data) => {
						await handle.write(data);
						hash.update(data);
						completed += data.length;
						onProgress?.(completed, length);
					});
				}
			} finally {
				await handle.close();
			}
			return { offset, bytes: completed, crc32: hash.hex() };
		});
	}

	public writeFromFile(
		target: string,
		offset: number,
		filePath: string,
		onProgress?: (completed: number, total: number) => void,
	): Promise<TransferSummary> {
		return this.enqueue(async () => {
			const stat = await fs.stat(filePath);
			const length = stat.size;
			if (!Number.isSafeInteger(offset) || offset < 0 || offset % 512 !== 0 || length <= 0 || length % 512 !== 0) {
				throw new Error('镜像大小和写入偏移必须是 512 字节的整数倍');
			}
			const requestId = this.nextRequestId++;
			await this.sendRequest(
				CMD_WRITE,
				1,
				requestId,
				offset,
				length,
				Buffer.from(target, 'ascii'),
				Buffer.alloc(0),
			);
			const handle = await fs.open(filePath, 'r');
			const hash = new Crc32();
			let completed = 0;
			try {
				while (completed < length) {
					if (this.cancelRequested) {
						await this.cancelFramedWrite(requestId);
					}
					const count = Math.min(IO_CHUNK, length - completed);
					const data = Buffer.alloc(count);
					const result = await handle.read(data, 0, count, completed);
					if (result.bytesRead !== count) {
						throw new Error('镜像文件长度在写入过程中发生变化');
					}
					await this.writeDataFrame(data);
					hash.update(data);
					completed += count;
					onProgress?.(completed, length);
				}
			} finally {
				await handle.close();
			}
			this.cancelRequested = false;
			const response = await this.readResponseHeader(requestId);
			await this.consumeSuccess(response);
			return { offset, bytes: completed, crc32: hash.hex() };
		});
	}

	public writeBuffer(target: string, offset: number, data: Buffer): Promise<TransferSummary> {
		return this.enqueue(async () => {
			if (data.length === 0 || offset % 512 !== 0 || data.length % 512 !== 0) {
				throw new Error('数据长度和偏移必须是 512 字节的整数倍');
			}
			const requestId = this.nextRequestId++;
			await this.sendRequest(
				CMD_WRITE,
				1,
				requestId,
				offset,
				data.length,
				Buffer.from(target, 'ascii'),
				Buffer.alloc(0),
			);
			let sent = 0;
			while (sent < data.length) {
				if (this.cancelRequested) {
					await this.cancelFramedWrite(requestId);
				}
				const count = Math.min(IO_CHUNK, data.length - sent);
				await this.writeDataFrame(data.subarray(sent, sent + count));
				sent += count;
			}
			this.cancelRequested = false;
			const response = await this.readResponseHeader(requestId);
			await this.consumeSuccess(response);
			const hash = new Crc32();
			hash.update(data);
			return { offset, bytes: data.length, crc32: hash.hex() };
		});
	}

	public writeGenerated(
		target: string,
		offset: number,
		length: number,
		buildChunk: (index: number, absoluteOffset: number, count: number) => Buffer,
		onProgress?: (completed: number, total: number) => void,
	): Promise<TransferSummary> {
		return this.enqueue(async () => {
			if (
				!Number.isSafeInteger(offset) ||
				!Number.isSafeInteger(length) ||
				offset < 0 ||
				offset % 512 !== 0 ||
				length <= 0 ||
				length % 512 !== 0
			) {
				throw new Error('数据长度和偏移必须是 512 字节的整数倍');
			}
			const requestId = this.nextRequestId++;
			await this.sendRequest(
				CMD_WRITE,
				1,
				requestId,
				offset,
				length,
				Buffer.from(target, 'ascii'),
				Buffer.alloc(0),
			);
			const hash = new Crc32();
			let completed = 0;
			let index = 0;
			while (completed < length) {
				if (this.cancelRequested) {
					await this.cancelFramedWrite(requestId);
				}
				const count = Math.min(IO_CHUNK, length - completed);
				const data = buildChunk(index, offset + completed, count);
				if (data.length !== count) {
					throw new UsbDeviceError('测试数据生成长度不一致', 'PROTOCOL_ERROR');
				}
				await this.writeDataFrame(data);
				hash.update(data);
				completed += count;
				index++;
				onProgress?.(completed, length);
			}
			this.cancelRequested = false;
			const response = await this.readResponseHeader(requestId);
			await this.consumeSuccess(response);
			return { offset, bytes: completed, crc32: hash.hex() };
		});
	}

	public erase(target: string, offset: number, length: number): Promise<void> {
		return this.enqueue(async () => {
			if (offset % 512 !== 0 || length % 512 !== 0) {
				throw new Error('擦除偏移与长度必须 512 字节对齐');
			}
			const requestId = this.nextRequestId++;
			await this.sendRequest(
				CMD_ERASE,
				0,
				requestId,
				offset,
				length,
				Buffer.from(target, 'ascii'),
				Buffer.alloc(0),
			);
			const response = await this.readResponseHeader(requestId);
			await this.consumeSuccess(response);
		});
	}

	public flush(target: string): Promise<void> {
		return this.enqueue(async () => {
			const requestId = this.nextRequestId++;
			await this.sendRequest(CMD_FLUSH, 0, requestId, 0, 0, Buffer.from(target, 'ascii'), Buffer.alloc(0));
			const response = await this.readResponseHeader(requestId);
			await this.consumeSuccess(response);
		});
	}

	public testPush(data: Buffer): Promise<void> {
		return this.enqueue(async () => {
			if (data.length === 0 || data.length > 2 * 1024 * 1024) {
				throw new Error('TEST_PUSH 数据长度必须在 1 B 到 2 MiB 之间');
			}
			const requestId = this.nextRequestId++;
			await this.sendRequest(CMD_TEST_PUSH, 1, requestId, 0, data.length, Buffer.alloc(0), Buffer.alloc(0));
			for (let sent = 0; sent < data.length; sent += IO_CHUNK) {
				const count = Math.min(IO_CHUNK, data.length - sent);
				await this.writeDataFrame(data.subarray(sent, sent + count));
			}
			this.cancelRequested = false;
			const response = await this.readResponseHeader(requestId);
			const payload = await this.readPayload(response);
			if (response.status !== 0) {
				throw new UsbDeviceError(payload.message || `TEST_PUSH 失败，状态 ${response.status}`, 'PROTOCOL_ERROR');
			}
			const expected = createHash('sha256').update(data).digest();
			if (!payload.data.equals(expected)) {
				throw new UsbDeviceError('TEST_PUSH SHA-256 不匹配', 'PROTOCOL_ERROR');
			}
		});
	}

	private enqueue<T>(task: () => Promise<T>): Promise<T> {
		this.cancelRequested = false;
		const run = this.queue.then(task, task);
		this.queue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async requestRaw(
		command: number,
		flags: number,
		offset: number,
		length: number,
		name: Buffer,
		payload: Buffer,
	): Promise<Buffer> {
		const requestId = this.nextRequestId++;
		await this.sendRequest(command, flags, requestId, offset, length, name, payload);
		const header = await this.readResponseHeader(requestId);
		const message = await this.readPayload(header);
		if (header.status !== 0) {
			throw new UsbDeviceError(message.message || `命令失败，状态 ${header.status}`, 'PROTOCOL_ERROR');
		}
		return message.data;
	}

	private async sendRequest(
		command: number,
		flags: number,
		requestId: number,
		offset: number,
		length: number,
		name: Buffer,
		payload: Buffer,
	): Promise<void> {
		if (name.length > 4096) {
			throw new UsbDeviceError('目标名称过长', 'PROTOCOL_ERROR');
		}
		const header = Buffer.alloc(REQUEST_HEADER);
		header.write(MAGIC_REQUEST, 0, 'ascii');
		header[4] = 1;
		header[5] = command;
		header.writeUInt16LE(flags, 6);
		header.writeUInt32LE(requestId >>> 0, 8);
		header.writeBigUInt64LE(BigInt(offset), 12);
		header.writeBigUInt64LE(BigInt(length), 20);
		header.writeUInt32LE(name.length, 28);
		await this.writePacket(Buffer.concat([header, name]));
		if (payload.length > 0) {
			await this.writePacket(payload);
		}
	}

	private async readResponseHeader(requestId: number): Promise<{
		status: number;
		requestId: number;
		dataLength: bigint;
		messageLength: number;
	}> {
		const header = await this.readExact(RESPONSE_HEADER);
		if (header.subarray(0, 4).toString('ascii') !== MAGIC_RESPONSE) {
			throw new UsbDeviceError('USB 响应魔数不匹配', 'SESSION_ERROR');
		}
		const status = header.readInt32LE(4);
		const responseId = header.readUInt32LE(8);
		const dataLength = header.readBigUInt64LE(12);
		const messageLength = header.readUInt32LE(20);
		if (responseId !== (requestId >>> 0)) {
			throw new UsbDeviceError(
				`响应 request_id 不匹配：期望 ${requestId}，收到 ${responseId}`,
				'SESSION_ERROR',
			);
		}
		return { status, requestId: responseId, dataLength, messageLength };
	}

	private async readPayload(header: {
		status: number;
		dataLength: bigint;
		messageLength: number;
	}): Promise<{ message: string; data: Buffer }> {
		const message = header.messageLength ? await this.readExact(header.messageLength) : Buffer.alloc(0);
		if (header.dataLength > BigInt(64 * 1024 * 1024)) {
			throw new UsbDeviceError(`响应数据过大：${header.dataLength}`, 'PROTOCOL_ERROR');
		}
		const data = header.dataLength ? await this.readExact(Number(header.dataLength)) : Buffer.alloc(0);
		return { message: message.toString('utf8'), data };
	}

	private async consumeError(header: {
		status: number;
		dataLength: bigint;
		messageLength: number;
	}): Promise<never> {
		const payload = await this.readPayload(header);
		throw new UsbDeviceError(
			payload.message || `USB 操作失败，状态 ${header.status}`,
			'PROTOCOL_ERROR',
		);
	}

	private async consumeSuccess(header: {
		status: number;
		dataLength: bigint;
		messageLength: number;
	}): Promise<void> {
		const payload = await this.readPayload(header);
		if (header.status !== 0) {
			throw new UsbDeviceError(payload.message || `USB 操作失败，状态 ${header.status}`, 'PROTOCOL_ERROR');
		}
	}

	private async writePacket(data: Buffer): Promise<void> {
		const outEp = this.outEp;
		if (!outEp) {
			throw new UsbDeviceError('USB Bulk OUT 端点未连接', 'USB_ERROR');
		}
		if (data.length > 0 && data.length % this.outMaxPacket === 0 && outEp.transferWithZLP) {
			await new Promise<void>((resolve, reject) => {
				outEp.transferWithZLP!(data, (error) =>
					error
						? reject(new UsbDeviceError(`USB 写入失败：${error.message}`, 'USB_ERROR'))
						: resolve(),
				);
			});
			return;
		}
		try {
			await outEp.transferAsync(data);
		} catch (error) {
			throw new UsbDeviceError(
				`USB 写入失败：${error instanceof Error ? error.message : String(error)}`,
				'USB_ERROR',
			);
		}
	}

	private async writeDataFrame(data: Buffer): Promise<void> {
		const frame = Buffer.allocUnsafe(4 + data.length);
		frame.writeUInt32LE(data.length, 0);
		data.copy(frame, 4);
		await this.writePacket(frame);
	}

	private async cancelFramedWrite(requestId: number): Promise<never> {
		await this.writePacket(STREAM_CANCEL_FRAME);
		this.cancelRequested = false;
		const response = await this.readResponseHeader(requestId);
		const payload = await this.readPayload(response);
		if (response.status !== 0) {
			throw new UsbDeviceError(
				payload.message || `取消失败，状态 ${response.status}`,
				'PROTOCOL_ERROR',
			);
		}
		throw new UsbDeviceError('操作已取消', 'CANCELLED');
	}

	private async drainInput(): Promise<void> {
		const inEp = this.inEp;
		if (!inEp) {
			return;
		}
		const started = Date.now();
		let drained = 0;
		inEp.timeout = 60;
		try {
			while (Date.now() - started < 800 && drained < 8 * 1024 * 1024) {
				try {
					const chunk = await inEp.transferAsync(65536);
					if (!chunk || chunk.length === 0) {
						break;
					}
					drained += chunk.length;
				} catch (error) {
					const errno =
						typeof error === 'object' && error && 'errno' in error
							? Number((error as { errno?: unknown }).errno)
							: -1;
					const message = error instanceof Error ? error.message : String(error);
					if (errno === 2 || /timed?\s*out|timeout/i.test(message)) {
						break;
					}
					throw error;
				}
			}
		} finally {
			inEp.timeout = 60000;
		}
	}

	private async readRawSegment(
		target: string,
		offset: number,
		length: number,
		onChunk: (chunk: Buffer) => void | Promise<void>,
	): Promise<void> {
		const requestId = this.nextRequestId++;
		await this.sendRequest(
			CMD_READ,
			0,
			requestId,
			offset,
			length,
			Buffer.from(target, 'ascii'),
			Buffer.alloc(0),
		);
		const header = await this.readResponseHeader(requestId);
		if (header.status !== 0) {
			await this.consumeError(header);
			throw new UsbDeviceError(`读取失败，状态 ${header.status}`, 'PROTOCOL_ERROR');
		}
		if (header.messageLength > 0) {
			await this.readExact(header.messageLength);
		}
		if (header.dataLength !== BigInt(length)) {
			throw new UsbDeviceError(
				`读取长度不一致：请求 ${length}，设备声明 ${header.dataLength}`,
				'PROTOCOL_ERROR',
			);
		}
		await this.readChunks(length, onChunk);
	}

	private async readChunks(
		length: number,
		onChunk: (chunk: Buffer) => void | Promise<void>,
	): Promise<void> {
		const inEp = this.inEp;
		if (!inEp) {
			throw new UsbDeviceError('USB Bulk IN 端点未连接', 'USB_ERROR');
		}
		type PendingRead = {
			length: number;
			promise: Promise<{ chunk?: Buffer; error?: unknown }>;
		};
		const pending: PendingRead[] = [];
		let toSubmit = length;
		const submit = (): void => {
			if (toSubmit <= 0) {
				return;
			}
			const count = Math.min(IO_CHUNK, toSubmit);
			toSubmit -= count;
			pending.push({
				length: count,
				promise: inEp.transferAsync(count).then(
					(chunk) => ({ chunk }),
					(error) => ({ error }),
				),
			});
		};
		for (let index = 0; index < READ_QUEUE_DEPTH; index++) {
			submit();
		}

		let received = 0;
		let cancelled = false;
		try {
			while (received < length) {
				const item = pending.shift();
				if (!item) {
					throw new UsbDeviceError('USB 读取队列异常', 'PROTOCOL_ERROR');
				}
				const result = await item.promise;
				if (result.error) {
					throw new UsbDeviceError(
						`USB 读取失败：${errorMessage(result.error)}`,
						'USB_ERROR',
					);
				}
				const chunk = result.chunk;
				if (!chunk || chunk.length === 0) {
					throw new UsbDeviceError('USB 读取返回 0 字节，设备可能已断开', 'USB_ERROR');
				}
				if (chunk.length !== item.length) {
					throw new UsbDeviceError(
						`USB 读取包长度不一致：期望 ${item.length}，收到 ${chunk.length}`,
						'PROTOCOL_ERROR',
					);
				}
				received += chunk.length;
				if (this.cancelRequested) {
					cancelled = true;
				}
				if (!cancelled) {
					await onChunk(chunk);
				}
				submit();
			}
		} finally {
			// Drain callbacks of already submitted reads without creating unhandled rejections.
			for (const item of pending) {
				void item.promise;
			}
		}
		if (cancelled) {
			throw new UsbDeviceError('操作已取消', 'CANCELLED');
		}
	}

	private async readExact(length: number): Promise<Buffer> {
		if (length < 0 || length > 64 * 1024 * 1024) {
			throw new UsbDeviceError('非法读取长度', 'PROTOCOL_ERROR');
		}
		const inEp = this.inEp;
		if (!inEp) {
			throw new UsbDeviceError('USB Bulk IN 端点未连接', 'USB_ERROR');
		}
		const chunks: Buffer[] = [];
		let remaining = length;
		while (remaining > 0) {
			let chunk: Buffer | undefined;
			try {
				chunk = await inEp.transferAsync(remaining);
			} catch (error) {
				throw new UsbDeviceError(
					`USB 读取失败：${error instanceof Error ? error.message : String(error)}`,
					'USB_ERROR',
				);
			}
			if (!chunk || chunk.length === 0) {
				throw new UsbDeviceError('USB 读取返回 0 字节，设备可能已断开', 'USB_ERROR');
			}
			chunks.push(chunk);
			remaining -= chunk.length;
		}
		return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length);
	}

	private throwIfCancelled(): void {
		if (this.cancelRequested) {
			throw new UsbDeviceError('操作已取消', 'CANCELLED');
		}
	}
}

async function resetProgrammerUsbDevice(): Promise<boolean> {
	const candidates = (getUsb().getDeviceList() as unknown as DeviceLike[]).filter(
		(device) =>
			device.deviceDescriptor.idVendor === 0x1d6b &&
			device.deviceDescriptor.idProduct === 0x0107,
	);
	for (const candidate of candidates) {
		if (!candidate.reset) {
			continue;
		}
		try {
			candidate.open();
			try {
				await new Promise<void>((resolve, reject) => {
					candidate.reset!((error) => (error ? reject(error) : resolve()));
				});
				return true;
			} finally {
				try {
					candidate.close();
				} catch {
					// A bus reset may invalidate the handle before close.
				}
			}
		} catch {
			// Try any other matching interface; otherwise leave normal reconnect handling.
		}
	}
	return false;
}

function bulkAttribute(endpoint: EndpointLike): number {
	return endpointDescriptor(endpoint)?.bmAttributes ?? 0;
}

function endpointDescriptor(endpoint: EndpointLike): EndpointDescriptorLike | undefined {
	return endpoint.endpointDescriptor ?? endpoint.descriptor;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function sleep(milliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

