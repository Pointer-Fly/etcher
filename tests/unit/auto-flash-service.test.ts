import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DrivelistDrive } from '../../lib/shared/drive-constraints';
import type { SourceMetadata } from '../../lib/shared/typings/source-selector';

test('automatic flashing session results, selection and verification preferences', async (context) => {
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
	let now = 0;
	let sequence = 0;
	let result: object = {};
	let write: () => Promise<void> = async () => {
		/* complete immediately */
	};
	const calls: Array<{ verify: boolean }> = [];
	const notifications: string[] = [];
	const originalNow = Date.now;
	const originalInterval = global.setInterval;
	try {
		Date.now = () => now;
		global.setInterval = (() => 0) as unknown as typeof setInterval;
		stub('i18next', {
			['t']: (key: string, values: object) =>
				`${key} ${JSON.stringify(values || {})}`,
		});
		stub('../../lib/gui/app/i18n', {});
		stub('../../lib/gui/app/models/available-drives', {
			setDrives: () => {
				/* no Redux required */
			},
		});
		stub('../../lib/gui/app/models/flash-state', {
			isFlashing: () => false,
			resetState: () => {
				/* no Redux required */
			},
			getFlashResults: () => result,
		});
		stub('../../lib/gui/app/models/selection-state', {
			deselectAllDrives: () => {
				/* no Redux required */
			},
			selectDrive: () => {
				/* selection observed through state */
			},
		});
		stub('../../lib/gui/app/modules/image-writer', {
			flash: async (
				_image: unknown,
				_drives: unknown,
				_writer: unknown,
				options: { verify: boolean },
			) => {
				calls.push(options);
				await write();
			},
		});
		stub('../../lib/gui/app/os/notification', {
			send: async (_title: string, body: string) => {
				notifications.push(body);
			},
		});
		const service =
			require('../../lib/gui/app/modules/auto-flash') as typeof import('../../lib/gui/app/modules/auto-flash');
		const image = {
			path: 'C:\\images\\test.img',
			size: 1e9,
			SourceType: 'File',
		} as SourceMetadata;
		const success = {
			results: { devices: { successful: 1, failed: 0 }, errors: [] },
		};
		service.setScannerReady(true);
		service.enable(image);
		const begin = () => {
			if (!service.controller.enabled) {
				service.enable(image);
			}
			now += 2000;
			sequence++;
			const drive = {
				device: `usb${sequence}`,
				description: `Test USB ${sequence}`,
				size: 8e9,
				isUSB: true,
				isSystem: false,
				isReadOnly: false,
				mountpoints: [],
			} as unknown as DrivelistDrive;
			service.updateDrives([drive]);
			now += 1500;
			return service.controller.tick();
		};

		await context.test(
			'publishes selected drive, persistent success, count and notification',
			async () => {
				result = success;
				const active = begin();
				assert.match(service.getState().selectedDrive, /Test USB 1 \(usb1\)/);
				await active;
				assert.equal(service.getState().successCount, 1);
				assert.equal(service.getState().lastResult?.kind, 'success');
				assert.match(
					service.getState().lastResult?.message || '',
					/autoFlash.success /,
				);
				assert.equal(notifications.length, 1);
				assert.equal(calls[0].verify, true);
				await service.controller.tick();
				assert.equal(service.getState().successCount, 1);
			},
		);

		await context.test(
			'skips verification from the start and still counts completed writes',
			async () => {
				service.setSkipVerification(true);
				await begin();
				assert.equal(calls[1].verify, false);
				assert.equal(service.getState().successCount, 2);
				assert.match(
					service.getState().lastResult?.message || '',
					/autoFlash.successUnverified/,
				);
				assert.equal(service.controller.enabled, true);
			},
		);

		await context.test(
			'failures, errors, cancellation and intermediate skips never count',
			async () => {
				for (result of [
					{ results: { devices: { successful: 0, failed: 1 }, errors: [] } },
					{
						results: {
							devices: { successful: 1, failed: 0 },
							errors: ['error'],
						},
					},
					{ cancelled: true },
					{ skip: true },
				]) {
					await begin();
					assert.equal(service.getState().successCount, 2);
					assert.notEqual(service.getState().lastResult?.kind, 'success');
				}
				write = async () => {
					throw new Error('Disconnected');
				};
				await begin();
				assert.equal(service.getState().successCount, 2);
				assert.equal(service.getState().lastResult?.kind, 'error');
			},
		);

		await context.test(
			'locks preferences and counter reset during a write',
			async () => {
				service.setSkipVerification(false);
				result = success;
				let finish: () => void = () => {
					throw new Error('Write not started');
				};
				write = () =>
					new Promise<void>((resolve) => {
						finish = resolve;
					});
				const active = begin();
				service.setSkipVerification(true);
				service.resetSuccessCount();
				assert.equal(service.getState().skipVerification, false);
				assert.equal(service.getState().successCount, 2);
				finish();
				await active;
				assert.equal(service.getState().successCount, 3);
			},
		);

		await context.test(
			'retains session count and result across toggles; resets explicitly',
			() => {
				service.disable();
				service.enable(image);
				assert.equal(service.getState().successCount, 3);
				assert.equal(service.getState().lastResult?.kind, 'success');
				service.resetSuccessCount();
				assert.equal(service.getState().successCount, 0);
			},
		);
		await context.test(
			'tracks the complete insertion/write/removal cycle without stale success',
			async () => {
				result = success;
				let finish: () => void = () => {
					throw new Error('Write not started');
				};
				write = () =>
					new Promise<void>((resolve) => {
						finish = resolve;
					});
				const active = begin();
				assert.equal(service.getState().cyclePhase, 'writing');
				assert.equal(service.getState().lastResult, undefined);
				assert.ok(service.getState().cycleDrive?.description);
				// Unmounts during a write do not prematurely show the waiting state.
				service.updateDrives([]);
				now += 3000;
				service.updateDrives([]);
				assert.equal(service.getState().cyclePhase, 'writing');
				finish();
				await active;
				assert.equal(service.getState().cyclePhase, 'completed');
				assert.equal(service.getState().successCount, 1);
				service.updateDrives([]);
				now += 1000;
				service.updateDrives([]);
				assert.equal(service.getState().cyclePhase, 'completed');
				now += 1100;
				service.updateDrives([]);
				assert.equal(service.getState().cyclePhase, 'waiting');
				assert.equal(service.getState().cycleDrive, undefined);
				assert.equal(service.getState().selectedDrive, '');
				assert.equal(service.getState().lastResult, undefined);
				assert.equal(service.getState().successCount, 1);
			},
		);
	} finally {
		Date.now = originalNow;
		global.setInterval = originalInterval;
		for (const [filename, original] of originals) {
			if (original) {
				require.cache[filename] = original;
			} else {
				delete require.cache[filename];
			}
		}
	}
});
