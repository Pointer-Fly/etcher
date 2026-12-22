// Read-only block filesystem access. The reader is confined to one validated volume.
// Layout references: Linux ext4 on-disk format; Microsoft FAT on-disk specification.
export type ReadAt = (offset: number, length: number) => Promise<Buffer>;
export interface FileEntry {
	name: string;
	kind: 'directory' | 'file' | 'link' | 'other';
	size: number;
	modified: string;
}
export interface DirectoryListing {
	filesystem: string;
	path: string;
	entries: FileEntry[];
}
export interface FilePreview {
	path: string;
	bytes: number;
	truncated: boolean;
	encoding: 'UTF-8' | 'HEX';
	content: string;
}
interface Node extends FileEntry {
	id: number;
}
interface Extent {
	logical: number;
	physical: number;
	count: number;
	zero?: boolean;
}
interface Inode {
	data: Buffer;
	size: number;
	kind: FileEntry['kind'];
	modified: string;
	flags: number;
}
const DIRECTORY_LIMIT = 32 * 1024 * 1024;

export class ReadonlyFilesystem {
	public format = '';
	private sectorSize = 512;
	private clusterSize = 0;
	private fatOffset = 0;
	private fatSize = 0;
	private dataOffset = 0;
	private rootOffset = 0;
	private rootSize = 0;
	private rootId = 0;
	private clusters = 0;
	private fat32 = false;
	private blockSize = 0;
	private inodeSize = 0;
	private inodesPerGroup = 0;
	private descriptorSize = 0;
	private descriptorsOffset = 0;
	private inodeCount = 0;
	private blockCount = 0;
	private cache = new Map<string, Buffer>();

	constructor(
		private readonly source: ReadAt,
		private readonly bytes: number,
	) {}

	public async open(): Promise<void> {
		const boot = await this.read(0, Math.min(4096, this.bytes));
		if (boot.length >= 2048 && boot.readUInt16LE(1080) === 0xef53) {
			const sb = boot.subarray(1024);
			const incompatible = sb.readUInt32LE(96);
			const supported =
				0x2 | 0x40 | 0x80 | 0x200 | 0x400 | 0x2000 | 0x4000 | 0x10000;
			if (incompatible & ~supported) {
				throw new Error('此 ext4 功能或未完成的日志恢复暂不支持');
			}
			if (sb.readUInt32LE(100) & 0x200) {
				throw new Error('暂不支持 ext4 bigalloc');
			}
			const logBlock = sb.readUInt32LE(24);
			if (logBlock > 6) {
				throw new Error('ext4 块大小无效');
			}
			this.blockSize = 1024 * 2 ** logBlock;
			this.inodeSize = sb.readUInt16LE(88) || 128;
			this.inodesPerGroup = sb.readUInt32LE(40);
			this.inodeCount = sb.readUInt32LE(0);
			this.blockCount =
				sb.readUInt32LE(4) +
				(incompatible & 0x80 ? sb.readUInt32LE(336) * 2 ** 32 : 0);
			this.descriptorSize = incompatible & 0x80 ? sb.readUInt16LE(254) : 32;
			this.descriptorsOffset = this.blockSize === 1024 ? 2048 : this.blockSize;
			if (
				!this.inodesPerGroup ||
				this.inodeSize < 128 ||
				this.inodeSize > this.blockSize ||
				this.descriptorSize < 32 ||
				this.descriptorSize > this.blockSize ||
				this.blockCount * this.blockSize > this.bytes
			) {
				throw new Error('ext4 超级块范围无效');
			}
			this.rootId = 2;
			this.format = 'ext4';
			return;
		}
		if (
			boot.length >= 512 &&
			boot.readUInt16LE(510) === 0xaa55 &&
			(boot[0] === 0xeb || boot[0] === 0xe9)
		) {
			this.sectorSize = boot.readUInt16LE(11);
			const sectorsPerCluster = boot[13];
			const reserved = boot.readUInt16LE(14);
			const fats = boot[16];
			const roots = boot.readUInt16LE(17);
			const total = boot.readUInt16LE(19) || boot.readUInt32LE(32);
			const fatSectors = boot.readUInt16LE(22) || boot.readUInt32LE(36);
			if (
				![512, 1024, 2048, 4096].includes(this.sectorSize) ||
				!sectorsPerCluster ||
				sectorsPerCluster & (sectorsPerCluster - 1) ||
				!reserved ||
				!fats ||
				fats > 2 ||
				!fatSectors
			) {
				throw new Error('FAT 参数无效或该文件系统暂不支持');
			}
			this.rootSize = roots * 32;
			const rootSectors = Math.ceil(this.rootSize / this.sectorSize);
			this.fatOffset = reserved * this.sectorSize;
			this.fatSize = fatSectors * this.sectorSize;
			this.rootOffset = (reserved + fats * fatSectors) * this.sectorSize;
			this.dataOffset = this.rootOffset + rootSectors * this.sectorSize;
			this.clusterSize = sectorsPerCluster * this.sectorSize;
			this.clusters = Math.floor(
				(total * this.sectorSize - this.dataOffset) / this.clusterSize,
			);
			if (this.clusters < 4085) {
				throw new Error('暂不支持 FAT12');
			}
			this.fat32 = this.clusters >= 65525;
			if (
				total * this.sectorSize > this.bytes ||
				this.clusters * (this.fat32 ? 4 : 2) > this.fatSize
			) {
				throw new Error('FAT 文件系统超出分区范围');
			}
			if (this.fat32) {
				this.rootId = boot.readUInt32LE(44) & 0x0fffffff;
				const flags = boot.readUInt16LE(40);
				if (flags & 0x80) {
					const active = flags & 0xf;
					if (active >= fats) {
						throw new Error('FAT 活动表无效');
					}
					this.fatOffset += active * this.fatSize;
				}
			} else {
				this.rootId = 0;
			}
			this.format = this.fat32 ? 'FAT32' : 'FAT16';
			return;
		}
		throw new Error(
			'未发现支持的文件系统（FAT16 / FAT32 / ext4）；该区域可能是原始镜像',
		);
	}

