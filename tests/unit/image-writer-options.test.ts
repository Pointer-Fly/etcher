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
	const parameters: Array<{ verify: boolean }> = [];
	try {
		stub('../../lib/gui/app/models/flash-state', {
			isFlashing: () => false,
			setFlashingFlag: () => {
				/* test stub */
			},
			setDevicePaths: () => {
				/* test stub */
			},
			unsetFlashingFlag: () => {
				/* test stub */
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
			spawnChildAndConnect: async () => {
				const handlers: Record<string, (data: object) => void> = {};
				return {
					registerHandler: (event: string, handler: (data: object) => void) => {
						handlers[event] = handler;
					},
					emit: (event: string, data: { verify: boolean }) => {
						if (event === 'write') {
							parameters.push(data);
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
