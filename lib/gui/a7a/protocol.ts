import { crc32 as nativeCrc32 } from 'zlib';

export interface CidInfo {
	cid: string;
	manufacturerId: number;
	manufacturerBank: number;
	manufacturer: string;
	oemId: string;
	productName: string;
	productRevision: string;
	serial: string;
	productionDate: string;
}

export interface ExtCsdField {
	offset: number;
	key: string;
	value: number;
	raw: string;
	display: string;
	description: string;
}

export interface ExtCsdInfo {
	fields: ExtCsdField[];
	extCsdRevision: number;
	mmcVersion: string;
	interfaceMode: string;
	busWidthBits: number;
	capacityBytes: number;
	lifeA: number;
	lifeB: number;
	preEol: number;
	rpmbBytes: number;
	bootEnabled: boolean;
	bootPartition: number;
	partitionConfig: number;
	writeProtected: boolean;
	rawHex: string;
}

export interface GptPartition {
	index: number;
	name: string;
	firstLba: string;
	lastLba: string;
	sectors: string;
	sizeBytes: string;
	sizeDisplay: string;
}

export const BYTES_PER_SECTOR = 512;
export const MIB = 1024 * 1024;
export const GIB = 1024 * MIB;

// Legacy MID-only hints, not a complete JEDEC or part-number database.
// See docs/A7A-EMMC-IDENTIFICATION.md for scope and evidence.
const MANUFACTURERS: Record<number, string> = {
	0x00: 'SanDisk',
	0x03: 'Toshiba / Kioxia',
	0x11: 'Toshiba / Kioxia',
	0x13: 'Micron',
	0x15: 'Samsung',
	0x2c: 'Kingston',
	0x37: 'KingMax',
	0x44: 'ATP',
	0x45: 'SanDisk',
	0x70: 'Kingston',
	0x88: 'Foresee',
	0x90: 'SK hynix',
	0x9b: 'YMTC',
	0xec: 'ATP',
	0xfe: 'Micron',
};

// Physical sample identified by the owner on 2026-12-22. This must not become
// a blanket assignment of MID 0xD6 (also used in FORESEE datasheets) to HOSIN.
const CONFIRMED_SAMPLE_MANUFACTURERS: Record<string, string> = {
	d62d0043303947303051280d85143b29: 'HOSIN（宏芯宇）',
};

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) {
		return '—';
	}
	if (bytes >= GIB) {
		return `${(bytes / GIB).toFixed(2)} GiB`;
	}
	if (bytes >= MIB) {
		return `${(bytes / MIB).toFixed(1)} MiB`;
	}
	return `${bytes} B`;
}

export function parseCid(cidHex: string): CidInfo {
	const cid = cidHex.trim().toLowerCase();
	if (!/^[0-9a-f]{32}$/.test(cid)) {
		return {
			cid,
			manufacturerId: 0,
			manufacturerBank: 0,
			manufacturer: '未知',
			oemId: '',
			productName: '',
			productRevision: '',
			serial: '',
			productionDate: '',
		};
	}
	const b = Buffer.from(cid, 'hex');
	const manufacturerId = b[0];
	const productName = b
		.subarray(3, 9)
		.toString('ascii')
		.replace(/\0/g, '')
		.trim();
	const major = b[9] >> 4;
	const minor = b[9] & 0x0f;
	const serialNumber = b.readUInt32BE(10);
	// Linux mmc core exposes this modern eMMC encoding through sysfs "date":
	// high nibble is month, low nibble is offset from 2013.
	const month = (b[14] >> 4) & 0x0f;
	const year = 2013 + (b[14] & 0x0f);
	const productionDate =
		month >= 1 && month <= 12 && year >= 2013 && year <= new Date().getFullYear() + 1
			? `${String(month).padStart(2, '0')}/${year}`
			: '';
	return {
		cid,
		manufacturerId,
		manufacturerBank: b[1] >> 2,
		manufacturer:
			CONFIRMED_SAMPLE_MANUFACTURERS[cid] ??
			MANUFACTURERS[manufacturerId] ??
			`Unknown (0x${manufacturerId.toString(16).padStart(2, '0').toUpperCase()})`,
		oemId: b[2].toString(16).padStart(2, '0').toUpperCase(),
		productName,
		productRevision: `${major}.${minor}`,
		serial: `0x${serialNumber.toString(16).padStart(8, '0')}`,
		productionDate,
	};
}

function busWidthBits(code: number): number {
	switch (code & 0x07) {
		case 0:
			return 1;
		case 1:
		case 5:
			return 4;
		case 2:
		case 6:
			return 8;
		default:
			return 0;
	}
}

