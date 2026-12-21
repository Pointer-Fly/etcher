import { ChildProcess, execFile } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as path from 'path';
import {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	nativeTheme,
	shell,
} from 'electron';
import { A7aService } from './service';
import { hasSkufsDevicePresent } from './skufs-device';

declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

let mainWindow: BrowserWindow | null = null;
let presenceTimer: NodeJS.Timeout | null = null;
let lastPresent = false;
let allowQuit = false;

if (!process.env.USB_PREBUILD) {
	const usbRuntime = app.isPackaged
		? path.join(process.resourcesPath, 'usb')
		: path.resolve(__dirname, '..', '..', 'native', 'usb');
	process.env.USB_PREBUILD = usbRuntime;
	process.env.A7A_PROGRAMMER_PREBUILD = usbRuntime;
	process.env.ETCHER_PREBUILD = usbRuntime;
}

const service = new A7aService((state) => {
	if (mainWindow && !mainWindow.isDestroyed()) {
		mainWindow.webContents.send('a7a-state', state);
	}
});

function hasSkufsDevice(): boolean {
	return hasSkufsDevicePresent();
}

function overlayColors(): { color: string; symbolColor: string } {
	return nativeTheme.shouldUseDarkColors
		? { color: '#121417', symbolColor: '#f5f5f7' }
		: { color: '#f5f5f7', symbolColor: '#1d1d1f' };
}

function createWindow(): BrowserWindow {
	const overlay = overlayColors();
	const window = new BrowserWindow({
		width: 1220,
		height: 800,
		minWidth: 980,
		minHeight: 680,
		show: false,
		useContentSize: true,
		autoHideMenuBar: true,
		backgroundColor: overlay.color,
		title: 'A7A Programmer',
		titleBarStyle: process.platform === 'win32' ? 'hidden' : 'default',
		titleBarOverlay:
			process.platform === 'win32'
				? { ...overlay, height: 42 }
				: undefined,
		webPreferences: {
			preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: false,
			backgroundThrottling: false,
		},
	});

	window.once('ready-to-show', () => {
		window.show();
	});
	window.on('closed', () => {
		if (mainWindow === window) {
			mainWindow = null;
		}
	});
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (url.startsWith('https://')) {
			void shell.openExternal(url);
		}
		return { action: 'deny' };
	});
	window.webContents.on('will-navigate', (event) => {
		event.preventDefault();
	});
	void window.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
	return window;
}

function requireWindow(): BrowserWindow | null {
	return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function assertNonNegativeInteger(value: unknown, name: string): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(`${name} 必须是非负整数`);
	}
	return value;
}

function assertNonEmptyString(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new Error(`${name} 无效`);
	}
	return value;
}

async function confirmDestructive(
	title: string,
	message: string,
	detail: string,
	confirmLabel: string,
): Promise<boolean> {
	const window = requireWindow();
	if (!window) {
		return false;
	}
	const result = await dialog.showMessageBox(window, {
		type: 'warning',
		title,
		message,
		detail,
		buttons: [confirmLabel, '取消'],
		defaultId: 1,
		cancelId: 1,
		noLink: true,
	});
	return result.response === 0;
}

