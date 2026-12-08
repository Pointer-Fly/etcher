import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

test('native writer honors verification preference and verifies by default', async () => {
	const verified: boolean[] = [];
	class File {
		constructor() {
			/* no disk access */
		}
	}
	class BlockDevice {
		constructor() {
			/* no disk access */
		}
	}
	const noop = () => {
		/* no side effects */
	};
	const dependencies: Record<string, object> = {
		'etcher-sdk/build/multi-write': {
			decompressThenFlash: async (options: { verify: boolean }) => {
				verified.push(options.verify);
				return { sourceMetadata: {}, failures: new Map(), bytesWritten: 1024 };
			},
		},
		'etcher-sdk/build/tmp': { cleanupTmpFiles: noop },
		'etcher-sdk/build/source-destination': { File, BlockDevice },
		os: { totalmem: () => 8 * 1024 ** 3 },
		'../shared/utils': { isJson: () => false },
		'../shared/errors': { toJSON: noop },
		axios: {},
		lodash: {},
		'./api': { emitLog: noop, emitState: noop, emitFail: noop },
	};
	const filename = path.resolve('lib/util/child-writer.ts');
	const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2020,
		},
	});
	const exported: {
		write?: (options: object) => Promise<{ devices: { successful: number } }>;
	} = {};
	runInNewContext(compiled.outputText, {
		exports: exported,
		require: (name: string) => {
			assert.ok(dependencies[name], `Unexpected native dependency: ${name}`);
			return dependencies[name];
		},
	});
	assert.ok(exported.write);
	for (const options of [{}, { verify: false }, { verify: true }]) {
		const result: { devices: { successful: number } } = await exported.write({
			image: { path: 'test.img' },
			SourceType: 'File',
			destinations: [{ device: 'test-only' }],
			autoBlockmapping: false,
			decompressFirst: false,
			...options,
		});
		assert.equal(result.devices.successful, 1);
	}
	assert.deepEqual(verified, [true, false, true]);
});