function interfaceMode(hsTiming: number, widthCode: number): string {
	switch (hsTiming & 0x07) {
		case 0:
			return 'Legacy';
		case 1:
			return widthCode === 5 || widthCode === 6 ? 'DDR52' : 'High Speed';
		case 2:
			return 'HS200';
		case 3:
			return 'HS400';
		default:
			return '未知';
	}
}

function mmcVersion(rev: number): string {
	switch (rev) {
		case 1:
			return 'eMMC 4.2';
		case 2:
			return 'eMMC 4.3';
		case 3:
			return 'eMMC 4.4';
		case 5:
			return 'eMMC 4.41';
		case 6:
			return 'eMMC 4.5';
		case 7:
			return 'eMMC 5.0';
		case 8:
			return 'eMMC 5.1';
		default:
			return rev > 0 ? `EXT_CSD ${rev}` : '未知';
	}
}

export function parseExtCsd(extCsdHex: string): ExtCsdInfo {
	const hex = extCsdHex.replace(/[^0-9a-f]/gi, '').slice(-1024);
	if (hex.length !== 1024) {
		throw new Error('EXT_CSD 数据长度不是 512 字节');
	}
	const data = Buffer.from(hex, 'hex');
	const u32 = (offset: number): number => data.readUInt32LE(offset);
	const extCsdRevision = data[192];
	const cardType = data[196];
	const widthCode = data[183];
	const hsTiming = data[185];
	const partitionConfig = data[179];
	const bootPartition = (partitionConfig >> 3) & 0x07;
	const bootEnabled = bootPartition === 1 || bootPartition === 2;
	const rpmbMult = data[168];
	const secCount = u32(212);
	const lifeA = data[268];
	const lifeB = data[269];
	const preEol = data[267];
	const bootSizeMult = data[226];
	const userWp = data[171];

	const defs: Array<[number, string, string, string]> = [
		[212, 'SEC_COUNT', `${secCount}`, `${formatBytes(secCount * 512)} · 512 B 扇区`],
		[192, 'EXT_CSD_REV', `0x${extCsdRevision.toString(16).padStart(2, '0').toUpperCase()}`, mmcVersion(extCsdRevision)],
		[196, 'CARD_TYPE', `0x${cardType.toString(16).padStart(2, '0').toUpperCase()}`, '器件支持的信号/电压组合'],
		[183, 'BUS_WIDTH', `0x${widthCode.toString(16).padStart(2, '0').toUpperCase()}`, `${busWidthBits(widthCode)} bit`],
		[185, 'HS_TIMING', `0x${hsTiming.toString(16).padStart(2, '0').toUpperCase()}`, interfaceMode(hsTiming, widthCode & 0x07)],
		[179, 'PARTITION_CONFIG', `0x${partitionConfig.toString(16).padStart(2, '0').toUpperCase()}`, bootEnabled ? `Boot ${bootPartition}` : '未使能 Boot 访问'],
		[177, 'BOOT_BUS_CONDITIONS', `0x${data[177].toString(16).padStart(2, '0').toUpperCase()}`, 'Boot 分区总线条件'],
		[173, 'BOOT_WP', `0x${data[173].toString(16).padStart(2, '0').toUpperCase()}`, 'Boot 写保护'],
		[171, 'USER_WP', `0x${userWp.toString(16).padStart(2, '0').toUpperCase()}`, 'User 区写保护'],
		[168, 'RPMB_SIZE_MULT', `0x${rpmbMult.toString(16).padStart(2, '0').toUpperCase()}`, formatBytes(rpmbMult * 131072)],
		[155, 'PARTITION_SETTING_COMPLETED', `0x${data[155].toString(16).padStart(2, '0').toUpperCase()}`, data[155] ? '已锁定' : '未锁定'],
		[226, 'BOOT_SIZE_MULT', `0x${bootSizeMult.toString(16).padStart(2, '0').toUpperCase()}`, formatBytes(bootSizeMult * 131072)],
		[224, 'HC_ERASE_GRP_SIZE', `0x${data[224].toString(16).padStart(2, '0').toUpperCase()}`, '擦除组大小'],
		[223, 'ERASE_TIMEOUT_MULT', `0x${data[223].toString(16).padStart(2, '0').toUpperCase()}`, '擦除超时倍率'],
		[267, 'EXT_CSD_PRE_EOL_INFO', `0x${preEol.toString(16).padStart(2, '0').toUpperCase()}`, preEol === 1 ? '正常' : preEol === 2 ? '警告' : preEol === 3 ? '紧急' : '未报告'],
		[268, 'DEVICE_LIFE_TIME_EST_TYP_A', `0x${lifeA.toString(16).padStart(2, '0').toUpperCase()}`, `${(lifeA * 10).toFixed(0)}% 已使用`],
		[269, 'DEVICE_LIFE_TIME_EST_TYP_B', `0x${lifeB.toString(16).padStart(2, '0').toUpperCase()}`, `${(lifeB * 10).toFixed(0)}% 已使用`],
	];
	const fields: ExtCsdField[] = defs.map(([offset, key, display, description]) => {
		const rawValue = key === 'SEC_COUNT' ? secCount : data[offset];
		const raw =
			key === 'SEC_COUNT'
				? data.subarray(offset, offset + 4).toString('hex').toUpperCase()
				: data[offset].toString(16).padStart(2, '0').toUpperCase();
		return { offset, key, value: rawValue, raw, display, description };
	});
	return {
		fields,
		extCsdRevision,
		mmcVersion: mmcVersion(extCsdRevision),
		interfaceMode: interfaceMode(hsTiming, widthCode & 0x07),
		busWidthBits: busWidthBits(widthCode),
		capacityBytes: secCount * 512,
		lifeA,
		lifeB,
		preEol,
		rpmbBytes: rpmbMult * 131072,
		bootEnabled,
		bootPartition,
		partitionConfig,
		writeProtected: Boolean(userWp & 0x7f),
		rawHex: hex.toUpperCase(),
	};
}

