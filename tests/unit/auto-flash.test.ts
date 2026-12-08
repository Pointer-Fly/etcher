import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	AutoFlashController,
	isAutoFlashTarget,
} from '../../lib/shared/auto-flash';
import type { DrivelistDrive } from '../../lib/shared/drive-constraints';
import type { SourceMetadata } from '../../lib/shared/typings/source-selector';

const image = {
	path: 'controller:\\images\\test.img',
	size: 1e9,
	SourceType: 'File',
} as SourceMetadata;
const usb = (device = 'usb1', overrides = {}) =>
	({
		device,
		description: device,
		size: 8e9,
		isUSB: true,
		isSystem: false,
		isReadOnly: false,
		mountpoints: [],
		...overrides,
	}) as unknown as DrivelistDrive;

function setup(
	write?: (source: SourceMetadata, drive: DrivelistDrive) => Promise<void>,
) {
	let time = 0;
	const writes: string[] = [];
	const errors: unknown[] = [];
	const controller = new AutoFlashController(
		async (source, drive) => {
			writes.push(drive.device);
			await write?.(source, drive);
		},
		(error) => errors.push(error),
		() => time,
	);
	return {
		controller,
		writes,
		errors,
		advance: (ms: number) => {
			time += ms;
		},
	};
}

test('requires explicit enable and ignores devices present before or during arming', async () => {
	const { controller, writes, advance } = setup();
	controller.updateDrives([usb()]);
	advance(3000);
	await controller.tick();
	assert.deepEqual(writes, []);
	controller.enable(image);
	controller.updateDrives([usb(), usb('startup-device')]);
	advance(3000);
	await controller.tick();
	assert.deepEqual(writes, []);
});

test('new stable insertion writes exactly once despite repeated scanner snapshots', async () => {
	const { controller, writes, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	await controller.tick();
	assert.deepEqual(writes, []);
	advance(1500);
	await controller.tick();
	for (let iteration = 0; iteration < 5; iteration++) {
		controller.updateDrives([usb()]);
		advance(1000);
		await controller.tick();
	}
	assert.deepEqual(writes, ['usb1']);
});

test('stable removal rearms the same device path for the next insertion', async () => {
	const { controller, writes, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	await controller.tick();
	controller.updateDrives([]);
	advance(2000);
	controller.updateDrives([]);
	controller.updateDrives([usb()]);
	advance(1500);
	await controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb1']);
});

test('transient disappearance does not rearm a completed drive', async () => {
	const { controller, writes, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	await controller.tick();
	controller.updateDrives([]);
	advance(1000);
	controller.updateDrives([usb()]);
	advance(3000);
	await controller.tick();
	assert.deepEqual(writes, ['usb1']);
});

test('serializes writes, preserves arrivals while busy, and ignores active unmounts', async () => {
	let finish: () => void = () => {
		throw new Error('No write in progress');
	};
	const { controller, writes, advance } = setup(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	const first = controller.tick();
	controller.updateDrives([usb('usb2')]);
	advance(3000);
	controller.updateDrives([usb('usb2')]);
	await controller.tick();
	assert.deepEqual(writes, ['usb1']);
	finish();
	await first;
	controller.updateDrives([usb(), usb('usb2')]);
	const second = controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
	finish();
	await second;
	await controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
});

test('failures are reported once and the next drive is still processed', async () => {
	const { controller, writes, errors, advance } = setup(async () => {
		throw new Error('write failed');
	});
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	await controller.tick();
	await controller.tick();
	await controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
	assert.equal(errors.length, 2);
	assert.equal(controller.busy, false);
});

test('disabling completes the current write and discards pending writes', async () => {
	let finish: () => void = () => {
		throw new Error('No write in progress');
	};
	const { controller, writes, advance } = setup(
		() =>
			new Promise<void>((resolve) => {
				finish = resolve;
			}),
	);
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	const active = controller.tick();
	controller.disable();
	assert.equal(controller.busy, true);
	finish();
	await active;
	await controller.tick();
	assert.deepEqual(writes, ['usb1']);
});

test('waits while another writer is busy and never writes a removed pending drive', async () => {
	const { controller, writes, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	await controller.tick(true);
	controller.updateDrives([]);
	await controller.tick();
	assert.deepEqual(writes, []);
});

test('rejects non-USB, system, unknown, read-only, disabled, undersized and large drives', () => {
	assert.equal(isAutoFlashTarget(usb(), image), true);
	for (const override of [
		{ isUSB: false },
		{ isUSB: undefined },
		{ isSystem: true },
		{ isSystem: undefined },
		{ isReadOnly: true },
		{ isReadOnly: undefined },
		{ disabled: true },
		{ size: null },
		{ size: 0 },
		{ size: 1e6 },
		{ size: 256e9 },
	]) {
		assert.equal(
			isAutoFlashTarget(usb('unsafe', override), image),
			false,
			JSON.stringify(override),
		);
	}
	assert.equal(
		isAutoFlashTarget(usb(), { ...image, recommendedDriveSize: 16e9 }),
		false,
	);
	assert.equal(isAutoFlashTarget(usb(), { ...image, drive: usb() }), false);
	assert.equal(
		isAutoFlashTarget(
			usb('source', { mountpoints: [{ path: 'controller:\\images' }] }),
			image,
		),
		false,
	);
});
