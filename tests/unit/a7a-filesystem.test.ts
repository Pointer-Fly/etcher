import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReadonlyFilesystem } from '../../lib/gui/a7a/filesystem';
import { storageVolumes } from '../../lib/gui/a7a/volumes';
import { createEmptyState } from '../../lib/gui/a7a/state';
import { buildFat32Metadata, planFat32 } from '../../lib/gui/a7a/fat32';
import type { EmmcSnapshot } from '../../lib/gui/a7a/service';

async function contents(
	filesystem: ReadonlyFilesystem,
	path: string,
): Promise<Buffer> {
	const result: Buffer[] = [];
	for await (const chunk of filesystem.file(path)) {
		result.push(chunk);
	}
	return Buffer.concat(result);
}

function fatFixture() {
	const layout = planFat32(262144);
	const sectors = new Map<number, Buffer>();
	for (const write of buildFat32Metadata(layout)) {
		for (let offset = 0; offset < write.data.length; offset += 512) {
			sectors.set(
				write.sectorOffset + offset / 512 - layout.partitionStartLba,
				Buffer.from(write.data.subarray(offset, offset + 512)),
			);
		}
	}
	const firstData = layout.reservedSectors + 2 * layout.fatSizeSectors;
	const root = Buffer.alloc(512);
	root.write('HELLO   TXT', 0, 'ascii');
	root[11] = 0x20;
	root.writeUInt16LE(3, 26);
	root.writeUInt32LE(5, 28);
	root.write('FOLDER     ', 32, 'ascii');
	root[43] = 0x10;
	root.writeUInt16LE(4, 58);
	root.write('EMPTY   BIN', 64, 'ascii');
	root[75] = 0x20;
	sectors.set(firstData, root);
	sectors.set(
		firstData + layout.sectorsPerCluster,
		Buffer.from('hello'.padEnd(512, '\0')),
	);
	const child = Buffer.alloc(512);
	child.write('CHILD   TXT', 0, 'ascii');
	child[11] = 0x20;
	child.writeUInt16LE(3, 26);
	child.writeUInt32LE(5, 28);
	sectors.set(firstData + layout.sectorsPerCluster * 2, child);
	const fat = sectors.get(layout.reservedSectors)!;
	fat.writeUInt32LE(0x0fffffff, 12);
	fat.writeUInt32LE(0x0fffffff, 16);
	const read = async (offset: number, length: number) => {
		const data = Buffer.alloc(length);
		for (let pos = 0; pos < length; ) {
			const absolute = offset + pos;
			const sector = sectors.get(Math.floor(absolute / 512));
			const count = Math.min(512 - (absolute % 512), length - pos);
			if (sector) {
				sector.copy(data, pos, absolute % 512, (absolute % 512) + count);
			}
			pos += count;
		}
		return data;
	};
	return {
		filesystem: new ReadonlyFilesystem(read, layout.partitionSectors * 512),
		sectors,
		layout,
		firstData,
	};
}

test('FAT32 reads root, nested directories, exact file bytes and empty files', async () => {
	const { filesystem } = fatFixture();
	await filesystem.open();
	const root = await filesystem.list('/');
	assert.equal(root.filesystem, 'FAT32');
	assert.equal(root.entries[0].name, 'FOLDER');
	assert.equal((await contents(filesystem, '/HELLO.TXT')).toString(), 'hello');
	assert.equal(
		(await contents(filesystem, '/FOLDER/CHILD.TXT')).toString(),
		'hello',
	);
	assert.equal((await contents(filesystem, '/EMPTY.BIN')).length, 0);
	assert.equal((await filesystem.preview('/HELLO.TXT')).content, 'hello');
	assert.equal((await filesystem.preview('/EMPTY.BIN')).bytes, 0);
	await assert.rejects(filesystem.list('/../'), /路径无效/);
	await assert.rejects(contents(filesystem, '/FOLDER'), /普通文件/);
});

test('FAT32 long names require a valid checksum and preserve Unicode', async () => {
	const fixture = fatFixture();
	const row = fixture.sectors.get(fixture.firstData)!;
	row.copy(row, 32, 0, 32);
	row.fill(0, 0, 32);
	row.fill(0, 64);
	row[0] = 0x41;
	row[11] = 0x0f;
	let checksum = 0;
	for (const byte of row.subarray(32, 43)) {
		checksum = (((checksum & 1) << 7) + (checksum >> 1) + byte) & 0xff;
	}
	row[13] = checksum;
	const utf16 = Buffer.alloc(26, 0xff);
	Buffer.from('测试文件.txt\0', 'utf16le').copy(utf16);
	utf16.copy(row, 1, 0, 10);
	utf16.copy(row, 14, 10, 22);
	utf16.copy(row, 28, 22);
	await fixture.filesystem.open();
	assert.equal(
		(await fixture.filesystem.list('/')).entries[0].name,
		'测试文件.txt',
	);
	assert.equal(
		(await contents(fixture.filesystem, '/测试文件.txt')).toString(),
		'hello',
	);
});