function installDriver(): Promise<{ ok: boolean; message: string }> {
	const driverDir = app.isPackaged
		? path.join(process.resourcesPath, 'driver')
		: path.join(app.getAppPath(), 'driver');
	const scriptPath = path.join(driverDir, 'install-driver.ps1');
	if (!existsSync(scriptPath)) {
		return Promise.resolve({ ok: false, message: `未找到驱动安装脚本：${scriptPath}` });
	}
	const escapedPath = scriptPath.replace(/'/g, "''");
	const command = [
		`$process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru`,
		`-ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${escapedPath}');`,
		'exit $process.ExitCode',
	].join(' ');
	return new Promise((resolve) => {
		const child: ChildProcess = execFile(
			'powershell.exe',
			['-NoProfile', '-NonInteractive', '-Command', command],
			{ windowsHide: true },
			(error, _stdout, stderr) => {
				if (error) {
					const detail = String(stderr || error.message).trim().split(/\r?\n/).slice(-2).join(' ');
					resolve({
						ok: false,
						message:
							detail ||
							((error as NodeJS.ErrnoException).code === '1'
								? '驱动安装未完成，权限请求可能已取消'
								: '驱动安装失败'),
					});
					return;
				}
				resolve({ ok: true, message: '驱动安装完成，正在重新扫描设备' });
			},
		);
		child.on('error', (error) => {
			resolve({ ok: false, message: `无法启动驱动安装程序：${error.message}` });
		});
	});
}

function registerIpc(): void {
	ipcMain.handle('a7a:get-state', () => service.getState());
	ipcMain.handle('a7a:refresh', () => service.refresh());
	ipcMain.handle('a7a:rescan-emmc', () => service.rescanEmmc());
	ipcMain.handle('a7a:cancel', () => service.cancel());
	ipcMain.handle('a7a:clear-logs', () => service.clearLogs());
	ipcMain.handle('a7a:disconnect', () => service.disconnect());

	ipcMain.handle('a7a:read-image', (_event, offsetSector, lengthMiB, filePath) =>
		service.readImage(
			assertNonNegativeInteger(offsetSector, '起始扇区'),
			assertNonNegativeInteger(lengthMiB, '读取长度'),
			assertNonEmptyString(filePath, '保存路径'),
		),
	);

	ipcMain.handle('a7a:write-image', async (_event, offsetSector, filePath) => {
		const offset = assertNonNegativeInteger(offsetSector, '起始扇区');
		const file = assertNonEmptyString(filePath, '镜像路径');
		const accepted = await confirmDestructive(
			'写入 eMMC',
			`从 LBA ${offset} 开始写入镜像？`,
			`${file}\n\n目标区域原有数据会被覆盖。`,
			'写入',
		);
		return accepted ? service.writeImage(offset, file) : service.getState();
	});

	ipcMain.handle('a7a:verify-image', (_event, offsetSector, filePath) =>
		service.verifyImage(
			assertNonNegativeInteger(offsetSector, '起始扇区'),
			assertNonEmptyString(filePath, '镜像路径'),
		),
	);

	ipcMain.handle('a7a:erase-range', async (_event, offsetSector, lengthMiB) => {
		const offset = assertNonNegativeInteger(offsetSector, '起始扇区');
		const length = assertNonNegativeInteger(lengthMiB, '擦除长度');
		const accepted = await confirmDestructive(
			'擦除 eMMC',
			`从 LBA ${offset} 开始擦除 ${length} MiB？`,
			'目标区域原有数据会被擦除，此操作无法撤销。',
			'擦除',
		);
		return accepted ? service.eraseRange(offset, length) : service.getState();
	});

	ipcMain.handle('a7a:pick-open-image', async () => {
		const window = requireWindow();
		if (!window) {
			return null;
		}
		const result = await dialog.showOpenDialog(window, {
			title: '选择镜像文件',
			properties: ['openFile'],
			filters: [
				{ name: '磁盘镜像', extensions: ['img', 'bin', 'raw', 'dd'] },
				{ name: '所有文件', extensions: ['*'] },
			],
		});
		if (result.canceled || result.filePaths.length === 0) {
			return null;
		}
		const filePath = result.filePaths[0];
		const stat = await fs.stat(filePath);
		return { path: filePath, name: path.basename(filePath), size: stat.size };
	});

	ipcMain.handle('a7a:pick-save-image', async (_event, defaultName) => {
		const window = requireWindow();
		if (!window) {
			return null;
		}
		const result = await dialog.showSaveDialog(window, {
			title: '保存读取结果',
			defaultPath: typeof defaultName === 'string' && defaultName ? defaultName : 'emmc.img',
			filters: [
				{ name: '磁盘镜像', extensions: ['img'] },
				{ name: '所有文件', extensions: ['*'] },
			],
		});
		return result.canceled || !result.filePath ? null : result.filePath;
	});

	ipcMain.handle('a7a:install-driver', async () => {
		if (service.getState().busy) {
			return { ok: false, message: '设备正在执行操作' };
		}
		await service.disconnect();
		return installDriver();
	});
}

function startPresenceMonitor(): void {
	if (presenceTimer) {
		clearInterval(presenceTimer);
	}
	lastPresent = hasSkufsDevice();
	presenceTimer = setInterval(async () => {
		const present = hasSkufsDevice();
		if (present === lastPresent) {
			return;
		}
		lastPresent = present;
		const state = service.getState();
		if (!present) {
			if (!state.busy && state.connected) {
				await service.disconnect();
			}
			return;
		}
		if (!state.busy && !state.connected) {
			await service.refresh();
		}
	}, 1200);
}

function updateWindowTheme(): void {
	const window = requireWindow();
	if (!window) {
		return;
	}
	const colors = overlayColors();
	window.setBackgroundColor(colors.color);
	if (process.platform === 'win32') {
		window.setTitleBarOverlay({ ...colors, height: 42 });
	}
}

nativeTheme.on('updated', updateWindowTheme);

app.setAppUserModelId('com.a7alab.programmer');

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	app.on('second-instance', () => {
		const window = requireWindow();
		if (window) {
			if (window.isMinimized()) {
				window.restore();
			}
			window.focus();
		}
	});

	void app.whenReady().then(() => {
		registerIpc();
		mainWindow = createWindow();
		startPresenceMonitor();
	});

	app.on('activate', () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			mainWindow = createWindow();
		}
	});
}

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') {
		app.quit();
	}
});

app.on('before-quit', (event) => {
	if (allowQuit) {
		return;
	}
	if (presenceTimer) {
		clearInterval(presenceTimer);
		presenceTimer = null;
	}
	const state = service.getState();
	if (state.connected || state.busy) {
		event.preventDefault();
		allowQuit = true;
		service.cancel();
		void service.disconnect().finally(() => app.quit());
	}
});
