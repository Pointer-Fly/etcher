import { contextBridge, ipcRenderer } from 'electron';
import type { A7aApi } from './api';
import type { A7aState } from './service';

const api: A7aApi = {
	getState: () => ipcRenderer.invoke('a7a:get-state'),
	onState: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, state: A7aState) => listener(state);
		ipcRenderer.on('a7a-state', handler);
		return () => ipcRenderer.removeListener('a7a-state', handler);
	},
	refresh: () => ipcRenderer.invoke('a7a:refresh'),
	rescanEmmc: () => ipcRenderer.invoke('a7a:rescan-emmc'),
	readImage: (offsetSector, lengthMiB, filePath) =>
		ipcRenderer.invoke('a7a:read-image', offsetSector, lengthMiB, filePath),
	writeImage: (offsetSector, filePath) =>
		ipcRenderer.invoke('a7a:write-image', offsetSector, filePath),
	verifyImage: (offsetSector, filePath) =>
		ipcRenderer.invoke('a7a:verify-image', offsetSector, filePath),
	eraseRange: (offsetSector, lengthMiB) =>
		ipcRenderer.invoke('a7a:erase-range', offsetSector, lengthMiB),
	cancel: () => ipcRenderer.invoke('a7a:cancel'),
	clearLogs: () => ipcRenderer.invoke('a7a:clear-logs'),
	disconnect: () => ipcRenderer.invoke('a7a:disconnect'),
	pickOpenImage: () => ipcRenderer.invoke('a7a:pick-open-image'),
	pickSaveImage: (defaultName) => ipcRenderer.invoke('a7a:pick-save-image', defaultName),
	installDriver: () => ipcRenderer.invoke('a7a:install-driver'),
};

contextBridge.exposeInMainWorld('a7a', api);
