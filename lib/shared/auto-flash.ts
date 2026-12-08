import type { DrivelistDrive } from './drive-constraints';
import * as constraints from './drive-constraints';
import type { SourceMetadata } from './typings/source-selector';

export function isAutoFlashTarget(
	drive: DrivelistDrive,
	image: SourceMetadata,
) {
	return (
		drive.isUSB === true &&
		drive.isSystem === false &&
		drive.isReadOnly === false &&
		Number.isFinite(drive.size) &&
		(drive.size || 0) > 0 &&
		constraints.isDriveValid(drive, image) &&
		!constraints.hasDriveImageCompatibilityStatus(drive, image, true)
	);
}

// Consume each insertion once. Only scanner snapshots may update presence;
// clearing the UI drive list or unmounting during a write must not rearm it.
export class AutoFlashController {
	public enabled = false;
	private active = new Set<string>();
	public get busy() { return this.active.size > 0; }
	private image?: SourceMetadata;
	private drives: DrivelistDrive[] = [];
	private consumed = new Set<string>();
	private firstSeen = new Map<string, number>();
	private missingSince = new Map<string, number>();
	private armAt = 0;

	constructor(
		private readonly write: (
			image: SourceMetadata,
			drive: DrivelistDrive,
		) => Promise<void>,
		private readonly onError: (error: unknown) => void,
		private readonly now = Date.now,
	) {}

	public enable(image: SourceMetadata) {
		if (this.busy) {
			return;
		}
		this.image = image;
		this.enabled = true;
		this.armAt = this.now() + 2000;
		this.consumed = new Set(this.drives.map((drive) => drive.device));
		this.firstSeen.clear();
		this.missingSince.clear();
	}

	public disable() {
		this.enabled = false;
		this.firstSeen.clear();
	}

	public updateDrives(drives: DrivelistDrive[]) {
		this.drives = drives;
		const now = this.now();
		const present = new Set(drives.map((drive) => drive.device));
		for (const device of this.consumed) {
			if (present.has(device) || this.active.has(device)) {
				this.missingSince.delete(device);
			} else {
				const since = this.missingSince.get(device) ?? now;
				this.missingSince.set(device, since);
				if (now - since >= 2000) {
					this.consumed.delete(device);
					this.missingSince.delete(device);
				}
			}
		}
		for (const device of this.firstSeen.keys()) {
			if (!present.has(device)) {
				this.firstSeen.delete(device);
			}
		}
		for (const drive of drives) {
			if (this.enabled && now < this.armAt) {
				this.consumed.add(drive.device);
			}
			if (!this.firstSeen.has(drive.device)) {
				this.firstSeen.set(drive.device, now);
			}
		}
	}

	public async tick(externallyBusy = false) {
		if (
			!this.enabled ||
			externallyBusy ||
			!this.image ||
			this.now() < this.armAt
		) {
			return;
		}
		const image = this.image;
		const drives = this.drives.filter(
			(candidate) =>
				!this.consumed.has(candidate.device) &&
				this.now() - (this.firstSeen.get(candidate.device) ?? this.now()) >=
					1500 &&
				isAutoFlashTarget(candidate, image),
		);
		if (!drives.length) {
			return;
		}
		// Reserve every target before awaiting independent writers.
		for (const drive of drives) {
			this.consumed.add(drive.device);
		}
		for (const drive of drives) { this.active.add(drive.device); }
		await Promise.all(drives.map(async (drive) => {
			try { await this.write(image, drive); }
			catch (error) { this.onError(error); }
			finally { this.active.delete(drive.device); }
		}));
	}
}
