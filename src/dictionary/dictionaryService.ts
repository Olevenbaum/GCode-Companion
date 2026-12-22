/**
 * Central dictionary service: scans bundled and user dictionaries into a
 * layered {@linkcode DictionaryRegistry}, resolves the effective
 * {@linkcode ProfileRef} per document, builds merged {@linkcode CodeEntry} lists,
 * and keeps everything fresh via file watchers and VS Code events.
 *
 * Entry merge order (later wins for lookups): general codes, then the
 * profile chain (manufacturer layers before machine layers for machine
 * profiles), then flat user dictionary files, then inline `(G1: …)`
 * comments from the active document.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CodeLocation, loadCodeFile, loadCodeFiles, parseCodeSpec, RawDictionary } from "./loader";
import {
	CodeEntry,
	EntrySource,
	MachineProfile,
	ManufacturerProfile,
	Profile,
	ProfileFormat,
	ProfileRef,
} from "./types";

/** workspaceState key holding the legacy workspace profile choice */
const PROFILE_STATE_KEY = "gcode.profile";
/** meta file names excluded when loading a profile's code files */
const META_FILES = ["manufacturer.json", "machine.json"];

/** Where a profile's codes come from, in increasing precedence. */
type LayerSource = "bundled" | "user-global" | "user-workspace";

/** One layer of code definitions inside a profile or the general set. */
interface ProfileLayer {
	/** which root this layer was scanned from */
	source: LayerSource;
	/** display origin, e.g. "Marlin firmware" or "Custom (workspace)" */
	origin: string;
	/** profile directory containing the codes file (only for profile layers) */
	dir?: string;
	/** raw code -> spec map loaded from the layer's JSON files */
	codes: RawDictionary;
	/** code key -> file/line, for clickable "Source" links on hover */
	locations?: Map<string, CodeLocation>;
}

/** A single manufacturer/machine profile plus all its code layers. */
interface ProfileEntry {
	/** merged profile metadata (id, label, sources, format, …) */
	profile: Profile;
	/** code layers in precedence order: bundled < user-global < user-workspace */
	layers: ProfileLayer[];
}

/** All profiles and general code layers found by the last scan. */
interface DictionaryRegistry {
	/** manufacturer profiles, one entry per id */
	manufacturers: ProfileEntry[];
	/** machine profiles, one entry per id */
	machines: ProfileEntry[];
	/** general-code layers in precedence order */
	generalLayers: ProfileLayer[];
}

/**
 * The dictionary service exposed to providers, views and commands.
 * See the module doc for the merge model; use {@linkcode entries} for the
 * merged list and {@linkcode lookup} for single-code resolution.
 */
export class DictionaryService implements vscode.Disposable {
	private readonly context: vscode.ExtensionContext;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	/** fired whenever any cached dictionary data was invalidated */
	readonly onDidChange = this.onDidChangeEmitter.event;

	/** profiles + general layers from the most recent {@linkcode scanAll} */
	private registry: DictionaryRegistry;
	/** cached merged general {@linkcode CodeEntry} list */
	private generalCache: CodeEntry[] | undefined;
	/** cached merged flat user-file {@linkcode CodeEntry} list */
	private userFileCache: CodeEntry[] | undefined;
	/** per-profile merged entries, keyed by {@linkcode profileRefString} */
	private readonly profileCache = new Map<string, CodeEntry[]>();
	/** `(G1: …)` entries parsed from the active g-code document */
	private inlineEntries: CodeEntry[] = [];
	/** uri string of the document inlineEntries were parsed from */
	private inlineDocUri: string | undefined;
	/** per-file profile overrides + workspace profile, cached from .vscode/gcode.json */
	private fileProfileData: { workspace?: string; profiles: Record<string, string> } | undefined;

