import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	Crc32,
	formatBytes,
	parseCid,
	parseExtCsd,
	parseGpt,
} from '../../lib/gui/a7a/protocol';

test('CRC32 matches the standard check vector', () => {
	const crc = new Crc32();
	crc.update(Buffer.from('123456789', 'ascii'));
	assert.equal(crc.hex(), 'CBF43926');
});

test('CID parser decodes the connected Y2P032 eMMC', () => {
	const cid = parseCid('9b010059325030333200f3122075a977');
	assert.equal(cid.manufacturerId, 0x9b);
	assert.equal(cid.oemId, '0100');
	assert.equal(cid.productName, 'Y2P032');
	assert.equal(cid.productRevision, '0.0');
	assert.equal(cid.serial, '0xf3122075');
	assert.equal(cid.productionDate, '09/2007');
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

test('formatBytes uses binary units', () => {
	assert.equal(formatBytes(512), '512 B');
	assert.equal(formatBytes(1536), '1536 B');
	assert.equal(formatBytes(1024 * 1024), '1.0 MiB');
	assert.equal(formatBytes(29.12 * 1024 * 1024 * 1024), '29.12 GiB');
});
