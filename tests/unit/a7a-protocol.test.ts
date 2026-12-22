import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	Crc32,
	formatBytes,
	parseCid,
	parseExtCsd,
	parseGpt,
	parseMbr,
} from '../../lib/gui/a7a/protocol';
import { buildFat32Metadata, planFat32 } from '../../lib/gui/a7a/fat32';
import { createBusDiagnosis } from '../../lib/gui/a7a/bus-diagnosis';

test('CRC32 matches the standard check vector', () => {
	const crc = new Crc32();
	crc.update(Buffer.from('123456789', 'ascii'));
	assert.equal(crc.hex(), 'CBF43926');
});

test('CID parser decodes the connected Y2P032 eMMC', () => {
	const cid = parseCid('9b010059325030333200f3122075a977');
	assert.equal(cid.manufacturerId, 0x9b);
	assert.equal(cid.manufacturer, 'YMTC');
	assert.equal(cid.manufacturerBank, 0);
	assert.equal(cid.oemId, '00');
	assert.equal(cid.productName, 'Y2P032');
	assert.equal(cid.productRevision, '0.0');
	assert.equal(cid.serial, '0xf3122075');
	assert.equal(cid.productionDate, '10/2022');
});

test('CID parser preserves raw identity and owner-confirmed HOSIN sample', () => {
	const cid = parseCid('d62d0043303947303051280d85143b29');
	assert.equal(cid.cid, 'd62d0043303947303051280d85143b29');
	assert.equal(cid.manufacturerId, 0xd6);
	assert.equal(cid.manufacturer, 'HOSIN（宏芯宇）');
	assert.equal(cid.manufacturerBank, 11);
	assert.equal(cid.oemId, '00');
	assert.equal(cid.productName, 'C09G00');
	assert.equal(cid.productRevision, '5.1');
	assert.equal(cid.serial, '0x280d8514');
	assert.equal(cid.productionDate, '03/2024');
});

test('unconfirmed D6 samples are not assigned to either HOSIN or FORESEE', () => {
	for (const raw of [
		'd6010341334135354351280d85143b29',
		'd62d0043303947303051280d85153b29',
	]) {
		const cid = parseCid(raw);
		assert.equal(cid.manufacturerId, 0xd6);
		assert.equal(cid.manufacturer, 'Unknown (0xD6)');
	}
});

test('EXT_CSD parser exposes capacity, bus mode, RPMB and health', () => {
	const raw = Buffer.alloc(512);
	raw.writeUInt32LE(61_071_360, 212);
	raw[192] = 8;
	raw[196] = 0x57;
	raw[183] = 0x06;
	raw[185] = 0x03;
	raw[179] = 0x08;
	raw[168] = 0x80;
	raw[155] = 1;
	raw[267] = 1;
	raw[268] = 1;
	raw[269] = 2;
	const parsed = parseExtCsd(raw.toString('hex'));
	assert.equal(parsed.extCsdRevision, 8);
	assert.equal(parsed.mmcVersion, 'eMMC 5.1');
	assert.equal(parsed.interfaceMode, 'HS400');
	assert.equal(parsed.busWidthBits, 8);
	assert.equal(parsed.capacityBytes, 61_071_360 * 512);
	assert.equal(parsed.rpmbBytes, 16 * 1024 * 1024);
	assert.equal(parsed.lifeA, 1);
	assert.equal(parsed.lifeB, 2);
	assert.equal(parsed.bootEnabled, true);
	assert.equal(parsed.bootPartition, 1);
	assert.equal(parsed.rawHex.length, 1024);
});

test('GPT parser reads partition names and LBA ranges', () => {
	const header = Buffer.alloc(34 * 512);
	header[510] = 0x55;
	header[511] = 0xaa;
	header.write('EFI PART', 512, 'ascii');
	header.writeBigUInt64LE(BigInt(2), 584);
	header.writeUInt32LE(4, 592);
	header.writeUInt32LE(128, 596);
	const entry = 1024;
	header.fill(0x11, entry, entry + 16);
	header.writeBigUInt64LE(BigInt(2048), entry + 32);
	header.writeBigUInt64LE(BigInt(4095), entry + 40);
	header.write('boot', entry + 56, 'utf16le');
	const parts = parseGpt(header);
	assert.equal(parts.length, 1);
	assert.equal(parts[0].name, 'boot');
	assert.equal(parts[0].firstLba, '2048');
	assert.equal(parts[0].lastLba, '4095');
	assert.equal(parts[0].sectors, '2048');
	assert.equal(parts[0].sizeDisplay, '1.0 MiB');
});