	/**
	 * Builds the service: performs the initial scan, creates watched
	 * directories, and registers file watchers, configuration listeners
	 * and inline-comment tracking.
	 *
	 * @param context extension context (extensionPath, globalState, workspaceState)
	 */
	constructor(context: vscode.ExtensionContext) {
		this.context = context;
		this.registry = this.scanAll();

		fs.mkdirSync(this.globalProfileRoot(), { recursive: true });
		const wsRoot = vscode.workspace.workspaceFolders?.[0];
		if (wsRoot) {
			fs.mkdirSync(this.workspaceProfileRoot(), { recursive: true });
		}

		this.disposables.push(
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (
					e.affectsConfiguration("gcode.machineProfile") ||
					e.affectsConfiguration("gcode.userDictionaryPath") ||
					e.affectsConfiguration("gcode.workspaceDictionaryPath")
				) {
					this.rescan();
				}
			}),
		);

		this.disposables.push(
			vscode.workspace
				.createFileSystemWatcher(
					new vscode.RelativePattern(
						path.dirname(this.globalDictionaryPath()),
						path.basename(this.globalDictionaryPath()),
					),
				)
				.onDidChange(() => this.refreshFiles(), undefined, this.disposables),
		);
		this.disposables.push(
			vscode.workspace
				.createFileSystemWatcher(
					new vscode.RelativePattern(
						path.dirname(this.workspaceDictionaryPath()),
						path.basename(this.workspaceDictionaryPath()),
					),
				)
				.onDidChange(() => this.refreshFiles(), undefined, this.disposables),
		);

		for (const root of [this.globalProfileRoot(), this.workspaceProfileRoot()]) {
			if (!fs.existsSync(root)) {
				continue;
			}
			this.disposables.push(
				vscode.workspace
					.createFileSystemWatcher(new vscode.RelativePattern(root, "**/*.json"))
					.onDidChange(() => this.rescan(), undefined, this.disposables),
				vscode.workspace
					.createFileSystemWatcher(new vscode.RelativePattern(root, "**/*.json"))
					.onDidCreate(() => this.rescan(), undefined, this.disposables),
				vscode.workspace
					.createFileSystemWatcher(new vscode.RelativePattern(root, "**/*.json"))
					.onDidDelete(() => this.rescan(), undefined, this.disposables),
			);
		}

		this.disposables.push(
			vscode.workspace.onDidRenameFiles((e) => this.onFilesRenamed(e)),
			vscode.workspace.onDidDeleteFiles((e) => this.onFilesDeleted(e)),
		);
		const fileMapPath = this.fileProfilePath();
		if (fileMapPath && fs.existsSync(path.dirname(fileMapPath))) {
			this.disposables.push(
				vscode.workspace
					.createFileSystemWatcher(
						new vscode.RelativePattern(path.dirname(fileMapPath), path.basename(fileMapPath)),
					)
					.onDidChange(
						() => {
							this.fileProfileData = undefined;
							this.invalidate();
						},
						undefined,
						this.disposables,
					),
			);
		}

		const updateInline = (doc?: vscode.TextDocument) => {
			if (doc && doc.languageId === "gcode") {
				this.inlineDocUri = doc.uri.toString();
				this.inlineEntries = this.parseInlineComments(doc.getText());
			} else {
				this.inlineDocUri = undefined;
				this.inlineEntries = [];
			}
			this.invalidate();
		};
		this.disposables.push(vscode.window.onDidChangeActiveTextEditor((e) => updateInline(e?.document)));
		this.disposables.push(
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.document.uri.toString() === this.inlineDocUri) {
					this.inlineEntries = this.parseInlineComments(e.document.getText());
					this.invalidate();
				}
			}),
		);
		this.disposables.push(
			vscode.workspace.onDidCloseTextDocument((doc) => {
				if (doc.uri.toString() === this.inlineDocUri) {
					this.inlineDocUri = undefined;
					this.inlineEntries = [];
					this.invalidate();
				}
			}),
		);
		this.disposables.push(
			vscode.workspace.onDidSaveTextDocument((doc) => {
				if (doc.uri.toString() === this.inlineDocUri) {
					this.inlineEntries = this.parseInlineComments(doc.getText());
					this.invalidate();
				}
			}),
		);

		if (vscode.window.activeTextEditor?.document.languageId === "gcode") {
			updateInline(vscode.window.activeTextEditor.document);
		}
	}

	/**
	 * Disposes the change emitter and all registered watchers/listeners.
	 */
	dispose(): void {
		this.onDidChangeEmitter.dispose();
		this.disposables.forEach((d) => d.dispose());
	}

	/**
	 * All known manufacturer profiles.
	 *
	 * @returns registry manufacturer profiles in scan order
	 */
	manufacturers(): ManufacturerProfile[] {
		return this.registry.manufacturers.map((e) => e.profile as ManufacturerProfile);
	}

	/**
	 * All known machine profiles.
	 *
	 * @returns registry machine profiles in scan order
	 */
	machines(): MachineProfile[] {
		return this.registry.machines.map((e) => e.profile as MachineProfile);
	}

	/** The profile explicitly chosen for this workspace, or undefined to inherit the global default. */
	workspaceProfile(): ProfileRef | undefined {
		const raw = this.loadFileProfileData().workspace;
		if (raw !== undefined) {
			return parseProfileRef(raw);
		}
		return this.context.workspaceState.get<ProfileRef>(PROFILE_STATE_KEY);
	}

	/** The global default profile from the `gcode.machineProfile` setting. */
	globalProfile(): ProfileRef {
		return parseProfileRef(vscode.workspace.getConfiguration("gcode").get<string>("machineProfile", "none"));
	}

	/**
	 * Effective profile for a document: per-file override > workspace override > global default.
	 * Pass the active g-code document; omit for the global/workspace resolution only.
	 */
	activeProfile(doc?: vscode.TextDocument): {
		ref: ProfileRef;
		label: string;
		overridden: boolean;
		scope: "file" | "workspace" | "global";
	} {
		const fileRef = doc ? this.fileProfileFor(doc) : undefined;
		if (fileRef) {
			return { ref: fileRef, label: this.profileLabel(fileRef), overridden: true, scope: "file" };
		}
		const ws = this.workspaceProfile();
		const ref = ws ?? this.globalProfile();
		return {
			ref,
			label: this.profileLabel(ref),
			overridden: ws !== undefined,
			scope: ws !== undefined ? "workspace" : "global",
		};
	}

	/**
	 * Display label for a profile reference.
	 *
	 * @param ref profile reference to label
	 * @returns human-readable label, or a fallback for unknown ids
	 */
	profileLabel(ref: ProfileRef): string {
		if (ref.kind === "none") {
			return "General codes only";
		}
		if (ref.kind === "manufacturer") {
			const m = this.registry.manufacturers.find((e) => e.profile.id === ref.id);
			return m ? m.profile.label : `Unknown manufacturer (${ref.id})`;
		}
		const m = this.registry.machines.find((e) => e.profile.id === ref.id);
		return m ? m.profile.label : `Unknown machine (${ref.id})`;
	}

	/**
	 * Format/behavior settings for the active profile. Machine profiles layer
	 * their "format" block over their manufacturer's (machine wins).
	 *
	 * @param doc document to resolve the profile for; defaults to the active g-code document
	 * @returns merged format settings, empty object when none apply
	 */
	profileFormat(doc?: vscode.TextDocument): ProfileFormat {
		const { ref } = this.activeProfile(doc ?? this.activeGcodeDocument());
		if (ref.kind === "manufacturer") {
			return this.findProfile("manufacturer", ref.id!)?.profile.format ?? {};
		}
		if (ref.kind === "machine") {
			const mach = this.findProfile("machine", ref.id!);
			const mfrId = (mach?.profile as MachineProfile | undefined)?.manufacturer;
			const mfrFormat = mfrId ? this.findProfile("manufacturer", mfrId)?.profile.format : undefined;
			return { ...mfrFormat, ...mach?.profile.format };
		}
		return {};
	}

	/**
	 * Program-state stat ids hidden for the active profile. Machine
	 * profiles union their own list with their manufacturer's.
	 *
	 * @param doc document to resolve the profile for; defaults to the active g-code document
	 * @returns deduplicated list of hidden stat ids
	 */
	profileHiddenStats(doc?: vscode.TextDocument): string[] {
		const { ref } = this.activeProfile(doc ?? this.activeGcodeDocument());
		if (ref.kind === "manufacturer") {
			return this.findProfile("manufacturer", ref.id!)?.profile.hiddenStats ?? [];
		}
		if (ref.kind === "machine") {
			const mach = this.findProfile("machine", ref.id!);
			const mfrId = (mach?.profile as MachineProfile | undefined)?.manufacturer;
			const mfrStats = mfrId ? this.findProfile("manufacturer", mfrId)?.profile.hiddenStats : undefined;
			return [...new Set([...(mfrStats ?? []), ...(mach?.profile.hiddenStats ?? [])])];
		}
		return [];
	}

	/**
	 * Serializes a {@linkcode ProfileRef} for storage ("none" or "kind:id").
	 *
	 * @param ref profile reference to serialize
	 * @returns storable string representation
	 */
	profileRefString(ref: ProfileRef): string {
		return ref.kind === "none" ? "none" : `${ref.kind}:${ref.id}`;
	}

	/**
	 * Whether the profile has any user-defined (non-bundled) code layers.
	 *
	 * @param ref profile reference to check
	 * @returns true when at least one layer comes from a user root
	 */
	profileIsCustom(ref: ProfileRef): boolean {
		return this.customProfileDir(ref) !== undefined;
	}

	/**
	 * Directory of the first user-defined layer of a profile, if any.
	 * Returns the folder the user created (e.g. ~/.gcode/machines/my-cnc).
	 */
	customProfileDir(ref: ProfileRef): string | undefined {
		const entry =
			ref.kind === "manufacturer"
				? this.findProfile("manufacturer", ref.id!)
				: ref.kind === "machine"
					? this.findProfile("machine", ref.id!)
					: undefined;
		return entry?.layers.find((l) => l.source !== "bundled")?.dir;
	}

	/**
	 * Directory holding the profile's own dictionary files — prefers a
	 * user-defined layer over the bundled one. Used by the profile view's
	 * edit / open-folder / export actions.
	 *
	 * @param ref profile reference to locate
	 * @returns the profile directory, or undefined when the profile is unknown/none
	 */
	profileDir(ref: ProfileRef): string | undefined {
		const entry =
			ref.kind === "manufacturer"
				? this.findProfile("manufacturer", ref.id!)
				: ref.kind === "machine"
					? this.findProfile("machine", ref.id!)
					: undefined;
		return entry?.layers.find((l) => l.source !== "bundled")?.dir ?? entry?.layers[0]?.dir;
	}

	/**
	 * Directory of the profile's bundled layer, if the profile ships with
	 * the extension. Used to diff user overrides against the shipped
	 * definitions before submitting changes upstream.
	 *
	 * @param ref profile reference to locate
	 * @returns the bundled profile directory, or undefined for user-only profiles
	 */
	bundledProfileDir(ref: ProfileRef): string | undefined {
		const entry =
			ref.kind === "manufacturer"
				? this.findProfile("manufacturer", ref.id!)
				: ref.kind === "machine"
					? this.findProfile("machine", ref.id!)
					: undefined;
		return entry?.layers.find((l) => l.source === "bundled")?.dir;
	}

	/**
	 * Every directory holding this profile's own dictionary files across
	 * all layers (bundled + user-global + user-workspace), deduplicated.
	 * Used by profile-scoped validation.
	 *
	 * @param ref profile reference to locate
	 * @returns layer directories, empty when the profile is unknown/none
	 */
	profileDirs(ref: ProfileRef): string[] {
		const entry =
			ref.kind === "manufacturer"
				? this.findProfile("manufacturer", ref.id!)
				: ref.kind === "machine"
					? this.findProfile("machine", ref.id!)
					: undefined;
		return [...new Set((entry?.layers ?? []).map((l) => l.dir).filter((d): d is string => !!d))];
	}

	/**
	 * Sets the workspace-level profile override, stored in
	 * `.vscode/gcode.json` (or workspaceState when no folder is open).
	 *
	 * @param ref profile to use for the whole workspace
	 */
	setWorkspaceProfile(ref: ProfileRef): void {
		if (this.fileProfilePath()) {
			const data = this.loadFileProfileData();
			data.workspace = this.profileRefString(ref);
			this.saveFileProfiles();
			void this.context.workspaceState.update(PROFILE_STATE_KEY, undefined);
			this.invalidate();
			return;
		}
		void this.context.workspaceState.update(PROFILE_STATE_KEY, ref);
		this.refresh();
	}

	/**
	 * Sets the global default profile via the `gcode.machineProfile`
	 * setting. The configuration listener performs the refresh.
	 *
	 * @param ref profile to use as the default everywhere
	 */
	async setGlobalProfile(ref: ProfileRef): Promise<void> {
		await vscode.workspace
			.getConfiguration("gcode")
			.update("machineProfile", this.profileRefString(ref), vscode.ConfigurationTarget.Global);
	}

	/**
	 * Removes the workspace-level profile override so documents fall back
	 * to the global default again.
	 */
	clearWorkspaceProfile(): void {
		const data = this.loadFileProfileData();
		if (this.fileProfilePath() && data.workspace !== undefined) {
			delete data.workspace;
			this.saveFileProfiles();
		}
		void this.context.workspaceState.update(PROFILE_STATE_KEY, undefined);
		this.refresh();
	}

	/**
	 * All dictionary entries for the given document's effective profile
	 * (per-file > workspace > global), in merge order. Defaults to the
	 * active gcode document so callers that only have a code can omit it.
	 *
	 * @param doc document to resolve the profile for
	 * @returns merged entries: general, profile chain, user files, inline comments
	 */
	entries(doc?: vscode.TextDocument): CodeEntry[] {
		const ref = this.activeProfile(doc ?? this.activeGcodeDocument()).ref;
		const key = this.profileRefString(ref);
		let profileEntries = this.profileCache.get(key);
		if (!profileEntries) {
			profileEntries = this.buildProfileEntries(ref);
			this.profileCache.set(key, profileEntries);
		}
		if (!this.generalCache) {
			this.generalCache = this.buildGeneralEntries();
		}
		if (!this.userFileCache) {
			this.userFileCache = this.buildUserFileEntries();
		}
		return [...this.generalCache, ...profileEntries, ...this.userFileCache, ...this.inlineEntries];
	}

	/**
	 * Resolves a code against the merged entry list; later sources win.
	 *
	 * @param code raw code text (normalized before comparison)
	 * @param doc document to resolve the profile for
	 * @returns the winning {@linkcode CodeEntry}, or undefined when unknown
	 */
	lookup(code: string, doc?: vscode.TextDocument): CodeEntry | undefined {
		const normalized = normalizeCode(code);
		const all = this.entries(doc);
		for (let i = all.length - 1; i >= 0; i--) {
			if (all[i].code === normalized) {
				return all[i];
			}
		}
		return undefined;
	}

	/**
	 * Modal bookkeeping for a code in the given document's effective
	 * profile: the modal group of the winning entry plus the union of all
	 * `counters` declared for that code across layers (so a user override
	 * that omits `counters` cannot silently drop bundled ones). Returns
	 * undefined when the code carries no modal information.
	 */
	modalCodeInfo(code: string, doc?: vscode.TextDocument): { group?: number; counters?: string[] } | undefined {
		const normalized = normalizeCode(code);
		if (!normalized) {
			return undefined;
		}
		let group: number | undefined;
		const counters = new Set<string>();
		for (const e of this.entries(doc)) {
			if (e.code !== normalized) {
				continue;
			}
			if (e.group !== undefined) {
				group = e.group;
			}
			e.counters?.forEach((c) => counters.add(c));
		}
		if (group === undefined && counters.size === 0) {
			return undefined;
		}
		return { group, counters: counters.size ? [...counters] : undefined };
	}

	/**
	 * Path of the flat user dictionary file (global scope).
	 * Honors `gcode.userDictionaryPath`, defaulting to `~/.gcode/dictionary.json`.
	 *
	 * @returns absolute file path
	 */
	globalDictionaryPath(): string {
		const configured = vscode.workspace.getConfiguration("gcode").get<string>("userDictionaryPath", "");
		return configured || path.join(os.homedir(), ".gcode", "dictionary.json");
	}

	/**
	 * Path of the flat workspace dictionary file.
	 * Honors `gcode.workspaceDictionaryPath`, defaults to
	 * `<workspace>/.vscode/gcode-dictionary.json`, and falls back to the
	 * global path when no folder is open.
	 *
	 * @returns absolute file path
	 */
	workspaceDictionaryPath(): string {
		const configured = vscode.workspace.getConfiguration("gcode").get<string>("workspaceDictionaryPath", "");
		if (configured) {
			return configured;
		}
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		return root
			? path.join(root, ".vscode", "gcode-dictionary.json")
			: path.join(os.homedir(), ".gcode", "dictionary.json");
	}

	/** Root directory holding the user's own manufacturer/machine/general profiles. */
	globalProfileRoot(): string {
		return path.dirname(this.globalDictionaryPath());
	}

	/**
	 * Root directory holding workspace-specific user profiles.
	 * Returns the global root when no workspace folder is open.
	 *
	 * @returns absolute directory path
	 */
	workspaceProfileRoot(): string {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		return root ? path.join(root, ".vscode", "gcode") : this.globalProfileRoot();
	}

	/**
	 * All user-editable dictionary JSON files: the flat user dictionaries
	 * plus every code file inside user profile folders (bundled files are
	 * extension-owned and excluded). Meta files (manufacturer.json /
	 * machine.json) are excluded — they aren't code dictionaries.
	 */
	editableTargets(): { id: string; label: string; file: string }[] {
		const targets: { id: string; label: string; file: string }[] = [];
		const seen = new Set<string>();
		const push = (file: string, label: string) => {
			const resolved = path.resolve(file);
			if (!seen.has(resolved.toLowerCase()) && fs.existsSync(path.dirname(resolved))) {
				seen.add(resolved.toLowerCase());
				targets.push({ id: resolved, label, file: resolved });
			}
		};

		push(this.globalDictionaryPath(), "Global dictionary");
		const wsDict = this.workspaceDictionaryPath();
		if (path.resolve(wsDict) !== path.resolve(this.globalDictionaryPath())) {
			push(wsDict, "Workspace dictionary");
		}

		const roots: { dir: string; scope: string }[] = [
			{ dir: this.globalProfileRoot(), scope: "global" },
			{ dir: this.workspaceProfileRoot(), scope: "workspace" },
		];
		const metaNames = ["manufacturer.json", "machine.json"];
		const scannedRoots = new Set<string>();
		for (const { dir: base, scope } of roots) {
			const baseKey = path.resolve(base).toLowerCase();
			if (scannedRoots.has(baseKey)) {
				continue;
			}
			scannedRoots.add(baseKey);
			for (const kind of ["general", "manufacturers", "machines"]) {
				const kindDir = path.join(base, kind);
				if (!fs.existsSync(kindDir)) {
					continue;
				}
				if (kind === "general") {
					for (const f of fs.readdirSync(kindDir)) {
						if (f.toLowerCase().endsWith(".json")) {
							push(path.join(kindDir, f), `General codes (${scope}) — ${f}`);
						}
					}
					continue;
				}
				for (const folder of fs.readdirSync(kindDir)) {
					const profileDir = path.join(kindDir, folder);
					if (!fs.statSync(profileDir).isDirectory()) {
						continue;
					}
					for (const f of fs.readdirSync(profileDir)) {
						if (f.toLowerCase().endsWith(".json") && !metaNames.includes(f.toLowerCase())) {
							push(
								path.join(profileDir, f),
								`${kind === "machines" ? "Machine" : "Manufacturer"} profile ${folder} (${scope}) — ${f}`,
							);
						}
					}
				}
			}
		}
		return targets;
	}

	/** Path of the per-workspace file storing file -> profile mappings. */
	fileProfilePath(): string {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		return root ? path.join(root, ".vscode", "gcode.json") : "";
	}

	/**
	 * Loads and caches the per-file profile map from `.vscode/gcode.json`,
	 * tolerating malformed JSON and legacy shapes.
	 *
	 * @returns cached `{workspace?, profiles}` data
	 */
	private loadFileProfileData(): { workspace?: string; profiles: Record<string, string> } {
		if (this.fileProfileData) {
			return this.fileProfileData;
		}
		const data: { workspace?: string; profiles: Record<string, string> } = { profiles: {} };
		const p = this.fileProfilePath();
		if (p && fs.existsSync(p)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
				const src = parsed?.profiles ?? parsed?.files ?? parsed;
				if (src && typeof src === "object" && !Array.isArray(src)) {
					Object.assign(data.profiles, src);
				}
				if (typeof parsed?.workspace === "string") {
					data.workspace = parsed.workspace;
				}
			} catch (e) {
				console.warn(`[gcode] Failed to parse ${p}:`, e);
			}
		}
		this.fileProfileData = data;
		return data;
	}

	/**
	 * The per-file override map only (see {@linkcode loadFileProfileData}).
	 *
	 * @returns workspace-relative path -> profile ref string
	 */
	private loadFileProfiles(): Record<string, string> {
		return this.loadFileProfileData().profiles;
	}

	/**
	 * Persists the cached file-profile data back to `.vscode/gcode.json`
	 * in `{version, workspace?, profiles}` form. No-op without a workspace.
	 */
	private saveFileProfiles(): void {
		const p = this.fileProfilePath();
		if (!p) {
			return;
		}
		fs.mkdirSync(path.dirname(p), { recursive: true });
		const data = this.loadFileProfileData();
		const out: Record<string, unknown> = { version: 1 };
		if (data.workspace !== undefined) {
			out.workspace = data.workspace;
		}
		out.profiles = data.profiles;
		fs.writeFileSync(p, JSON.stringify(out, null, "\t") + "\n", "utf8");
	}

	/** The profile override stored for this document, if any. */
	fileProfileFor(doc: vscode.TextDocument): ProfileRef | undefined {
		if (!vscode.workspace.workspaceFolders?.length || doc.uri.scheme !== "file") {
			return undefined;
		}
		const rel = vscode.workspace.asRelativePath(doc.uri, false);
		const value = this.loadFileProfiles()[rel];
		return value ? parseProfileRef(value) : undefined;
	}

	/** Sets (or clears, with null) the profile override for a document. */
	setFileProfile(doc: vscode.TextDocument, ref: ProfileRef | null): void {
		if (!vscode.workspace.workspaceFolders?.length || doc.uri.scheme !== "file") {
			return;
		}
		const rel = vscode.workspace.asRelativePath(doc.uri, false);
		const map = this.loadFileProfiles();
		if (ref) {
			map[rel] = this.profileRefString(ref);
		} else {
			delete map[rel];
		}
		this.saveFileProfiles();
		this.invalidate();
	}

	/**
	 * Rewrites per-file profile mappings when documents are renamed so
	 * overrides follow their files.
	 *
	 * @param e VS Code file-rename event
	 */
	private onFilesRenamed(e: vscode.FileRenameEvent): void {
		const map = this.loadFileProfiles();
		let changed = false;
		for (const rename of e.files) {
			const oldRel = vscode.workspace.asRelativePath(rename.oldUri, false);
			const newRel = vscode.workspace.asRelativePath(rename.newUri, false);
			if (oldRel in map) {
				map[newRel] = map[oldRel];
				delete map[oldRel];
				changed = true;
			}
		}
		if (changed) {
			this.saveFileProfiles();
			this.invalidate();
		}
	}

	/**
	 * Drops per-file profile mappings for deleted documents.
	 *
	 * @param e VS Code file-delete event
	 */
	private onFilesDeleted(e: vscode.FileDeleteEvent): void {
		const map = this.loadFileProfiles();
		let changed = false;
		for (const uri of e.files) {
			const rel = vscode.workspace.asRelativePath(uri, false);
			if (rel in map) {
				delete map[rel];
				changed = true;
			}
		}
		if (changed) {
			this.saveFileProfiles();
			this.invalidate();
		}
	}

	/**
	 * Re-read user dictionary files and refresh providers.
	 * Clears all entry caches and fires {@linkcode onDidChange}.
	 */
	refresh(): void {
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

	/**
	 * Re-scan all dictionaries (bundled + user profiles).
	 */
	rescanAll(): void {
		this.rescan();
	}

	/**
	 * Clears all entry caches and fires {@linkcode onDidChange} without
	 * rescanning the registry.
	 */
	private invalidate(): void {
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

	/**
	 * Invalidates only the flat user-file cache (profile registry
	 * untouched) and fires {@linkcode onDidChange}.
	 */
	private refreshFiles(): void {
		this.userFileCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	/**
	 * Re-scans all dictionary roots and invalidates every cache.
	 */
	private rescan(): void {
		this.registry = this.scanAll();
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

	/**
	 * Scans the bundled, user-global and user-workspace roots into a
	 * fresh {@linkcode DictionaryRegistry}, skipping duplicate roots.
	 *
	 * @returns newly built registry
	 */
	private scanAll(): DictionaryRegistry {
		const registry: DictionaryRegistry = { manufacturers: [], machines: [], generalLayers: [] };

		const roots: { dir: string; source: LayerSource; originSuffix: string }[] = [
			{
				dir: path.join(this.context.extensionPath, "dictionaries"),
				source: "bundled",
				originSuffix: "",
			},
			{ dir: this.globalProfileRoot(), source: "user-global", originSuffix: " (custom)" },
			{ dir: this.workspaceProfileRoot(), source: "user-workspace", originSuffix: " (custom, workspace)" },
		];

		const seen = new Set<string>();
		for (const root of roots) {
			const key = path.resolve(root.dir).toLowerCase();
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			this.scanRoot(root.dir, root.source, root.originSuffix, registry);
		}
		return registry;
	}

	/** Scans one dictionary root (bundled or user) and merges into the registry. */
	private scanRoot(base: string, source: LayerSource, originSuffix: string, registry: DictionaryRegistry): void {
		if (!fs.existsSync(base)) {
			return;
		}

		const generalDir = path.join(base, "general");
		const generalLocations = new Map<string, CodeLocation>();
		const generalCodes = loadCodeFiles(generalDir, [], generalLocations);
		if (Object.keys(generalCodes).length > 0) {
			registry.generalLayers.push({
				source,
				origin: source === "bundled" ? "General" : `General${originSuffix}`,
				codes: generalCodes,
				locations: generalLocations,
			});
		}

		this.scanProfiles(path.join(base, "manufacturers"), "manufacturer", source, originSuffix, registry);
		this.scanProfiles(path.join(base, "machines"), "machine", source, originSuffix, registry);
	}

	/**
	 * Scans every profile folder under `dir`, merging each folder's meta
	 * file into the matching {@linkcode ProfileEntry} and appending its code
	 * files as a new layer. Folders without a meta file are skipped.
	 *
	 * @param dir directory containing per-profile folders
	 * @param kind whether scanning manufacturers or machines
	 * @param source which root the layers come from
	 * @param originSuffix suffix appended to user-layer origin labels
	 * @param registry registry to merge results into
	 */
	private scanProfiles(
		dir: string,
		kind: "manufacturer" | "machine",
		source: LayerSource,
		originSuffix: string,
		registry: DictionaryRegistry,
	): void {
		if (!fs.existsSync(dir)) {
			return;
		}
		const list = kind === "manufacturer" ? registry.manufacturers : registry.machines;
		const metaName = kind === "manufacturer" ? "manufacturer.json" : "machine.json";

		for (const folderId of fs.readdirSync(dir)) {
			const profileDir = path.join(dir, folderId);
			const metaFile = path.join(profileDir, metaName);
			if (!fs.existsSync(metaFile)) {
				continue;
			}
			let meta: {
				id?: string;
				label?: string;
				manufacturer?: string;
				format?: ProfileFormat;
				hiddenStats?: string[];
				source?: string | string[];
				verified?: boolean;
			};
			try {
				meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
			} catch (e) {
				console.warn(`[gcode] Bad ${metaName} in ${profileDir}:`, e);
				continue;
			}
			const id = meta.id ?? folderId;
			const label = meta.label ?? folderId;

			let entry = list.find((e) => e.profile.id === id);
			if (!entry) {
				const profile: Profile =
					kind === "manufacturer"
						? { kind: "manufacturer", id, label }
						: { kind: "machine", id, label, manufacturer: meta.manufacturer };
				entry = { profile, layers: [] };
				list.push(entry);
			} else if (kind === "machine" && meta.manufacturer) {
				(entry.profile as MachineProfile).manufacturer = meta.manufacturer;
			}

			if (meta.format && typeof meta.format === "object") {
				entry.profile.format = { ...entry.profile.format, ...meta.format };
			}
			if (Array.isArray(meta.hiddenStats)) {
				const merged = new Set(entry.profile.hiddenStats ?? []);
				for (const s of meta.hiddenStats) {
					if (typeof s === "string") {
						merged.add(s);
					}
				}
				entry.profile.hiddenStats = [...merged];
			}
			const metaSources = Array.isArray(meta.source)
				? meta.source
				: meta.source !== undefined
					? [meta.source]
					: [];
			const cleanSources = metaSources
				.filter((s): s is string => typeof s === "string" && s.trim() !== "")
				.map((s) => s.trim());
			if (cleanSources.length > 0) {
				entry.profile.sources = [...new Set([...(entry.profile.sources ?? []), ...cleanSources])];
			}
			if (meta.verified === true && source === "bundled") {
				entry.profile.verified = true;
			}

			const locations = new Map<string, CodeLocation>();
			const codes = loadCodeFiles(profileDir, META_FILES, locations);
			if (Object.keys(codes).length > 0) {
				entry.layers.push({
					source,
					origin: source === "bundled" ? label : `${label}${originSuffix}`,
					dir: profileDir,
					codes,
					locations,
				});
			}
		}
	}

	/**
	 * Entries defined by a single profile's own dictionary files only —
	 * no general codes and no inherited manufacturer layer. Used by the
	 * profile browser view.
	 */
	profileEntries(ref: ProfileRef): CodeEntry[] {
		const entry =
			ref.kind === "manufacturer"
				? this.findProfile("manufacturer", ref.id!)
				: ref.kind === "machine"
					? this.findProfile("machine", ref.id!)
					: undefined;
		if (!entry) {
			return [];
		}
		const entries: CodeEntry[] = [];
		this.pushLayers(entries, entry.layers, entry.profile.kind === "manufacturer" ? "manufacturer" : "machine");
		return entries;
	}

	/** The Profile object for a ref, if it exists in the registry. */
	profileInfo(ref: ProfileRef): Profile | undefined {
		return ref.kind === "manufacturer"
			? this.findProfile("manufacturer", ref.id!)?.profile
			: ref.kind === "machine"
				? this.findProfile("machine", ref.id!)?.profile
				: undefined;
	}

	/**
	 * Looks up a {@linkcode ProfileEntry} by kind and id in the registry.
	 *
	 * @param kind profile kind to search
	 * @param id profile id to match
	 * @returns the entry, or undefined when unknown
	 */
	private findProfile(kind: "manufacturer" | "machine", id: string): ProfileEntry | undefined {
		const list = kind === "manufacturer" ? this.registry.manufacturers : this.registry.machines;
		return list.find((e) => e.profile.id === id);
	}

	/**
	 * Converts a {@linkcode RawDictionary} into {@linkcode CodeEntry} objects and
	 * appends them, skipping keys that normalize to nothing or lack a
	 * description.
	 *
	 * @param entries target entry list
	 * @param raw raw code -> spec map
	 * @param source entry source tag for hover/diagnostics
	 * @param origin display origin label
	 * @param locations optional code key -> file/line map for source links
	 */
	private pushRaw(
		entries: CodeEntry[],
		raw: RawDictionary,
		source: EntrySource,
		origin: string,
		locations?: Map<string, CodeLocation>,
	): void {
		for (const [key, value] of Object.entries(raw)) {
			const code = normalizeCode(key);
			const spec = parseCodeSpec(value);
			if (code && spec.description) {
				const counters = spec.counters?.map((c) => normalizeCode(c)).filter((c): c is string => !!c);
				const loc = locations?.get(key);
				entries.push({
					code,
					description: spec.description,
					source,
					origin,
					parameters: spec.parameters,
					variants: spec.variants,
					group: spec.group,
					...(counters?.length ? { counters } : {}),
					...(loc ? { sourceFile: loc.file, sourceLine: loc.line } : {}),
				});
			}
		}
	}

	/**
	 * Appends the entries of every layer in order.
	 *
	 * @param entries target entry list
	 * @param layers layers in precedence order
	 * @param source entry source tag shared by all layers
	 */
	private pushLayers(entries: CodeEntry[], layers: ProfileLayer[], source: EntrySource): void {
		for (const layer of layers) {
			this.pushRaw(entries, layer.codes, source, layer.origin, layer.locations);
		}
	}

	/**
	 * General codes (bundled, then user-global, then user-workspace layers).
	 *
	 * @returns merged general entries
	 */
	private buildGeneralEntries(): CodeEntry[] {
		const entries: CodeEntry[] = [];
		this.pushLayers(entries, this.registry.generalLayers, "general");
		return entries;
	}

	/**
	 * Manufacturer + machine code layers for one resolved profile.
	 * Machine profiles include their linked manufacturer's layers first.
	 *
	 * @param ref resolved profile reference
	 * @returns merged profile entries, empty for unknown/none refs
	 */
	private buildProfileEntries(ref: ProfileRef): CodeEntry[] {
		const entries: CodeEntry[] = [];
		if (ref.kind === "manufacturer") {
			const entry = this.findProfile("manufacturer", ref.id!);
			if (entry) {
				this.pushLayers(entries, entry.layers, "manufacturer");
			}
		} else if (ref.kind === "machine") {
			const mach = this.findProfile("machine", ref.id!);
			const mfrId = (mach?.profile as MachineProfile | undefined)?.manufacturer;
			if (mfrId) {
				const mfr = this.findProfile("manufacturer", mfrId);
				if (mfr) {
					this.pushLayers(entries, mfr.layers, "manufacturer");
				}
			}
			if (mach) {
				this.pushLayers(entries, mach.layers, "machine");
			}
		}
		return entries;
	}

	/**
	 * Flat user dictionary files (global, then workspace).
	 *
	 * @returns merged user-file entries
	 */
	private buildUserFileEntries(): CodeEntry[] {
		const entries: CodeEntry[] = [];
		const globalLocations = new Map<string, CodeLocation>();
		this.pushRaw(
			entries,
			loadCodeFile(this.globalDictionaryPath(), globalLocations),
			"user-global",
			this.globalDictionaryPath(),
			globalLocations,
		);
		const wsPath = this.workspaceDictionaryPath();
		if (wsPath !== this.globalDictionaryPath()) {
			const wsLocations = new Map<string, CodeLocation>();
			this.pushRaw(entries, loadCodeFile(wsPath, wsLocations), "user-workspace", wsPath, wsLocations);
		}
		return entries;
	}

	/**
	 * The active editor's document when it is a g-code file.
	 *
	 * @returns active g-code document, or undefined
	 */
	private activeGcodeDocument(): vscode.TextDocument | undefined {
		const doc = vscode.window.activeTextEditor?.document;
		return doc?.languageId === "gcode" ? doc : undefined;
	}

	/**
	 * Parses `(G1: description)` / `(M3=description)` style inline comments.
	 *
	 * @param text full document text to scan
	 * @returns entries with source "inline"
	 */
	private parseInlineComments(text: string): CodeEntry[] {
		const entries: CodeEntry[] = [];
		const regex = /\(\s*[A-Za-z]\d+(?:\.\d+)?\s*[:=]\s*[^)]*\)/g;
		let match: RegExpExecArray | null;
		while ((match = regex.exec(text)) !== null) {
			const inner = match[0].slice(1, -1).trim();
			const sep = inner.search(/[:=]/);
			if (sep < 0) {
				continue;
			}
			const code = normalizeCode(inner.slice(0, sep).trim());
			const description = inner.slice(sep + 1).trim();
			if (code && description) {
				entries.push({ code, description, source: "inline", origin: "Inline comment" });
			}
		}
		return entries;
	}
}

/** "none" | "manufacturer:<id>" | "machine:<id>" -> ProfileRef */
export function parseProfileRef(value: string | undefined): ProfileRef {
	if (!value || value === "none") {
		return { kind: "none" };
	}
	const idx = value.indexOf(":");
	if (idx > 0) {
		const kind = value.slice(0, idx);
		const id = value.slice(idx + 1);
		if (kind === "manufacturer" || kind === "machine") {
			return { kind, id };
		}
	}
	return { kind: "none" };
}

/** Uppercases and strips leading zeros in the numeric part: "g01" -> "G1", "G10" -> "G10". */
export function normalizeCode(code: string): string {
	const m = /^\s*([A-Za-z])(\d+(?:\.\d+)?)\s*$/.exec(code);
	if (!m) {
		return code.trim().toUpperCase();
	}
	const [, letter, num] = m;
	const [intPart, decPart] = num.split(".");
	const normalizedInt = String(parseInt(intPart, 10));
	return decPart !== undefined
		? `${letter.toUpperCase()}${normalizedInt}.${decPart}`
		: `${letter.toUpperCase()}${normalizedInt}`;
}
