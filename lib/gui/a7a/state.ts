import type { A7aState } from './service';

// Shared by the renderer and service; no cached or sample chip identity at startup.
export function createEmptyState(): A7aState {
	return {
		connected: false,
		busy: false,
		backend: '',
		firmware: null,
		firmwareStatus: null,
		power: null,
		emmc: null,
		error: '',
		progress: null,
		logs: [],
		lastRefresh: '',
		lastFormat: null,
		speedTest: null,
		burnResult: null,
		busDiagnosis: null,
	};
}
