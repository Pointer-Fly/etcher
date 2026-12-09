import * as i18next from 'i18next';
import type * as sdk from 'etcher-sdk';
import {
	AutoFlashController,
	isAutoFlashTarget,
} from '../../../shared/auto-flash';
import type { DrivelistDrive } from '../../../shared/drive-constraints';
import type { SourceMetadata } from '../../../shared/typings/source-selector';
import * as flashState from '../models/flash-state';
import * as imageWriter from './image-writer';
import * as notification from '../os/notification';

type Phase = 'writing' | 'completed' | 'failed' | 'cancelled';
interface Task {
	drive: DrivelistDrive;
	phase: Phase;
	progress?: sdk.multiWrite.MultiDestinationProgress;
	abort: AbortController;
	missingSince?: number;
}
const tasks = new Map<string, Task>();
let ready = false;
let presentDrives: DrivelistDrive[] = [];
let lastSnapshot = Date.now();
let successCount = 0;
let skipVerification = false;
let message = '';
let lastResult:
	| { kind: 'success' | 'error' | 'cancelled'; message: string }
	| undefined;
const listeners = new Set<() => void>();
function publish() {
	listeners.forEach((listener) => listener());
}
function running() {
	return [...tasks.values()].some((task) => task.phase === 'writing');
}

export const controller = new AutoFlashController(
	async (image, drive) => {
		const verify = !skipVerification;
		const wasRunning = running();
		const task: Task = {
			drive,
			phase: 'writing',
			abort: new AbortController(),
		};
		tasks.set(drive.device, task);
		lastResult = undefined;
		if (!wasRunning) {
			flashState.resetState();
			flashState.setFlashingFlag();
		}
		message = i18next.t('autoFlash.writing', {
			drive: drive.description || drive.device,
		});
		publish();
		try {
			const result = await imageWriter.flashDevice(
				image,
				drive,
				(progress) => {
					task.progress = progress;
					flashState.setProgressState(progress);
					publish();
				},
				{
					verify,
					signal: task.abort.signal,
					canStart: () =>
						ready &&
						presentDrives.some(
							(candidate) =>
								candidate.device === drive.device &&
								candidate.raw === drive.raw &&
								candidate.devicePath === drive.devicePath &&
								candidate.size === drive.size &&
								candidate.description === drive.description &&
								isAutoFlashTarget(candidate, image),
						),
				},
			);
			task.phase = result.cancelled
				? 'cancelled'
				: !result.skip &&
					  result.results?.devices?.successful === 1 &&
					  !result.results.devices.failed &&
					  !result.results.errors.length
					? 'completed'
					: 'failed';
			if (task.phase === 'completed') {
				successCount++;
				message = i18next.t(
					verify ? 'autoFlash.success' : 'autoFlash.successUnverified',
					{ drive: drive.description || drive.device },
				);
				lastResult = { kind: 'success', message };
				void notification
					.send(i18next.t('autoFlash.successTitle'), message, 'media/icon.png')
					.catch(console.warn);
			} else {
				message = i18next.t(`autoFlash.${task.phase}`, {
					drive: drive.description || drive.device,
				});
				lastResult = {
					kind: task.phase === 'cancelled' ? 'cancelled' : 'error',
					message,
				};
			}
		} catch (error) {
			task.phase = task.abort.signal.aborted ? 'cancelled' : 'failed';
			message = i18next.t('autoFlash.error', {
				error: error instanceof Error ? error.message : String(error),
			});
			lastResult = {
				kind: task.phase === 'cancelled' ? 'cancelled' : 'error',
				message,
			};
		} finally {
			if (!running()) {
				flashState.unsetFlashingFlag({ cancelled: task.phase === 'cancelled' });
			}
			publish();
		}
	},
	(error) => {
		console.error(error);
	},
);

export function updateDrives(drives: DrivelistDrive[]) {
	lastSnapshot = Date.now();
	presentDrives = drives;
	controller.updateDrives(drives);
	for (const [device, task] of tasks) {
		if (
			task.phase === 'writing' ||
			drives.some((drive) => drive.device === device)
		) {
			task.missingSince = undefined;
		} else {
			task.missingSince ??= Date.now();
			if (Date.now() - task.missingSince >= 2000) {
				tasks.delete(device);
			}
		}
	}
	if (!tasks.size && controller.enabled) {
		message = i18next.t('autoFlash.readyNext');
		lastResult = undefined;
	}
	publish();
}
export function enable(image: SourceMetadata) {
	if (!ready || controller.busy || flashState.isFlashing()) {
		return;
	}
	tasks.clear();
	controller.enable(image);
	message = i18next.t('autoFlash.waiting');
	publish();
}
export function disable() {
	controller.disable();
	message = i18next.t(
		controller.busy ? 'autoFlash.stopping' : 'autoFlash.stopped',
	);
	publish();
}
export function cancelAll() {
	disable();
	for (const task of tasks.values()) {
		if (task.phase === 'writing') {
			task.abort.abort();
		}
	}
}
export function getState() {
	const entries = [...tasks.values()];
	const active = running();
	const cyclePhase = active
		? 'writing'
		: entries.some((task) => task.phase === 'failed')
			? 'failed'
			: entries.some((task) => task.phase === 'cancelled')
				? 'cancelled'
				: entries.length
					? 'completed'
					: 'waiting';
	return {
		enabled: controller.enabled,
		busy: controller.busy,
		ready,
		message,
		successCount,
		skipVerification,
		lastResult,
		selectedDrive: entries
			.map(
				({ drive }) => `${drive.description || drive.device} (${drive.device})`,
			)
			.join(', '),
		cyclePhase,
		cycleDrive: entries[0]?.drive,
		cycleDrives: entries.map((task) => task.drive),
		failedDevices: entries
			.filter((task) => task.phase === 'failed')
			.map((task) => task.drive.device),
		deviceProgress: entries.map((task) => ({
			device: task.drive.device,
			progress: task.progress,
		})),
		deviceResults: entries
			.filter((task) => task.phase !== 'writing')
			.map((task) => ({ drive: task.drive, phase: task.phase })),
	};
}
export function setSkipVerification(value: boolean) {
	if (!controller.busy && !flashState.isFlashing()) {
		skipVerification = value;
		publish();
	}
}
export function resetSuccessCount() {
	if (!controller.busy && !flashState.isFlashing()) {
		successCount = 0;
		publish();
	}
}
export function setScannerReady(value: boolean) {
	ready = value;
	if (!ready) {
		controller.disable();
		message = i18next.t('autoFlash.scannerStopped');
	}
	publish();
}
export function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
setInterval(() => {
	if (ready && Date.now() - lastSnapshot > 5000) {
		setScannerReady(false);
	}
	void controller
		.tick(flashState.isFlashing() && !controller.busy)
		.finally(publish);
}, 500);
