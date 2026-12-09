import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SourceMetadata } from '../../lib/shared/typings/source-selector';

test('writer forwards per-flash verification preferences to the native helper', async () => {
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
	const parameters: Array<{
		verify: boolean;
		destinations: Array<{ device: string }>;
	}> = [];
	let handleWrite:
		| ((handlers: Record<string, (data: any) => void>) => void)
		| undefined;
	let finalResults: any;
	const failures: unknown[] = [];
	const ports: string[] = [];
	try {
		stub('../../lib/gui/app/models/flash-state', {
			isFlashing: () => false,
			setFlashingFlag: () => {
				/* test stub */
			},
			setDevicePaths: () => {
				/* test stub */
			},
			unsetFlashingFlag: (result: unknown) => {
				finalResults = result;
			},
			addFailedDeviceError: (error: unknown) => {
				failures.push(error);
			},
			setProgressState: () => {
				/* test stub */
			},
		});
		stub('../../lib/gui/app/models/settings', {
			getAll: async () => ({ autoBlockmapping: true, decompressFirst: false }),
		});
		stub('../../lib/gui/app/os/window-progress', {
			clear: () => {
				/* test stub */
			},
		});
		stub('../../lib/gui/app/modules/api', {
			spawnChildAndConnect: async (options: { serverPort?: string }) => {
				if (options.serverPort) {
					ports.push(options.serverPort);
				}
				const handlers: Record<string, (data: object) => void> = {};
				return {
					registerHandler: (event: string, handler: (data: object) => void) => {
						handlers[event] = handler;
					},
					emit: (
						event: string,
						data: { verify: boolean; destinations: Array<{ device: string }> },
					) => {
						if (event === 'cancel') {
							handlers.abort({});
							return;
						}
						if (event === 'write') {
							parameters.push(data);
							if (handleWrite) {
								handleWrite(handlers);
								return;
							}
							queueMicrotask(() =>
								handlers.done({
									results: {
										errors: [],
										devices: { successful: 1, failed: 0 },
									},
								}),
							);
						}
					},
				};
			},
		});
		const writer =
			require('../../lib/gui/app/modules/image-writer') as typeof import('../../lib/gui/app/modules/image-writer');
		const image = { path: 'test.img' } as SourceMetadata;
		await writer.flash(image, []);
		await writer.flash(image, [], undefined, { verify: false });
		await writer.flash(image, [], undefined, { verify: true });
		assert.deepEqual(
			parameters.map((entry) => entry.verify),
			[true, false, true],
		);
		let batchHandlers!: Record<string, (data: any) => void>;
		handleWrite = (registered) => {
			batchHandlers = registered;
		};
		const drives = [{ device: 'usb1' }, { device: 'usb2' }] as any;
		let finished = false;
		const reportedFailures: string[] = [];
		const batch = writer
			.flash(image, drives, undefined, {
				onDeviceFail: (drive) => {
					reportedFailures.push(drive.device);
				},
			})
			.then(() => {
				finished = true;
			});
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.deepEqual(parameters[3].destinations, drives);
		// Devices without devicePath must still report failures.
		batchHandlers.fail({
			device: drives[0],
			error: { message: 'Disconnected' },
		});
		await new Promise<void>((resolve) => setImmediate(resolve));
		assert.equal(failures.length, 1);
		assert.deepEqual(reportedFailures, ['usb1']);
		assert.equal(
			finished,
			false,
			'one destination failure must not finish the batch',
		);
		batchHandlers.state({ percentage: 75 });
		batchHandlers.done({
			results: {
				devices: { successful: 1, failed: 1 },
				errors: [{ message: 'Disconnected', device: 'usb1' }],
			},
		});
		await batch;
		assert.equal(finished, true);
		assert.equal(finalResults.results.devices.successful, 1);
		assert.equal(finalResults.results.errors[0].device, 'usb1');
		const sessions: Array<Record<string, (data: any) => void>> = [];
		handleWrite = (registered) => {
			sessions.push(registered);
		};
		const updates: number[][] = [[], []];
		const abortFirst = new AbortController();
		const abortSecond = new AbortController();
		const independent = [
			writer.flashDevice(
				image,
				drives[0],
				(state) => updates[0].push(state.percentage!),
				{ verify: true, signal: abortFirst.signal },
			),
			writer.flashDevice(
				image,
				drives[1],
				(state) => updates[1].push(state.percentage!),
				{ verify: false, signal: abortSecond.signal },
			),
		];
		while (!sessions.length) {
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
		if (process.platform === 'win32') {
			assert.equal(sessions.length, 1);
		}
		sessions[0].state({ type: 'flashing', percentage: 1 });
		while (sessions.length < 2) {
			await new Promise<void>((resolve) => setImmediate(resolve));
		}
		assert.equal(ports.length, 2);
		assert.notEqual(ports[0], ports[1]);
		sessions[0].state({ percentage: 72 });
		sessions[1].state({ percentage: 11 });
		assert.deepEqual(updates, [[1, 72], [11]]);
		abortFirst.abort();
		assert.equal((await independent[0]).cancelled, true);
		assert.equal(abortSecond.signal.aborted, false);
		sessions[1].done({
			results: { devices: { successful: 1, failed: 0 }, errors: [] },
		});
		await Promise.all(independent);
		const stopped = new AbortController();
		stopped.abort();
		assert.equal(
			(
				await writer.flashDevice(
					image,
					drives[0],
					() => {
						/* no progress */
					},
					{ signal: stopped.signal },
				)
			).cancelled,
			true,
		);
		assert.equal(ports.length, 2, 'pre-cancelled jobs must not spawn helpers');
	} finally {
		for (const [filename, original] of originals) {
			if (original) {
				require.cache[filename] = original;
			} else {
				delete require.cache[filename];
			}
		}
	}
});