export function parseGpt(buffer: Buffer): GptPartition[] {
	if (
		buffer.length < 1024 ||
		buffer[510] !== 0x55 ||
		buffer[511] !== 0xaa ||
		buffer.subarray(512, 520).toString('ascii') !== 'EFI PART'
	) {
		return [];
	}
	const entryLba = Number(buffer.readBigUInt64LE(584));
	const entryCount = buffer.readUInt32LE(592);
	const entrySize = buffer.readUInt32LE(596);
	if (entryLba > 1024 || entryCount === 0 || entryCount > 256 || entrySize < 128 || entrySize > 512) {
		return [];
	}
	const start = entryLba * 512;
	const required = start + entryCount * entrySize;
	if (required > buffer.length) {
		return [];
	}
	const result: GptPartition[] = [];
	for (let i = 0; i < entryCount; i++) {
		const offset = start + i * entrySize;
		const type = buffer.subarray(offset, offset + 16);
		if (type.every((value) => value === 0)) {
			continue;
		}
		const first = buffer.readBigUInt64LE(offset + 32);
		const last = buffer.readBigUInt64LE(offset + 40);
		if (last < first) {
			continue;
		}
		const sectors = last - first + BigInt(1);
		const nameRaw = buffer.subarray(offset + 56, offset + 128);
		let name = '';
		for (let index = 0; index + 1 < nameRaw.length; index += 2) {
			const code = nameRaw.readUInt16LE(index);
			if (code === 0) {
				break;
			}
			name += String.fromCharCode(code);
		}
		const size = Number(sectors * BigInt(512));
		result.push({
			index: result.length + 1,
			name: name.trim() || `分区 ${i + 1}`,
			firstLba: first.toString(),
			lastLba: last.toString(),
			sectors: sectors.toString(),
			sizeBytes: String(size),
			sizeDisplay: formatBytes(size),
		});
	}
	return result;
}

export function parseMbr(buffer: Buffer): GptPartition[] {
	if (buffer.length < 512 || buffer[510] !== 0x55 || buffer[511] !== 0xaa) {
		return [];
	}
	const result: GptPartition[] = [];
	for (let index = 0; index < 4; index++) {
		const offset = 446 + index * 16;
		const type = buffer[offset + 4];
		const first = buffer.readUInt32LE(offset + 8);
		const sectors = buffer.readUInt32LE(offset + 12);
		if (type === 0 || type === 0xee || first === 0 || sectors === 0) {
			continue;
		}
		const name =
			type === 0x0c || type === 0x0b
				? 'FAT32'
				: type === 0x07
					? 'exFAT / NTFS'
					: type === 0x83
						? 'Linux'
						: `0x${type.toString(16).padStart(2, '0').toUpperCase()}`;
		const size = sectors * 512;
		result.push({
			index: result.length + 1,
			name,
			firstLba: String(first),
			lastLba: String(first + sectors - 1),
			sectors: String(sectors),
			sizeBytes: String(size),
			sizeDisplay: formatBytes(size),
		});
	}
	return result;
}

export class Crc32 {
	private crc = 0;

	public update(chunk: Buffer): void {
		if (chunk.length > 0) {
			this.crc = nativeCrc32(chunk, this.crc) >>> 0;
		}
	}

	public hex(): string {
		return (this.crc >>> 0).toString(16).padStart(8, '0').toUpperCase();
	}
}

export function crc32(chunks: Iterable<Buffer>): string {
	const hash = new Crc32();
	for (const chunk of chunks) {
		hash.update(chunk);
	}
	return hash.hex();
}