test('MBR parser identifies the formatted FAT32 partition', () => {
	const layout = planFat32(61_071_360);
	const writes = buildFat32Metadata(layout, 0x12345678);
	const mbr = writes.find((write) => write.sectorOffset === 0)?.data;
	assert.ok(mbr);
	const parts = parseMbr(mbr);
	assert.equal(parts.length, 1);
	assert.equal(parts[0].name, 'FAT32');
	assert.equal(parts[0].firstLba, '2048');
	assert.equal(parts[0].sectors, String(layout.partitionSectors));
});

test('formatBytes uses binary units', () => {
	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(1536), '1536 B');
	assert.equal(formatBytes(1024 * 1024), '1.0 MiB');
	assert.equal(formatBytes(29.12 * 1024 * 1024 * 1024), '29.12 GiB');
});

test('FAT32 planner creates a valid large single partition', () => {
	const layout = planFat32(61_071_360);
	assert.equal(layout.partitionStartLba, 2048);
	assert.equal(layout.partitionSectors, 61_069_312);
	assert.equal(layout.sectorsPerCluster, 8);
	assert.equal(layout.clusterSizeBytes, 4096);
	assert.ok(layout.clusterCount > 65_525);
	assert.ok(layout.clusterCount < 0x0ffffff5);
});

test('FAT32 metadata contains MBR, boot backup, FSInfo and mirrored FAT heads', () => {
	const layout = planFat32(61_071_360);
	const writes = buildFat32Metadata(layout, 0x12345678);
	const bySector = new Map(writes.map((write) => [write.sectorOffset, write.data]));
	const mbr = bySector.get(0);
	const boot = bySector.get(2048);
	const fsinfo = bySector.get(2049);
	const fat1 = bySector.get(2048 + layout.reservedSectors);
	const fat2 = bySector.get(2048 + layout.reservedSectors + layout.fatSizeSectors);
	assert.ok(mbr && boot && fsinfo && fat1 && fat2);
	assert.equal(mbr[510], 0x55);
	assert.equal(mbr[511], 0xaa);
	assert.equal(mbr[446 + 4], 0x0c);
	assert.equal(mbr.readUInt32LE(446 + 8), 2048);
	assert.equal(boot.subarray(82, 90).toString('ascii'), 'FAT32   ');
	assert.equal(boot.readUInt32LE(32), layout.partitionSectors);
	assert.equal(boot.readUInt32LE(36), layout.fatSizeSectors);
	assert.equal(boot.readUInt32LE(44), 2);
	assert.equal(fsinfo.readUInt32LE(0), 0x41615252);
	assert.equal(fsinfo.readUInt32LE(484), 0x61417272);
	assert.equal(fsinfo.readUInt32LE(508), 0xaa550000);
	assert.equal(fat1.readUInt32LE(0), 0x0ffffff8);
	assert.equal(fat1.readUInt32LE(8), 0x0fffffff);
	assert.deepEqual(bySector.get(layout.partitionStartLba + 6), boot);
	assert.deepEqual(fat2, fat1);
});

test('bus diagnosis identifies 8-bit solder fallback when 1-bit succeeds', () => {
	const attempts = [
		{
			width: 8 as const,
			hz: 200_000_000,
			isp: true,
			configureOk: false,
			usbReset: false,
			discovered: false,
			error: 'eMMC 重新初始化后未识别到芯片',
		},
		{
			width: 1 as const,
			hz: 12_000_000,
			isp: false,
			configureOk: true,
			usbReset: true,
			discovered: true,
		},
	];
	const diagnosis = createBusDiagnosis(8, attempts, attempts[1]);
	assert.equal(diagnosis.status, 'fallback');
	assert.match(diagnosis.headline, /8-bit 读取失败，1-bit 可以识别/);
	assert.ok(diagnosis.summary.includes('虚焊'));
	assert.ok(diagnosis.checks.some((item) => item.includes('DAT4–DAT7')));
	assert.equal(diagnosis.usbResetObserved, true);
});

test('bus diagnosis reports power or short-circuit checks when all widths fail', () => {
	const attempts = [
		{
			width: 8 as const,
			hz: 200_000_000,
			isp: true,
			configureOk: false,
			usbReset: false,
			discovered: false,
		},
		{
			width: 1 as const,
			hz: 12_000_000,
			isp: false,
			configureOk: false,
			usbReset: true,
			discovered: false,
		},
	];
	const diagnosis = createBusDiagnosis(8, attempts);
	assert.equal(diagnosis.status, 'failed');
	assert.ok(diagnosis.summary.includes('短路'));
	assert.ok(diagnosis.checks.some((item) => item.includes('VCC/VCCQ')));
	assert.ok(diagnosis.checks.some((item) => item.includes('CLK、CMD、DAT0')));
});
