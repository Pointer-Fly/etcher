export const BYTES_PER_SECTOR_FAT = 512;
export const FAT32_PARTITION_START_LBA = 2048;

const RESERVED_SECTORS = 32;
const NUM_FATS = 2;
const ROOT_CLUSTER = 2;
const MAX_FAT32_CLUSTERS = 0x0ffffff5;
const MIN_FAT32_CLUSTERS = 65525;

export interface Fat32Layout {
	totalSectors: number;
	partitionStartLba: number;
	partitionSectors: number;
	reservedSectors: number;
	fatCount: number;
	fatSizeSectors: number;
	sectorsPerCluster: number;
	clusterSizeBytes: number;
	clusterCount: number;
	rootCluster: number;
	volumeLabel: string;
}

export interface Fat32Write {
	sectorOffset: number;
	data: Buffer;
}

export function planFat32(totalSectors: number): Fat32Layout {
	if (!Number.isSafeInteger(totalSectors) || totalSectors <= 0) {
		throw new Error('eMMC 容量无效');
	}
	if (totalSectors > 0xffffffff) {
		throw new Error('MBR/FAT32 单分区最大支持 2 TiB');
	}
	const partitionStartLba = FAT32_PARTITION_START_LBA;
	const partitionSectors = totalSectors - partitionStartLba;
	if (partitionSectors <= 0) {
		throw new Error('eMMC 容量过小，无法创建 FAT32 分区');
	}

	const candidates = [8, 16, 32, 64, 128, 4, 2, 1];
	for (const sectorsPerCluster of candidates) {
		const calculated = calculateFat(partitionSectors, sectorsPerCluster);
		if (
			calculated.clusterCount >= MIN_FAT32_CLUSTERS &&
			calculated.clusterCount <= MAX_FAT32_CLUSTERS
		) {
			return {
				totalSectors,
				partitionStartLba,
				partitionSectors,
				reservedSectors: RESERVED_SECTORS,
				fatCount: NUM_FATS,
				fatSizeSectors: calculated.fatSizeSectors,
				sectorsPerCluster,
				clusterSizeBytes: sectorsPerCluster * BYTES_PER_SECTOR_FAT,
				clusterCount: calculated.clusterCount,
				rootCluster: ROOT_CLUSTER,
				volumeLabel: 'A7A EMMC',
			};
		}
	}
	throw new Error('当前容量无法生成合法 FAT32 参数');
}

export function buildFat32Metadata(layout: Fat32Layout, volumeId?: number): Fat32Write[] {
	const writes: Fat32Write[] = [];
	const mbr = Buffer.alloc(BYTES_PER_SECTOR_FAT);
	const entryOffset = 446;
	mbr[entryOffset] = 0x00;
	mbr[entryOffset + 1] = 0xfe;
	mbr[entryOffset + 2] = 0xff;
	mbr[entryOffset + 3] = 0xff;
	mbr[entryOffset + 4] = 0x0c;
	mbr[entryOffset + 5] = 0xfe;
	mbr[entryOffset + 6] = 0xff;
	mbr[entryOffset + 7] = 0xff;
	mbr.writeUInt32LE(layout.partitionStartLba, entryOffset + 8);
	mbr.writeUInt32LE(layout.partitionSectors, entryOffset + 12);
	mbr[510] = 0x55;
	mbr[511] = 0xaa;
	writes.push({ sectorOffset: 0, data: mbr });

	const boot = buildBootSector(layout, volumeId ?? (Date.now() >>> 0));
	writes.push({ sectorOffset: layout.partitionStartLba, data: boot });

	const info = buildFsInfo(layout);
	writes.push({ sectorOffset: layout.partitionStartLba + 1, data: info });
	writes.push({ sectorOffset: layout.partitionStartLba + 6, data: Buffer.from(boot) });
	writes.push({ sectorOffset: layout.partitionStartLba + 7, data: Buffer.from(info) });

	const fatHead = Buffer.alloc(BYTES_PER_SECTOR_FAT);
	fatHead.writeUInt32LE(0x0ffffff8, 0);
	fatHead.writeUInt32LE(0x0fffffff, 4);
	fatHead.writeUInt32LE(0x0fffffff, 8);
	const firstFatSector = layout.partitionStartLba + layout.reservedSectors;
	writes.push({ sectorOffset: firstFatSector, data: Buffer.from(fatHead) });
	writes.push({
		sectorOffset: firstFatSector + layout.fatSizeSectors,
		data: Buffer.from(fatHead),
	});

	const rootSector =
		layout.partitionStartLba +
		layout.reservedSectors +
		layout.fatCount * layout.fatSizeSectors +
		(layout.rootCluster - ROOT_CLUSTER) * layout.sectorsPerCluster;
	writes.push({
		sectorOffset: rootSector,
		data: Buffer.alloc(layout.clusterSizeBytes),
	});
	return writes;
}

