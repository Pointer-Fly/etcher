import * as i18next from 'i18next';
import { AutoFlashController } from '../../../shared/auto-flash';
import type { DrivelistDrive } from '../../../shared/drive-constraints';
import type { SourceMetadata } from '../../../shared/typings/source-selector';
import * as availableDrives from '../models/available-drives';
import * as flashState from '../models/flash-state';
import * as selection from '../models/selection-state';
import * as imageWriter from './image-writer';
import * as notification from '../os/notification';

let latestDrives: DrivelistDrive[] = [];
let message = '';
let ready = false;
let lastSnapshot = Date.now();
let successCount = 0;
let skipVerification = false;
let selectedDrive = '';
let cyclePhase: 'waiting' | 'writing' | 'completed' | 'failed' | 'cancelled' =
	'waiting';
let cycleDrive: DrivelistDrive | undefined;
let missingSince: number | undefined;
let lastResult:
	| { kind: 'success' | 'error' | 'cancelled'; message: string }
	| undefined;
const listeners = new Set<() => void>();
function publish() {
	listeners.forEach((listener) => listener());
}

export const controller = new AutoFlashController(
	async (image, drive) => {
		const verify = !skipVerification;
		cyclePhase = 'writing';
		cycleDrive = drive;
		missingSince = undefined;
		lastResult = undefined;
		flashState.resetState();
		availableDrives.setDrives(latestDrives);
		selection.deselectAllDrives();
		selection.selectDrive(drive.device);
		selectedDrive = `${drive.description || drive.displayName || drive.device} (${drive.device})`;
		message = i18next.t('autoFlash.writing', { drive: drive.description });
		publish();
		await imageWriter.flash(image, [drive], undefined, { verify });
		const result = flashState.getFlashResults();
		const outcome = result.cancelled
			? 'cancelled'
			: result.results?.devices?.successful > 0 &&
				  !result.results?.devices?.failed &&
				  !result.results?.errors?.length &&
				  !result.skip
				? 'completed'
				: 'failed';
		message = i18next.t(`autoFlash.${outcome}`, { drive: drive.description });
		cyclePhase = outcome;
		if (outcome === 'completed') {
			successCount++;
			lastResult = {
				kind: 'success',
				message: i18next.t(
					verify ? 'autoFlash.success' : 'autoFlash.successUnverified',
					{
						drive: selectedDrive,
					},
				),
			};
			// Desktop notifications supplement the persistent in-app result.
			void notification
				.send(
					i18next.t('autoFlash.successTitle'),
					lastResult.message,
					'media/icon.png',
				)
				.catch(console.warn);
		} else {
			lastResult = {
				kind: outcome === 'cancelled' ? 'cancelled' : 'error',
				message,
			};
		}
		if (!controller.enabled && !result.cancelled) {
			message = `${message} ${i18next.t('autoFlash.stopped')}`;
		}
		if (result.cancelled) {
			controller.disable();
		}
		selection.deselectAllDrives();
		publish();
	},
	(error) => {
		cyclePhase = 'failed';
		message = i18next.t('autoFlash.error', {
			error: error instanceof Error ? error.message : String(error),
		});
		lastResult = { kind: 'error', message };
		selection.deselectAllDrives();
		publish();
	},
);

export function updateDrives(drives: DrivelistDrive[]) {
	lastSnapshot = Date.now();
	latestDrives = drives;
	controller.updateDrives(drives);
	if (cycleDrive && cyclePhase !== 'writing' && !controller.busy) {
		if (drives.some((drive) => drive.device === cycleDrive?.device)) {
			missingSince = undefined;
		} else {
			missingSince ??= Date.now();
			if (Date.now() - missingSince >= 2000) {
				cyclePhase = 'waiting';
				cycleDrive = undefined;
				selectedDrive = '';
				lastResult = undefined;
				missingSince = undefined;
				if (controller.enabled) {
					message = i18next.t('autoFlash.readyNext');
				}
				publish();
			}
		}
	}
}

export function enable(image: SourceMetadata) {
	if (!ready || flashState.isFlashing()) {
		return;
	}
	controller.enable(image);
	selectedDrive = '';
	cyclePhase = 'waiting';
	cycleDrive = undefined;
	missingSince = undefined;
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

export function getState() {
	return {
		enabled: controller.enabled,
		busy: controller.busy,
		message,
		ready,
		successCount,
		skipVerification,
		selectedDrive,
		lastResult,
		cyclePhase,
		cycleDrive,
	};
}

export function setSkipVerification(value: boolean) {
	if (controller.busy || flashState.isFlashing()) {
		return;
	}
	skipVerification = value;
	publish();
}

export function resetSuccessCount() {
	if (controller.busy || flashState.isFlashing()) {
		return;
	}
	successCount = 0;
	publish();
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
	void controller.tick(flashState.isFlashing()).finally(publish);
}, 500);
