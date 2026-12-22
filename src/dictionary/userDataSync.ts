/**
 * Opt-in cross-device sync for user dictionaries and profiles via VS Code
 * Settings Sync. See {@linkcode UserDataSync} for the mechanism.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "./dictionaryService";

/** globalState key under which the serialized sync bundle is stored */
const SYNC_KEY = "gcode.userData.v1";
/** maximum serialized bundle size accepted for Settings Sync */
const MAX_BUNDLE_BYTES = 256 * 1024;
/** delay between a dictionary change and pushing the updated bundle */
const PUSH_DEBOUNCE_MS = 500;

/** Serialized form of the user dictionary root stored in globalState. */
interface SyncBundle {
	/** bundle format version, currently 1 */
	version: 1;
	/** ISO timestamp of when the bundle was built */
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
	/** pending debounced push timer, if any */
	private pushTimer: NodeJS.Timeout | undefined;
	/** pending delayed restore check timer, if any */
	private restoreTimer: NodeJS.Timeout | undefined;
	/** JSON of the last-synced file map — savedAt changes every build, so compare files only */
	private lastFilesJson: string | undefined;
	/** whether the oversized-bundle warning was already shown this session */
	private sizeWarned = false;
	/**
	 * Delays at which to look for an inbound synced bundle before pushing
	 * local state. Settings Sync delivery timing is unpredictable — checking
	 * too early finds nothing and would push (and clobber) before the remote
	 * bundle arrives.
	 */
	private static readonly RESTORE_CHECK_DELAYS_MS = [1500, 20000, 90000];
	/** index into {@linkcode RESTORE_CHECK_DELAYS_MS} of the next pending check */
	private restoreCheckIndex = 0;

	/**
	 * @param context extension context providing globalState for the synced key
	 * @param service dictionary service supplying the user root and change events
	 */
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
			this.scheduleRestoreCheck();
		}
	}

	/**
	 * Clears pending timers and disposes configuration/change listeners.
	 */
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
	 * Runs {@linkcode maybeRestore} at each delay in RESTORE_CHECK_DELAYS_MS.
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

	/**
	 * Whether syncing is currently enabled via the gcode.syncUserData setting.
	 */
	private get enabled(): boolean {
		return vscode.workspace.getConfiguration("gcode").get<boolean>("syncUserData", false);
	}

	/**
	 * Registers or clears the globalState key so Settings Sync carries (or
	 * stops carrying) the bundle.
	 */
	private applySyncKeys(): void {
		this.context.globalState.setKeysForSync(this.enabled ? [SYNC_KEY] : []);
	}

	/**
	 * Root directory of the user's own dictionary/profile files.
	 */
	private userRoot(): string {
		return this.service.globalProfileRoot();
	}

	/**
	 * Collects every *.json under the user root as rel-path -> raw content.
	 *
	 * @returns map of root-relative path to file text; empty when root is missing
	 */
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

	/**
	 * Serializes the user root into a {@linkcode SyncBundle} JSON string,
	 * enforcing {@linkcode MAX_BUNDLE_BYTES}.
	 *
	 * @returns the bundle JSON plus a comparison-stable files JSON, or undefined when oversized
	 */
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

	/**
	 * Schedules a debounced push of the current user files to globalState
	 * when they differ from the last pushed bundle.
	 */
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

	/**
	 * Parses a raw globalState value into a {@linkcode SyncBundle}.
	 *
	 * @param raw stored value, expected to be the bundle JSON string
	 * @returns the bundle, or undefined when absent/malformed
	 */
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
		/** synced bundle from globalState, if any */
		const synced = this.parseBundle(this.context.globalState.get<unknown>(SYNC_KEY));
		if (!synced) {
			if (this.restoreCheckIndex < UserDataSync.RESTORE_CHECK_DELAYS_MS.length) {
				this.scheduleRestoreCheck();
				return;
			}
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