test('FAT32 rejects cyclic allocation chains instead of looping forever', async () => {
	const fixture = fatFixture();
	fixture.sectors
		.get(fixture.firstData)!
		.writeUInt32LE(fixture.layout.clusterSizeBytes + 1, 28);
	fixture.sectors.get(fixture.layout.reservedSectors)!.writeUInt32LE(3, 12);
	await fixture.filesystem.open();
	await assert.rejects(contents(fixture.filesystem, '/HELLO.TXT'), /簇链循环/);
});

test('FAT32 exports fragmented files through the exact end of file', async () => {
	const fixture = fatFixture();
	const bytes = fixture.layout.clusterSizeBytes;
	fixture.sectors.get(fixture.firstData)!.writeUInt32LE(bytes + 5, 28);
	const fat = fixture.sectors.get(fixture.layout.reservedSectors)!;
	fat.writeUInt32LE(5, 12);
	fat.writeUInt32LE(0x0fffffff, 20);
	fixture.sectors.set(
		fixture.firstData + 3 * fixture.layout.sectorsPerCluster,
		Buffer.from('world'.padEnd(512, '\0')),
	);
	await fixture.filesystem.open();
	const data = await contents(fixture.filesystem, '/HELLO.TXT');
	assert.equal(data.length, bytes + 5);
	assert.equal(data.subarray(0, 5).toString(), 'hello');
	assert.equal(data.subarray(bytes).toString(), 'world');
});

test('FAT16 supports its fixed root directory and 16-bit cluster chain', async () => {
	const total = 32768;
	const sectors = new Map<number, Buffer>();
	const boot = Buffer.alloc(512);
	boot[0] = 0xeb;
	boot.writeUInt16LE(512, 11);
	boot[13] = 2;
	boot.writeUInt16LE(1, 14);
	boot[16] = 2;
	boot.writeUInt16LE(512, 17);
	boot.writeUInt16LE(total, 19);
	boot.writeUInt16LE(64, 22);
	boot.writeUInt16LE(0xaa55, 510);
	sectors.set(0, boot);
	const root = Buffer.alloc(512);
	root.write('FILE    TXT');
	root[11] = 0x20;
	root.writeUInt16LE(2, 26);
	root.writeUInt32LE(2, 28);
	sectors.set(129, root);
	const fat = Buffer.alloc(512);
	fat.writeUInt16LE(0xffff, 4);
	sectors.set(1, fat);
	sectors.set(161, Buffer.from('ok'.padEnd(512, '\0')));
	const filesystem = new ReadonlyFilesystem(async (offset, length) => {
		const data = Buffer.alloc(length);
		for (let pos = 0; pos < length; pos += 512) {
			const sector = sectors.get((offset + pos) / 512);
			if (sector) {
				sector.copy(data, pos);
			}
		}
		return data;
	}, total * 512);
	await filesystem.open();
	assert.equal((await filesystem.list('/')).filesystem, 'FAT16');
	assert.equal((await contents(filesystem, '/FILE.TXT')).toString(), 'ok');
});

function extFixture() {
	const image = Buffer.alloc(128 * 1024);
	const sb = image.subarray(1024);
	sb.writeUInt32LE(32, 0);
	sb.writeUInt32LE(128, 4);
	sb.writeUInt32LE(32, 40);
	sb.writeUInt16LE(0xef53, 56);
	sb.writeUInt16LE(128, 88);
	sb.writeUInt32LE(0x42, 96);
	image.writeUInt32LE(5, 2048 + 8);
	const inode = (
		id: number,
		mode: number,
		size: number,
		block: number,
		extent = true,
	) => {
		const data = image.subarray(5 * 1024 + (id - 1) * 128);
		data.writeUInt16LE(mode, 0);
		data.writeUInt32LE(size, 4);
		data.writeUInt32LE(1700000000, 16);
		if (extent) {
			data.writeUInt32LE(0x80000, 32);
			data.writeUInt16LE(0xf30a, 40);
			data.writeUInt16LE(1, 42);
			data.writeUInt16LE(4, 44);
			data.writeUInt16LE(1, 56);
			data.writeUInt32LE(block, 60);
		} else {
			data.writeUInt32LE(block, 40);
		}
		return data;
	};
	inode(2, 0x41ed, 1024, 10);
	inode(12, 0x81a4, 5, 11);
	inode(13, 0x41ed, 1024, 12);
	inode(14, 0x81a4, 4, 13, false);
	const entry = (
		offset: number,
		id: number,
		name: string,
		length: number,
		type: number,
	) => {
		image.writeUInt32LE(id, offset);
		image.writeUInt16LE(length, offset + 4);
		image[offset + 6] = Buffer.byteLength(name);
		image[offset + 7] = type;
		image.write(name, offset + 8);
	};
	entry(10 * 1024, 2, '.', 12, 2);
	entry(10 * 1024 + 12, 2, '..', 12, 2);
	entry(10 * 1024 + 24, 12, 'hello.txt', 20, 1);
	entry(10 * 1024 + 44, 13, 'folder', 980, 2);
	entry(12 * 1024, 14, 'nested', 1024, 1);
	image.write('hello', 11 * 1024);
	image.write('test', 13 * 1024);
	const filesystem = new ReadonlyFilesystem(
		async (offset, count) => image.subarray(offset, offset + count),
		image.length,
	);
	return { filesystem, image, inode };
}

