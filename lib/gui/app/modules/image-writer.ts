/*
 * Copyright 2016 balena.io
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { Drive as DrivelistDrive } from 'drivelist';
import type * as sdk from 'etcher-sdk';
import type { Dictionary } from 'lodash';
import * as errors from '../../../shared/errors';
import type { SourceMetadata } from '../../../shared/typings/source-selector';
import * as flashState from '../models/flash-state';
import * as settings from '../models/settings';
import * as windowProgress from '../os/window-progress';
import { spawnChildAndConnect } from './api';
import { createServer } from 'net';

let cancelEmitter: (type: string) => void | undefined;
export interface FlashOptions {
	verify?: boolean;
	onDeviceFail?: (device: DrivelistDrive) => void;
	serverPort?: string;
	signal?: AbortSignal;
	canStart?: () => boolean;
}
export interface FlashResults {
	skip?: boolean;
	cancelled?: boolean;
	results?: {
		bytesWritten: number;
		devices: {
			failed: number;
			successful: number;
		};
		errors: Error[];
	};
}

async function performWrite(
	image: SourceMetadata,
	drives: DrivelistDrive[],
	onProgress: sdk.multiWrite.OnProgressFunction,
	options: FlashOptions = {},
): Promise<FlashResults> {
	if (options.signal?.aborted) {
		return { cancelled: true };
	}
	const { autoBlockmapping, decompressFirst } = await settings.getAll();
	if (options.signal?.aborted) {
		return { cancelled: true };
	}

	// Spawn the child process with privileges and wait for the connection to be made
	const { emit, registerHandler } = await spawnChildAndConnect({
		withPrivileges: true,
		serverPort: options.serverPort,
	});

	return await new Promise((resolve, reject) => {
		// if the connection failed, reject the promise

		const flashResults: FlashResults = {};
		const abort = () => emit('cancel', 'cancel');

		const onFail = ({ device, error }: { device: any; error: any }) => {
			console.log('fail event');
			console.log(device);
			console.log(error);
			if (device?.device) {
				flashState.addFailedDeviceError({ device, error });
				options.onDeviceFail?.(device);
			}
			// A destination failure is non-fatal. Other devices are still writing;
			// keep the batch locked until the helper sends its final result.
		};

		const onDone = (payload: any) => {
			console.log('CHILD: flash done', payload);
			payload.results.errors = payload.results.errors.map(
				(data: Dictionary<any> & { message: string }) => {
					return errors.fromJSON(data);
				},
			);
			flashResults.results = payload.results;
			finish();
		};

		const onAbort = () => {
			console.log('CHILD: flash aborted');
			flashResults.cancelled = true;
			finish();
		};

		const onSkip = () => {
			console.log('CHILD: validation skipped');
			flashResults.skip = true;
			finish();
		};

		const finish = () => {
			options.signal?.removeEventListener('abort', abort);
			console.log('Flash results', flashResults);

			// The flash wasn't cancelled and we didn't get a 'done' event
			// Catch unexpected situation
			if (
				!flashResults.cancelled &&
				!flashResults.skip &&
				flashResults.results === undefined
			) {
				console.log(flashResults);
				reject(
					errors.createUserError({
						title: 'The writer process ended unexpectedly',
						description:
							'Please try again, and contact the Etcher team if the problem persists',
					}),
				);
			}

			resolve(flashResults);
		};

		registerHandler('state', onProgress);
		registerHandler('fail', onFail);
		registerHandler('done', onDone);
		registerHandler('abort', onAbort);
		registerHandler('skip', onSkip);

		if (!options.serverPort) {
			cancelEmitter = (cancelStatus: string) => emit('cancel', cancelStatus);
		}
		registerHandler('error', (error: any) => {
			options.signal?.removeEventListener('abort', abort);
			reject(errors.fromJSON(error));
		});
		registerHandler('disconnect', () => {
			options.signal?.removeEventListener('abort', abort);
			reject(new Error('Writer connection closed before a final result'));
		});
		options.signal?.addEventListener('abort', abort, { once: true });

		// Now that we know we're connected we can instruct the child process to start the write
		const parameters = {
			image,
			destinations: drives,
			SourceType: image.SourceType,
			autoBlockmapping,
			decompressFirst,
			verify: options.verify !== false,
		};
		console.log('params', parameters);
		if (options.signal?.aborted || options.canStart?.() === false) {
			abort();
		} else {
			emit('write', parameters);
		}
	});

	// The process continue in the event handler
}

// Each automatic target has its own helper, port, cancellation and progress.
const reservedPorts = new Set<number>();
async function reservePort(): Promise<number> {
	const port = await new Promise<number>((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (!address || typeof address === 'string') {
				server.close();
				reject(new Error('No writer port'));
				return;
			}
			server.close((error) => (error ? reject(error) : resolve(address.port)));
		});
	});
	if (reservedPorts.has(port)) {
		return reservePort();
	}
	reservedPorts.add(port);
	return port;
}

// DiskPart serializes disk preparation on Windows. Its SDK mutex is local
// to one process, while automatic targets run in separate processes.
let previousPreparation = Promise.resolve();

export async function flashDevice(
	image: SourceMetadata,
	drive: DrivelistDrive,
	onProgress: sdk.multiWrite.OnProgressFunction,
	options: FlashOptions,
) {
	if (options.signal?.aborted) {
		return { cancelled: true } as FlashResults;
	}
	let prepared = () => {};
	if (process.platform === 'win32') {
		const previous = previousPreparation;
		previousPreparation = new Promise<void>((resolve) => {
			prepared = resolve;
		});
		await previous;
	}
	let port: number | undefined;
	try {
		if (options.signal?.aborted || options.canStart?.() === false) {
			return { cancelled: true };
		}
		port = await reservePort();
		return await performWrite(
			image,
			[drive],
			(progress) => {
				// The SDK has opened the destination by the first write progress
				// event. Let the next helper prepare while this one keeps writing.
				if (progress.type === 'flashing' || progress.type === 'verifying') {
					prepared();
				}
				onProgress(progress);
			},
			{ ...options, serverPort: String(port) },
		);
	} finally {
		prepared();
		if (port !== undefined) {
			reservedPorts.delete(port);
		}
	}
}

/**
 * @summary Flash an image to drives
 */
export async function flash(
	image: SourceMetadata,
	drives: DrivelistDrive[],
	// This function is a parameter so it can be mocked in tests
	write = performWrite,
	options: FlashOptions = {},
): Promise<void> {
	if (flashState.isFlashing()) {
		throw new Error('There is already a flash in progress');
	}

	await flashState.setFlashingFlag();

	flashState.setDevicePaths(
		drives.map((d) => d.devicePath).filter((p) => p != null) as string[],
	);

	// start api and call the flasher
	try {
		const result = await write(
			image,
			drives,
			flashState.setProgressState,
			options,
		);
		console.log('got results', result);
		await flashState.unsetFlashingFlag(result);
		console.log('removed flashing flag');
	} catch (error: any) {
		await flashState.unsetFlashingFlag({
			cancelled: false,
			errorCode: error.code,
		});

		windowProgress.clear();

		throw error;
	}

	windowProgress.clear();
}

/**
 * @summary Cancel write operation
 * //TODO: find a better solution to handle cancellation
 */
export async function cancel(type: string) {
	const status = type.toLowerCase();

	if (cancelEmitter) {
		cancelEmitter(status);
	}
}
