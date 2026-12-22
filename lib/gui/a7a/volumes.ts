import type { EmmcSnapshot } from './service';

export interface StorageVolume {
	id: string;
	name: string;
	region: string;
	node: string;
	offset: number;
	bytes: number;
	firstLba: string;
	lastLba: string;
	access: string;
	browsable: boolean;
}

export function storageVolumes(emmc: EmmcSnapshot | null): StorageVolume[] {
	if (!emmc) {
		return [];
	}
	const result: StorageVolume[] = [];
	for (const area of emmc.areas) {
		const boot = /boot([01])$/.exec(area.node);
		result.push({
			id: `${area.cid}:${area.node}`,
			name: boot ? `Boot${Number(boot[1]) + 1}` : area.label,
			region: '硬件区域',
			node: area.node,
			offset: 0,
			bytes: area.bytes,
			firstLba: '0',
			lastLba: String(Math.max(0, area.bytes / 512 - 1)),
			access: area.readOnly ? '只读' : '读写',
			browsable: true,
		});
	}
	for (const part of emmc.partitions) {
		result.push({
			id: `${emmc.area.cid}:${emmc.area.node}:p${part.index}`,
			name: part.name,
			region: `${emmc.partitionTable} · USER`,
			node: emmc.area.node,
			offset: Number(part.firstLba) * 512,
			bytes: Number(part.sizeBytes),
			firstLba: part.firstLba,
			lastLba: part.lastLba,
			access: emmc.area.readOnly ? '只读' : '读写',
			browsable: true,
		});
	}
	if (emmc.extCsd?.rpmbBytes) {
		result.push({
			id: `${emmc.area.cid}:rpmb`,
			name: 'RPMB',
			region: '硬件区域',
			node: '',
			offset: 0,
			bytes: emmc.extCsd.rpmbBytes,
			firstLba: '—',
			lastLba: '—',
			access: '认证访问',
			browsable: false,
		});
	}
	return result;
}
