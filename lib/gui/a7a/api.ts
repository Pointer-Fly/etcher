import type { A7aState, FormatMode } from './service';
import type { DirectoryListing, FilePreview } from './filesystem';

export interface PickedImage {
	path: string;
	name: string;
	size: number;
}

export interface A7aApi {
	getState(): Promise<A7aState>;
	onState(listener: (state: A7aState) => void): () => void;
	refresh(): Promise<A7aState>;
	rescanEmmc(): Promise<A7aState>;
	diagnoseEmmc(): Promise<A7aState>;
	readImage(
		offsetSector: number,
		lengthMiB: number,
		filePath: string,
	): Promise<A7aState>;
	writeImage(offsetSector: number, filePath: string): Promise<A7aState>;
	verifyImage(offsetSector: number, filePath: string): Promise<A7aState>;
	eraseRange(offsetSector: number, lengthMiB: number): Promise<A7aState>;
	formatEmmc(mode: FormatMode): Promise<A7aState>;
	runSpeedTest(
		offsetSector: number,
		sizeMiB: number,
		cleanup: boolean,
	): Promise<A7aState>;
	burnImage(filePath: string, verify: boolean): Promise<A7aState>;
	cancel(): Promise<A7aState>;
	clearLogs(): Promise<A7aState>;
	disconnect(): Promise<A7aState>;
	pickOpenImage(): Promise<PickedImage | null>;
	inspectImage(filePath: string): Promise<PickedImage | null>;
	getPathForFile(file: File): string;
	pickSaveImage(defaultName: string): Promise<string | null>;
	installDriver(): Promise<{ ok: boolean; message: string }>;
	listFiles(volumeId: string, path: string): Promise<DirectoryListing>;
	exportFile(volumeId: string, path: string): Promise<boolean>;
	previewFile(volumeId: string, path: string): Promise<FilePreview>;
}
