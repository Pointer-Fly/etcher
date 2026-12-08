import * as i18next from 'i18next';
import { AutoFlashController } from '../../../shared/auto-flash';
import type { DrivelistDrive } from '../../../shared/drive-constraints';
import type { SourceMetadata } from '../../../shared/typings/source-selector';
import * as availableDrives from '../models/available-drives';
import * as flashState from '../models/flash-state';
import * as selection from '../models/selection-state';
import * as imageWriter from './image-writer';

let latestDrives: DrivelistDrive[] = [];
let message = '';
let ready = false;
let lastSnapshot = Date.now();
const listeners = new Set<() => void>();
function publish() {
	listeners.forEach((listener) => listener());
}

export const controller = new AutoFlashController(
	async (image, drive) => {
		flashState.resetState();
		availableDrives.setDrives(latestDrives);
		selection.deselectAllDrives();
		selection.selectDrive(drive.device);
		message = i18next.t('autoFlash.writing', { drive: drive.description });
		publish();
		await imageWriter.flash(image, [drive]);
		const result = flashState.getFlashResults();
		const outcome = result.cancelled
			? 'cancelled'
			: result.results?.devices?.successful > 0 &&
				  !result.results?.devices?.failed &&
				  !result.skip
				? 'completed'
				: 'failed';
		message = i18next.t(`autoFlash.${outcome}`, { drive: drive.description });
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
		message = i18next.t('autoFlash.error', {
			error: error instanceof Error ? error.message : String(error),
		});
		publish();
	},
);

export function updateDrives(drives: DrivelistDrive[]) {
	lastSnapshot = Date.now();
	latestDrives = drives;
	controller.updateDrives(drives);
}

export function enable(image: SourceMetadata) {
	if (!ready || flashState.isFlashing()) {
		return;
	}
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

export function getState() {
	return { enabled: controller.enabled, busy: controller.busy, message, ready };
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
