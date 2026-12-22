import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { A7aApi } from './api';
import type { A7aState } from './service';

const api: A7aApi = {
	getState: () => ipcRenderer.invoke('a7a:get-state'),
	onState: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, state: A7aState) =>
			listener(state);
		ipcRenderer.on('a7a-state', handler);
		return () => ipcRenderer.removeListener('a7a-state', handler);
	},
	refresh: () => ipcRenderer.invoke('a7a:refresh'),
	rescanEmmc: () => ipcRenderer.invoke('a7a:rescan-emmc'),
	diagnoseEmmc: () => ipcRenderer.invoke('a7a:diagnose-emmc'),
	readImage: (offsetSector, lengthMiB, filePath) =>
		ipcRenderer.invoke('a7a:read-image', offsetSector, lengthMiB, filePath),
	writeImage: (offsetSector, filePath) =>
		ipcRenderer.invoke('a7a:write-image', offsetSector, filePath),
	verifyImage: (offsetSector, filePath) =>
		ipcRenderer.invoke('a7a:verify-image', offsetSector, filePath),
	eraseRange: (offsetSector, lengthMiB) =>
		ipcRenderer.invoke('a7a:erase-range', offsetSector, lengthMiB),
	formatEmmc: (mode) => ipcRenderer.invoke('a7a:format-emmc', mode),
	runSpeedTest: (offsetSector, sizeMiB, cleanup) =>
		ipcRenderer.invoke('a7a:run-speed-test', offsetSector, sizeMiB, cleanup),
	burnImage: (filePath, verify) =>
		ipcRenderer.invoke('a7a:burn-image', filePath, verify),
	cancel: () => ipcRenderer.invoke('a7a:cancel'),
	clearLogs: () => ipcRenderer.invoke('a7a:clear-logs'),
	disconnect: () => ipcRenderer.invoke('a7a:disconnect'),
	pickOpenImage: () => ipcRenderer.invoke('a7a:pick-open-image'),
	inspectImage: (filePath) => ipcRenderer.invoke('a7a:inspect-image', filePath),
	getPathForFile: (file) => webUtils.getPathForFile(file),
	pickSaveImage: (defaultName) =>
		ipcRenderer.invoke('a7a:pick-save-image', defaultName),
	installDriver: () => ipcRenderer.invoke('a7a:install-driver'),
	listFiles: (volumeId, path) =>
		ipcRenderer.invoke('a7a:list-files', volumeId, path),
	exportFile: (volumeId, path) =>
		ipcRenderer.invoke('a7a:export-file', volumeId, path),
	previewFile: (volumeId, path) =>
		ipcRenderer.invoke('a7a:preview-file', volumeId, path),
};

contextBridge.exposeInMainWorld('a7a', api);