test('ext4 reads extents, nested directories and legacy direct blocks', async () => {
	const { filesystem } = extFixture();
	await filesystem.open();
	assert.equal((await filesystem.list('/')).filesystem, 'ext4');
	assert.equal((await contents(filesystem, '/hello.txt')).toString(), 'hello');
	assert.equal(
		(await contents(filesystem, '/folder/nested')).toString(),
		'test',
	);
});

test('file preview renders binary as hex and bounds large files to 64 KiB', async () => {
	const { filesystem, image, inode } = extFixture();
	image[11 * 1024] = 0;
	await filesystem.open();
	const preview = await filesystem.preview('/hello.txt');
	assert.equal(preview.encoding, 'HEX');
	assert.ok(preview.content.startsWith('00000000  00 65 6c 6c 6f'));
	const large = extFixture();
	large.inode(12, 0x81a4, 70 * 1024, 11).writeUInt16LE(70, 56);
	await large.filesystem.open();
	const limited = await large.filesystem.preview('/hello.txt');
	assert.equal(limited.truncated, true);
	assert.equal(limited.bytes, 70 * 1024);
	assert.equal(limited.content.split('\n').length, 4096);
});

test('ext4 zero-fills sparse extents, rejects encryption and invalid block ranges', async () => {
	const { filesystem, inode } = extFixture();
	const file = inode(12, 0x81a4, 2048, 11);
	file.writeUInt32LE(1, 52);
	await filesystem.open();
	const data = await contents(filesystem, '/hello.txt');
	assert.ok(data.subarray(0, 1024).every((byte) => byte === 0));
	assert.equal(data.subarray(1024, 1029).toString(), 'hello');
	const encrypted = extFixture();
	encrypted.image.writeUInt32LE(0x80800, 5 * 1024 + 11 * 128 + 32);
	await encrypted.filesystem.open();
	await assert.rejects(contents(encrypted.filesystem, '/hello.txt'), /已加密/);
	const invalid = extFixture();
	invalid.image.writeUInt32LE(999, 5 * 1024 + 11 * 128 + 60);
	await invalid.filesystem.open();
	await assert.rejects(
		contents(invalid.filesystem, '/hello.txt'),
		/extent 范围/,
	);
});

test('raw or unsupported filesystem is reported explicitly', async () => {
	const filesystem = new ReadonlyFilesystem(
		async (_offset, count) => Buffer.alloc(count),
		4096,
	);
	await assert.rejects(filesystem.open(), /未发现支持/);
});

test('hardware Boot1/Boot2 remain visible independently from USER GPT partitions', () => {
	const area = {
		node: 'mmcblk1',
		label: 'USER',
		cid: 'abc',
		bytes: 4096,
		readOnly: false,
		target: '',
		model: '',
	};
	const emmc = {
		area,
		areas: [
			area,
			{ ...area, node: 'mmcblk1boot0', label: 'BOOT0' },
			{ ...area, node: 'mmcblk1boot1', label: 'BOOT1' },
		],
		partitions: [
			{
				index: 1,
				name: 'boot',
				firstLba: '1',
				lastLba: '3',
				sectors: '3',
				sizeBytes: '1536',
				sizeDisplay: '',
			},
		],
		partitionTable: 'GPT',
		extCsd: { rpmbBytes: 4096 },
	} as EmmcSnapshot;
	const volumes = storageVolumes(emmc);
	assert.deepEqual(
		volumes.map((item) => item.name),
		['USER', 'Boot1', 'Boot2', 'boot', 'RPMB'],
	);
	assert.equal(volumes.find((item) => item.name === 'boot')!.offset, 512);
	assert.equal(volumes.find((item) => item.name === 'RPMB')!.browsable, false);
	assert.deepEqual(storageVolumes(null), []);
});

test('startup state has no chip, firmware or previous operation values', () => {
	const first = createEmptyState();
	const second = createEmptyState();
	assert.equal(first.emmc, null);
	assert.equal(first.firmware, null);
	assert.equal(first.connected, false);
	first.logs.push({ id: 1, time: '', message: '', level: 'info' });
	assert.equal(second.logs.length, 0);
});
