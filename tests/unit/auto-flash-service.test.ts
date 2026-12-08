import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SourceMetadata } from '../../lib/shared/typings/source-selector';
import type { DrivelistDrive } from '../../lib/shared/drive-constraints';

test('independent automatic writers retain distinct progress, results and cancellation', async () => {
	const originals = new Map<string, NodeModule | undefined>();
	const stub = (name: string, exports: object) => {
		const filename = require.resolve(name);
		originals.set(filename, require.cache[filename]);
		require.cache[filename] = {
			id: filename,
			filename,
			loaded: true,
			exports,
		} as NodeModule;
	};
	const originalNow = Date.now;
	const originalInterval = global.setInterval;
	let now = 0;
	let flashing = false;
	let resets = 0;
	const jobs = new Map<
		string,
		{
			progress: (value: any) => void;
			resolve: (result: any) => void;
			signal: AbortSignal;
			verify: boolean;
		}
	>();
	try {
		Date.now = () => now;
		global.setInterval = (() => 0) as unknown as typeof setInterval;
		stub('../../lib/gui/app/i18n', {});
		stub('i18next', { ['t']: (key: string) => key });
		stub('../../lib/gui/app/models/flash-state', {
			isFlashing: () => flashing,
			resetState: () => {
				resets++;
			},
			setFlashingFlag: () => {
				flashing = true;
			},
			unsetFlashingFlag: () => {
				flashing = false;
			},
			setProgressState: () => {
				/* no Redux */
			},
		});
		stub('../../lib/gui/app/os/notification', {
			send: async () => {
				/* no desktop notification */
			},
		});
		stub('../../lib/gui/app/modules/image-writer', {
			flashDevice: async (
				_image: unknown,
				drive: DrivelistDrive,
				progress: (value: any) => void,
				options: { signal: AbortSignal; verify: boolean },
			) =>
				new Promise((resolve) => {
					jobs.set(drive.device, {
						progress,
						resolve,
						signal: options.signal,
						verify: options.verify,
					});
					options.signal.addEventListener('abort', () =>
						resolve({ cancelled: true }),
					);
				}),
		});
		const service =
			require('../../lib/gui/app/modules/auto-flash') as typeof import('../../lib/gui/app/modules/auto-flash');
		const image = {
			path: 'test.img',
			size: 1e9,
			SourceType: 'File',
		} as SourceMetadata;
		const usb = (device: string) =>
			({
				device,
				description: device,
				size: 8e9,
				isUSB: true,
				isSystem: false,
				isReadOnly: false,
				mountpoints: [],
			}) as unknown as DrivelistDrive;
		const success = {
			results: { devices: { successful: 1, failed: 0 }, errors: [] },
		};
		service.setScannerReady(true);
		service.enable(image);
		now = 2000;
		service.updateDrives([usb('one')]);
		now += 1500;
		const first = service.controller.tick();
		service.updateDrives([usb('one'), usb('two')]);
		now += 1500;
		const second = service.controller.tick();
		assert.equal(
			jobs.size,
			2,
			'second target must start without completing first',
		);
		assert.equal(resets, 1);
		assert.equal(flashing, true);
		jobs.get('one')!.progress({ type: 'flashing', percentage: 72 });
		jobs.get('two')!.progress({ type: 'flashing', percentage: 11 });
		assert.deepEqual(
			service
				.getState()
				.deviceProgress.map((entry) => entry.progress?.percentage),
			[72, 11],
		);
		service.setSkipVerification(true);
		assert.equal(service.getState().skipVerification, false);
		jobs.get('one')!.resolve(success);
		await first;
		assert.equal(flashing, true);
		assert.equal(service.getState().successCount, 1);
		jobs.get('two')!.resolve({
			results: {
				devices: { successful: 0, failed: 1 },
				errors: [{ device: 'two' }],
			},
		});
		await second;
		assert.equal(flashing, false);
		assert.equal(service.getState().successCount, 1);
		assert.deepEqual(
			service.getState().deviceResults.map((entry) => entry.phase),
			['completed', 'failed'],
		);
		service.setSkipVerification(true);
		service.updateDrives([usb('one'), usb('two'), usb('three'), usb('four')]);
		now += 1500;
		const next = service.controller.tick();
		assert.equal(jobs.size, 4);
		assert.equal(jobs.get('three')!.verify, false);
		assert.notEqual(jobs.get('three')!.signal, jobs.get('four')!.signal);
		service.cancelAll();
		assert.equal(jobs.get('three')!.signal.aborted, true);
		assert.equal(jobs.get('four')!.signal.aborted, true);
		await next;
		assert.equal(service.getState().enabled, false);
		assert.equal(service.getState().successCount, 1);
		assert.equal(flashing, false);
		assert.deepEqual(
			service.getState().deviceResults.map((entry) => entry.phase),
			['completed', 'failed', 'cancelled', 'cancelled'],
		);
		service.resetSuccessCount();
		assert.equal(service.getState().successCount, 0);
	} finally {
		Date.now = originalNow;
		global.setInterval = originalInterval;
		for (const [name, value] of originals) {
			if (value) {
				require.cache[name] = value;
			} else {
				delete require.cache[name];
			}
		}
	}
});