	public async list(path: string): Promise<DirectoryListing> {
		const node = await this.resolve(path);
		if (node.kind !== 'directory') {
			throw new Error('目标不是目录');
		}
		const entries = await this.directory(node);
		return {
			filesystem: this.format,
			path,
			entries: entries.map(({ id: _id, ...entry }) => entry),
		};
	}

	public async preview(path: string): Promise<FilePreview> {
		const node = await this.resolve(path);
		if (node.kind !== 'file') {
			throw new Error('只能打开普通文件');
		}
		const limit = 64 * 1024;
		const chunks: Buffer[] = [];
		let count = 0;
		for await (const chunk of this.file(path)) {
			const take = Math.min(limit - count, chunk.length);
			chunks.push(chunk.subarray(0, take));
			count += take;
			if (count >= limit) {
				break;
			}
		}
		const data = Buffer.concat(chunks);
		const text = data.toString('utf8');
		const binary = /[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/.test(text);
		const lines: string[] = [];
		if (binary) {
			for (let pos = 0; pos < data.length; pos += 16) {
				const row = data.subarray(pos, pos + 16);
				lines.push(
					`${pos.toString(16).padStart(8, '0')}  ${Array.from(row)
						.map((byte) => byte.toString(16).padStart(2, '0'))
						.join(' ')
						.padEnd(47, ' ')}  ${Array.from(row)
						.map((byte) =>
							byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '.',
						)
						.join('')}`,
				);
			}
		}
		return {
			path,
			bytes: node.size,
			truncated: node.size > limit,
			encoding: binary ? 'HEX' : 'UTF-8',
			content: binary ? lines.join('\n') : text,
		};
	}

	public async *file(path: string): AsyncGenerator<Buffer> {
		const node = await this.resolve(path);
		if (node.kind !== 'file') {
			throw new Error('只能导出普通文件');
		}
		if (!node.size) {
			return;
		}
		if (this.format === 'ext4') {
			yield* this.extData(await this.inode(node.id));
		} else {
			let remaining = node.size;
			let runStart = 0;
			let runCount = 0;
			let previous = 0;
			const maxClusters = Math.max(
				1,
				Math.floor((1024 * 1024) / this.clusterSize),
			);
			for await (const cluster of this.chain(node.id)) {
				if (remaining <= 0) {
					break;
				}
				if (runCount && (cluster !== previous + 1 || runCount >= maxClusters)) {
					const data = await this.read(
						this.clusterOffset(runStart),
						Math.min(remaining, runCount * this.clusterSize),
					);
					remaining -= data.length;
					yield data;
					runCount = 0;
				}
				if (!runCount) {
					runStart = cluster;
				}
				runCount++;
				previous = cluster;
				if (runCount * this.clusterSize >= remaining) {
					break;
				}
			}
			if (runCount && remaining > 0) {
				const data = await this.read(
					this.clusterOffset(runStart),
					Math.min(remaining, runCount * this.clusterSize),
				);
				remaining -= data.length;
				yield data;
			}
			if (remaining) {
				throw new Error('FAT 文件簇链提前结束');
			}
		}
	}

	private async read(offset: number, length: number): Promise<Buffer> {
		if (
			!Number.isSafeInteger(offset) ||
			!Number.isSafeInteger(length) ||
			offset < 0 ||
			length < 0 ||
			offset + length > this.bytes
		) {
			throw new Error('文件系统引用了分区以外的数据');
		}
		if (!length) {
			return Buffer.alloc(0);
		}
		const data = await this.source(offset, length);
		if (data.length !== length) {
			throw new Error('文件系统数据读取不完整');
		}
		return data;
	}

	private async cached(offset: number, length: number): Promise<Buffer> {
		const key = `${offset}:${length}`;
		let data = this.cache.get(key);
		if (!data) {
			data = await this.read(offset, length);
			if (this.cache.size >= 256) {
				this.cache.delete(this.cache.keys().next().value!);
			}
			this.cache.set(key, data);
		}
		return data;
	}

	private async resolve(path: string): Promise<Node> {
		if (
			typeof path !== 'string' ||
			!path.startsWith('/') ||
			path.length > 4096 ||
			path.includes('\0') ||
			path.split('/').some((part) => part === '.' || part === '..')
		) {
			throw new Error('文件路径无效');
		}
		let current: Node = {
			id: this.rootId,
			name: '/',
			kind: 'directory',
			size: 0,
			modified: '',
		};
		for (const part of path.split('/').filter(Boolean)) {
			if (current.kind !== 'directory') {
				throw new Error('路径包含非目录项目');
			}
			const next = (await this.directory(current)).find(
				(entry) => entry.name === part,
			);
			if (!next) {
				throw new Error('文件已不存在，请刷新目录');
			}
			current = next;
		}
		return current;
	}

	private async directory(node: Node): Promise<Node[]> {
		if (this.format === 'ext4') {
			const inode = await this.inode(node.id);
			if (inode.kind !== 'directory' || inode.size > DIRECTORY_LIMIT) {
				throw new Error('目录类型无效或目录过大');
			}
			const entries: Node[] = [];
			for await (const data of this.extData(inode)) {
				for (let block = 0; block < data.length; block += this.blockSize) {
					const end = Math.min(data.length, block + this.blockSize);
					for (let offset = block; offset + 8 <= end; ) {
						const id = data.readUInt32LE(offset);
						const length = data.readUInt16LE(offset + 4);
						const nameLength = data[offset + 6];
						if (
							length < 8 ||
							length % 4 ||
							offset + length > end ||
							nameLength > length - 8
						) {
							throw new Error('ext4 目录记录损坏');
						}
						const name = data
							.subarray(offset + 8, offset + 8 + nameLength)
							.toString('utf8');
						if (id && name !== '.' && name !== '..') {
							const child = await this.inode(id);
							entries.push({
								id,
								name,
								kind: child.kind,
								size: child.size,
								modified: child.modified,
							});
						}
						offset += length;
					}
				}
			}
			return sortEntries(entries);
		}
		const chunks: Buffer[] = [];
		if (!this.fat32 && node.id === 0) {
			chunks.push(await this.read(this.rootOffset, this.rootSize));
		} else {
			let bytes = 0;
			for await (const cluster of this.chain(node.id)) {
				if ((bytes += this.clusterSize) > DIRECTORY_LIMIT) {
					throw new Error('FAT 目录过大');
				}
				const chunk = await this.read(
					this.clusterOffset(cluster),
					this.clusterSize,
				);
				chunks.push(chunk);
				let end = false;
				for (let i = 0; i < chunk.length; i += 32) {
					if (!chunk[i]) {
						end = true;
						break;
					}
				}
				if (end) {
					break;
				}
			}
		}
		const data = Buffer.concat(chunks);
		const entries: Node[] = [];
		let longParts = new Map<number, string>();
		let expected = 0;
		let checksum = -1;
		for (let offset = 0; offset + 32 <= data.length; offset += 32) {
			const row = data.subarray(offset, offset + 32);
			if (!row[0]) {
				break;
			}
			if (row[0] === 0xe5) {
				longParts.clear();
				expected = 0;
				continue;
			}
			if (row[11] === 0xf) {
				const sequence = row[0] & 0x1f;
				if (row[0] & 0x40) {
					longParts = new Map();
					expected = sequence;
					checksum = row[13];
				}
				if (
					!sequence ||
					sequence !== expected ||
					checksum !== row[13] ||
					row[12] ||
					row.readUInt16LE(26)
				) {
					longParts.clear();
					expected = 0;
					continue;
				}
				longParts.set(
					sequence,
					Buffer.concat([
						row.subarray(1, 11),
						row.subarray(14, 26),
						row.subarray(28, 32),
					]).toString('utf16le'),
				);
				expected--;
				continue;
			}
			let shortChecksum = 0;
			for (let i = 0; i < 11; i++) {
				shortChecksum =
					(((shortChecksum & 1) << 7) + (shortChecksum >> 1) + row[i]) & 0xff;
			}
			const base = row.subarray(0, 8).toString('latin1').trim();
			const ext = row.subarray(8, 11).toString('latin1').trim();
			let name = `${row[12] & 8 ? base.toLowerCase() : base}${ext ? '.' + (row[12] & 16 ? ext.toLowerCase() : ext) : ''}`;
			if (longParts.size && !expected && checksum === shortChecksum) {
				name = [...longParts.entries()]
					.sort(([a], [b]) => a - b)
					.map(([, text]) => text)
					.join('')
					.split('\0')[0]
					.replace(/\uffff/g, '');
			}
			longParts.clear();
			expected = 0;
			if (row[11] & 8 || name === '.' || name === '..') {
				continue;
			}
			entries.push({
				id:
					row.readUInt16LE(26) +
					(this.fat32 ? (row.readUInt16LE(20) & 0xfff) * 65536 : 0),
				name,
				kind: row[11] & 0x10 ? 'directory' : 'file',
				size: row.readUInt32LE(28),
				modified: fatDate(row),
			});
		}
		return sortEntries(entries);
	}

	private clusterOffset(cluster: number): number {
		if (
			!Number.isInteger(cluster) ||
			cluster < 2 ||
			cluster >= this.clusters + 2
		) {
			throw new Error('FAT 簇号超出范围');
		}
		return this.dataOffset + (cluster - 2) * this.clusterSize;
	}

	private async *chain(start: number): AsyncGenerator<number> {
		let cluster = start;
		const visited = new Set<number>();
		while (cluster < (this.fat32 ? 0x0ffffff8 : 0xfff8)) {
			this.clusterOffset(cluster);
			if (visited.has(cluster) || visited.size >= 1_048_576) {
				throw new Error('FAT 簇链循环或超出读取上限');
			}
			visited.add(cluster);
			yield cluster;
			const pos = cluster * (this.fat32 ? 4 : 2);
			if (pos + 4 > this.fatSize) {
				throw new Error('FAT 表索引超出范围');
			}
			const aligned = Math.floor(pos / 512) * 512;
			const fat = await this.cached(this.fatOffset + aligned, 512);
			cluster = this.fat32
				? fat.readUInt32LE(pos - aligned) & 0x0fffffff
				: fat.readUInt16LE(pos - aligned);
		}
	}

	private async inode(id: number): Promise<Inode> {
		if (!Number.isInteger(id) || id < 1 || id > this.inodeCount) {
			throw new Error('ext4 inode 超出范围');
		}
		const group = Math.floor((id - 1) / this.inodesPerGroup);
		const descriptor = await this.cached(
			this.descriptorsOffset + group * this.descriptorSize,
			this.descriptorSize,
		);
		const table =
			descriptor.readUInt32LE(8) +
			(this.descriptorSize >= 64 ? descriptor.readUInt32LE(40) * 2 ** 32 : 0);
		const data = await this.cached(
			table * this.blockSize +
				((id - 1) % this.inodesPerGroup) * this.inodeSize,
			this.inodeSize,
		);
		const type = data.readUInt16LE(0) & 0xf000;
		const kind =
			type === 0x4000
				? 'directory'
				: type === 0x8000
					? 'file'
					: type === 0xa000
						? 'link'
						: 'other';
		const size =
			data.readUInt32LE(4) +
			(kind === 'file' || kind === 'directory'
				? data.readUInt32LE(108) * 2 ** 32
				: 0);
		if (!Number.isSafeInteger(size) || size > this.bytes) {
			throw new Error('ext4 文件大小无效');
		}
		return {
			data,
			size,
			kind,
			flags: data.readUInt32LE(32),
			modified: new Date(data.readUInt32LE(16) * 1000).toISOString(),
		};
	}

	private async extents(
		tree: Buffer,
		depthLimit = 5,
		visited = new Set<number>(),
	): Promise<Extent[]> {
		if (tree.length < 12 || tree.readUInt16LE(0) !== 0xf30a) {
			throw new Error('ext4 extent 头无效');
		}
		const entries = tree.readUInt16LE(2);
		const depth = tree.readUInt16LE(6);
		if (depth > depthLimit || 12 + entries * 12 > tree.length) {
			throw new Error('ext4 extent 深度或长度无效');
		}
		const result: Extent[] = [];
		for (let index = 0; index < entries; index++) {
			const pos = 12 + index * 12;
			if (depth) {
				const block =
					tree.readUInt32LE(pos + 4) + tree.readUInt16LE(pos + 8) * 2 ** 32;
				if (
					!block ||
					block >= this.blockCount ||
					visited.has(block) ||
					visited.size > 65536
				) {
					throw new Error('ext4 extent 索引损坏');
				}
				visited.add(block);
				const child = await this.read(block * this.blockSize, this.blockSize);
				if (child.readUInt16LE(6) !== depth - 1) {
					throw new Error('ext4 extent 层级不一致');
				}
				result.push(...(await this.extents(child, depth - 1, visited)));
			} else {
				const count = tree.readUInt16LE(pos + 4);
				result.push({
					logical: tree.readUInt32LE(pos),
					physical:
						tree.readUInt16LE(pos + 6) * 2 ** 32 + tree.readUInt32LE(pos + 8),
					count: count > 32768 ? count - 32768 : count,
					zero: count > 32768,
				});
			}
		}
		return result;
	}

	private async legacyBlock(inode: Buffer, index: number): Promise<number> {
		if (index < 12) {
			return inode.readUInt32LE(40 + index * 4);
		}
		let remaining = index - 12;
		const perBlock = this.blockSize / 4;
		for (let depth = 1; depth <= 3; depth++) {
			const capacity = perBlock ** depth;
			if (remaining >= capacity) {
				remaining -= capacity;
				continue;
			}
			let block = inode.readUInt32LE(40 + (11 + depth) * 4);
			for (let level = depth - 1; level >= 0 && block; level--) {
				if (block >= this.blockCount) {
					throw new Error('ext 块索引超出范围');
				}
				const table = await this.cached(block * this.blockSize, this.blockSize);
				const slot = Math.floor(remaining / perBlock ** level);
				remaining %= perBlock ** level;
				block = table.readUInt32LE(slot * 4);
			}
			return block;
		}
		throw new Error('ext 文件块索引过大');
	}

	private async *extData(inode: Inode): AsyncGenerator<Buffer> {
		if (inode.flags & 0x800) {
			throw new Error('此目录或文件已加密，无法浏览或导出');
		}
		if (inode.flags & 0x10000000) {
			throw new Error('暂不支持 ext4 inline_data');
		}
		const extents =
			inode.flags & 0x80000
				? await this.extents(inode.data.subarray(40, 100))
				: null;
		if (extents) {
			let end = 0;
			for (const extent of extents) {
				if (
					!extent.count ||
					extent.logical < end ||
					!extent.physical ||
					extent.physical + extent.count > this.blockCount
				) {
					throw new Error('ext4 extent 范围无效');
				}
				end = extent.logical + extent.count;
			}
		}
		let cursor = 0;
		for (let offset = 0; offset < inode.size; ) {
			const logical = Math.floor(offset / this.blockSize);
			let physical = 0;
			let blocks = 1;
			if (extents) {
				while (
					cursor < extents.length &&
					extents[cursor].logical + extents[cursor].count <= logical
				) {
					cursor++;
				}
				const extent = extents[cursor];
				if (extent && logical >= extent.logical) {
					physical = extent.zero
						? 0
						: extent.physical + logical - extent.logical;
					blocks = extent.logical + extent.count - logical;
				} else {
					blocks = extent
						? extent.logical - logical
						: Math.ceil((inode.size - offset) / this.blockSize);
				}
			} else {
				physical = await this.legacyBlock(inode.data, logical);
			}
			if (physical >= this.blockCount) {
				throw new Error('ext4 数据块超出范围');
			}
			const count = Math.min(
				inode.size - offset,
				blocks * this.blockSize,
				1024 * 1024,
			);
			yield physical
				? await this.read(physical * this.blockSize, count)
				: Buffer.alloc(count);
			offset += count;
		}
	}
}

function sortEntries(entries: Node[]): Node[] {
	return entries.sort(
		(a, b) =>
			Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
			a.name.localeCompare(b.name),
	);
}
function fatDate(row: Buffer): string {
	const date = row.readUInt16LE(24);
	const time = row.readUInt16LE(22);
	if (!date) {
		return '';
	}
	return new Date(
		1980 + (date >> 9),
		((date >> 5) & 15) - 1,
		date & 31,
		time >> 11,
		(time >> 5) & 63,
		(time & 31) * 2,
	).toISOString();
}