function calculateFat(
	partitionSectors: number,
	sectorsPerCluster: number,
): { clusterCount: number; fatSizeSectors: number } {
	let fatSizeSectors = 1;
	let clusterCount = 0;
	for (let pass = 0; pass < 8; pass++) {
		const dataSectors =
			partitionSectors - RESERVED_SECTORS - NUM_FATS * fatSizeSectors;
		clusterCount = Math.floor(dataSectors / sectorsPerCluster);
		const nextFatSize = Math.ceil(((clusterCount + 2) * 4) / BYTES_PER_SECTOR_FAT);
		if (nextFatSize === fatSizeSectors) {
			break;
		}
		fatSizeSectors = nextFatSize;
	}
	return { clusterCount, fatSizeSectors };
}

function buildBootSector(layout: Fat32Layout, volumeId: number): Buffer {
	const boot = Buffer.alloc(BYTES_PER_SECTOR_FAT);
	boot[0] = 0xeb;
	boot[1] = 0x58;
	boot[2] = 0x90;
	boot.write('MSWIN4.1', 3, 'ascii');
	boot.writeUInt16LE(BYTES_PER_SECTOR_FAT, 11);
	boot[13] = layout.sectorsPerCluster;
	boot.writeUInt16LE(layout.reservedSectors, 14);
	boot[16] = layout.fatCount;
	boot.writeUInt16LE(0, 17);
	boot.writeUInt16LE(0, 19);
	boot[21] = 0xf8;
	boot.writeUInt16LE(0, 22);
	boot.writeUInt16LE(63, 24);
	boot.writeUInt16LE(255, 26);
	boot.writeUInt32LE(layout.partitionStartLba, 28);
	boot.writeUInt32LE(layout.partitionSectors, 32);
	boot.writeUInt32LE(layout.fatSizeSectors, 36);
	boot.writeUInt16LE(0, 40);
	boot.writeUInt16LE(0, 42);
	boot.writeUInt32LE(layout.rootCluster, 44);
	boot.writeUInt16LE(1, 48);
	boot.writeUInt16LE(6, 50);
	boot[64] = 0x80;
	boot[66] = 0x29;
	boot.writeUInt32LE(volumeId >>> 0, 67);
	boot.write(layout.volumeLabel.padEnd(11, ' ').slice(0, 11), 71, 'ascii');
	boot.write('FAT32   ', 82, 'ascii');
	boot[510] = 0x55;
	boot[511] = 0xaa;
	return boot;
}

function buildFsInfo(layout: Fat32Layout): Buffer {
	const info = Buffer.alloc(BYTES_PER_SECTOR_FAT);
	info.writeUInt32LE(0x41615252, 0);
	info.writeUInt32LE(0x61417272, 484);
	info.writeUInt32LE(Math.max(0, layout.clusterCount - 1), 488);
	info.writeUInt32LE(layout.clusterCount > 1 ? 3 : 0xffffffff, 492);
	info.writeUInt32LE(0xaa550000, 508);
	return info;
}
