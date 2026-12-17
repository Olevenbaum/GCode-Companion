import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "./dictionaryService";

const SYNC_KEY = "gcode.userData.v1";
const MAX_BUNDLE_BYTES = 256 * 1024;
const PUSH_DEBOUNCE_MS = 500;

interface SyncBundle {
	version: 1;
	savedAt: string;
	/** path relative to the user dictionary root -> raw file content */
	files: Record<string, string>;
}

/**
 * Opt-in cross-device sync for user dictionaries and profiles via VS Code
 * Settings Sync. The whole user dictionary root (~/.gcode by default,
 * configurable via gcode.userDictionaryPath) is serialized into a single
 * globalState key registered with setKeysForSync(). Only active when the
 * user enables gcode.syncUserData AND uses Settings Sync.
 */
export class UserDataSync implements vscode.Disposable {
	private readonly context: vscode.ExtensionContext;
	private readonly service: DictionaryService;
	private readonly disposables: vscode.Disposable[] = [];
	private pushTimer: NodeJS.Timeout | undefined;
	private restoreTimer: NodeJS.Timeout | undefined;
	/** JSON of the last-synced file map — savedAt changes every build, so compare files only */
	private lastFilesJson: string | undefined;
	private sizeWarned = false;
	/**
	 * Delays at which to look for an inbound synced bundle before pushing
	 * local state. Settings Sync delivery timing is unpredictable — checking
	 * too early finds nothing and would push (and clobber) before the remote
	 * bundle arrives.
	 */
	private static readonly RESTORE_CHECK_DELAYS_MS = [1500, 20000, 90000];
	private restoreCheckIndex = 0;

