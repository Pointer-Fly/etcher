import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	AutoFlashController,
	isAutoFlashTarget,
} from '../../lib/shared/auto-flash';
import type { DrivelistDrive } from '../../lib/shared/drive-constraints';
import type { SourceMetadata } from '../../lib/shared/typings/source-selector';

const image = {
	path: 'C:\\images\\test.img',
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

function setup() {
	let time = 0;
	const writes: string[] = [];
	const pending = new Map<
		string,
		{ resolve: () => void; reject: (error: Error) => void }
	>();
	const errors: unknown[] = [];
	const controller = new AutoFlashController(
		async (_, drive) => {
			writes.push(drive.device);
			await new Promise<void>((resolve, reject) =>
				pending.set(drive.device, { resolve, reject }),
			);
		},
		(error) => errors.push(error),
		() => time,
	);
	return {
		controller,
		writes,
		pending,
		errors,
		advance: (ms: number) => {
			time += ms;
		},
	};
}

test('ignores initial drives and unstable, removed or externally blocked insertions', async () => {
	const { controller, writes, advance } = setup();
	controller.updateDrives([usb('existing')]);
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb('existing'), usb()]);
	await controller.tick();
	assert.deepEqual(writes, []);
	advance(1500);
	await controller.tick(true);
	controller.updateDrives([usb('existing')]);
	await controller.tick();
	assert.deepEqual(writes, []);
});
test('starts later insertions before earlier writes finish and does not duplicate active devices', async () => {
	const { controller, writes, pending, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	const first = controller.tick();
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	const second = controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
	assert.equal(controller.busy, true);
	await controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
	pending.get('usb1')!.resolve();
	await first;
	assert.equal(controller.busy, true);
	pending.get('usb2')!.resolve();
	await second;
	assert.equal(controller.busy, false);
});
test('starts all stable devices concurrently, isolates errors, and stops pending arrivals on disable', async () => {
	const { controller, writes, pending, errors, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	const active = controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2']);
	controller.disable();
	controller.updateDrives([usb(), usb('usb2'), usb('pending')]);
	advance(1500);
	await controller.tick();
	assert.equal(writes.length, 2);
	pending.get('usb1')!.reject(new Error('unplugged'));
	pending.get('usb2')!.resolve();
	await active;
	assert.equal(errors.length, 1);
	assert.equal(controller.busy, false);
});
test('a finished device can rearm while another device is still active, but active unmounts never rearm', async () => {
	const { controller, writes, pending, advance } = setup();
	controller.enable(image);
	advance(2000);
	controller.updateDrives([usb()]);
	advance(1500);
	const first = controller.tick();
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	const second = controller.tick();
	pending.get('usb1')!.resolve();
	await first;
	controller.updateDrives([]);
	advance(2000);
	controller.updateDrives([]);
	controller.updateDrives([usb(), usb('usb2')]);
	advance(1500);
	const third = controller.tick();
	assert.deepEqual(writes, ['usb1', 'usb2', 'usb1']);
	pending.get('usb1')!.resolve();
	pending.get('usb2')!.resolve();
	await Promise.all([second, third]);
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
			usb('source', { mountpoints: [{ path: 'C:\\images' }] }),
			image,
		),
		false,
	);
});