	constructor(context: vscode.ExtensionContext, service: DictionaryService) {
		this.context = context;
		this.service = service;

		this.disposables.push(
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration("gcode.syncUserData")) {
					this.applySyncKeys();
					if (this.enabled) {
						this.restoreCheckIndex = 0;
						this.scheduleRestoreCheck();
					}
				}
			}),
			service.onDidChange(() => this.schedulePush()),
		);

		if (this.enabled) {
			this.applySyncKeys();
			// Defer the restore checks so activation can finish first
			this.scheduleRestoreCheck();
		}
	}

	dispose(): void {
		if (this.pushTimer) {
			clearTimeout(this.pushTimer);
		}
		if (this.restoreTimer) {
			clearTimeout(this.restoreTimer);
		}
		this.disposables.forEach((d) => d.dispose());
	}

	/**
	 * Runs {@link maybeRestore} at each delay in RESTORE_CHECK_DELAYS_MS.
	 * Re-armed by maybeRestore itself while no synced bundle has been found,
	 * giving Settings Sync time to deliver remote data before we push local.
	 */
	private scheduleRestoreCheck(): void {
		if (this.restoreTimer) {
			return;
		}
		const delay = UserDataSync.RESTORE_CHECK_DELAYS_MS[this.restoreCheckIndex];
		if (delay === undefined) {
			this.restoreCheckIndex = 0;
			return;
		}
		this.restoreTimer = setTimeout(() => {
			this.restoreTimer = undefined;
			this.restoreCheckIndex++;
			void this.maybeRestore();
		}, delay);
	}

	private get enabled(): boolean {
		return vscode.workspace.getConfiguration("gcode").get<boolean>("syncUserData", false);
	}

	private applySyncKeys(): void {
		this.context.globalState.setKeysForSync(this.enabled ? [SYNC_KEY] : []);
	}

	private userRoot(): string {
		return this.service.globalProfileRoot();
	}

	/** Collects every *.json under the user root as rel-path -> raw content. */
	private collectFiles(): Record<string, string> {
		const root = this.userRoot();
		const files: Record<string, string> = {};
		if (!fs.existsSync(root)) {
			return files;
		}
		const walk = (dir: string) => {
			for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
				const p = path.join(dir, e.name);
				if (e.isDirectory()) {
					walk(p);
				} else if (e.name.toLowerCase().endsWith(".json")) {
					files[path.relative(root, p)] = fs.readFileSync(p, "utf8");
				}
			}
		};
		walk(root);
		return files;
	}

	private buildBundle(): { json: string; filesJson: string } | undefined {
		const files = this.collectFiles();
		const filesJson = JSON.stringify(files);
		const bundle: SyncBundle = {
			version: 1,
			savedAt: new Date().toISOString(),
			files,
		};
		const json = JSON.stringify(bundle);
		if (json.length > MAX_BUNDLE_BYTES) {
			if (!this.sizeWarned) {
				this.sizeWarned = true;
				console.warn(
					`[gcode] user data bundle too large for Settings Sync (${json.length} bytes > ${MAX_BUNDLE_BYTES}); sync disabled until it shrinks`,
				);
			}
			return undefined;
		}
		this.sizeWarned = false;
		return { json, filesJson };
	}

	private schedulePush(): void {
		if (!this.enabled || this.pushTimer) {
			return;
		}
		this.pushTimer = setTimeout(() => {
			this.pushTimer = undefined;
			const bundle = this.buildBundle();
			if (bundle !== undefined && bundle.filesJson !== this.lastFilesJson) {
				this.lastFilesJson = bundle.filesJson;
				void this.context.globalState.update(SYNC_KEY, bundle.json);
			}
		}, PUSH_DEBOUNCE_MS);
	}

	private parseBundle(raw: unknown): SyncBundle | undefined {
		if (typeof raw !== "string") {
			return undefined;
		}
		try {
			const b = JSON.parse(raw) as SyncBundle;
			return b && b.version === 1 && b.files && typeof b.files === "object" ? b : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * On activation (or when the setting is enabled), compares the synced
	 * bundle with local files and offers to restore / keep / merge.
	 */
	private async maybeRestore(): Promise<void> {
		const synced = this.parseBundle(this.context.globalState.get<unknown>(SYNC_KEY));
		if (!synced) {
			// No synced bundle yet. While checks remain, wait for an inbound
			// bundle instead of pushing — pushing now could overwrite remote
			// data that simply hasn't arrived yet.
			if (this.restoreCheckIndex < UserDataSync.RESTORE_CHECK_DELAYS_MS.length) {
				this.scheduleRestoreCheck();
				return;
			}
			// All checks exhausted: nothing was ever synced. Push local state —
			// unless it's empty, which would only clobber a bundle in flight.
			if (Object.keys(this.collectFiles()).length === 0) {
				return;
			}
			const bundle = this.buildBundle();
			if (bundle !== undefined) {
				this.lastFilesJson = bundle.filesJson;
				await this.context.globalState.update(SYNC_KEY, bundle.json);
			}
			return;
		}
		const localFiles = this.collectFiles();
		const differs =
			Object.keys(synced.files).length !== Object.keys(localFiles).length ||
			Object.entries(synced.files).some(([k, v]) => localFiles[k] !== v);
		if (!differs) {
			this.lastFilesJson = JSON.stringify(localFiles);
			return;
		}
		const choice = await vscode.window.showInformationMessage(
			`G-Code Companion: synced dictionary data from another device differs from your local files (${synced.savedAt.slice(0, 10)}).`,
			"Restore synced version",
			"Merge (synced wins)",
			"Keep local",
		);
		if (!choice) {
			return;
		}
		if (choice === "Keep local") {
			const bundle = this.buildBundle();
			if (bundle !== undefined) {
				this.lastFilesJson = bundle.filesJson;
				await this.context.globalState.update(SYNC_KEY, bundle.json);
			}
			return;
		}
		const filesToWrite = choice === "Merge (synced wins)" ? { ...localFiles, ...synced.files } : synced.files;
		const root = this.userRoot();
		for (const [rel, content] of Object.entries(filesToWrite)) {
			// Guard against path traversal in synced data
			if (rel.startsWith("..") || path.isAbsolute(rel)) {
				continue;
			}
			const target = path.join(root, rel);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.writeFileSync(target, content, "utf8");
		}
		this.service.rescanAll();
		void vscode.window.showInformationMessage("G-Code Companion: dictionary data restored from sync.");
	}
}
