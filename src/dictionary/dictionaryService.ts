import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { CodeLocation, loadCodeFile, loadCodeFiles, parseCodeSpec, RawDictionary } from "./loader";
import { CodeEntry, EntrySource, MachineProfile, ManufacturerProfile, Profile, ProfileFormat, ProfileRef } from "./types";

const PROFILE_STATE_KEY = "gcode.profile";
const META_FILES = ["manufacturer.json", "machine.json"];

/** Where a profile's codes come from, in increasing precedence. */
type LayerSource = "bundled" | "user-global" | "user-workspace";

interface ProfileLayer {
	source: LayerSource;
	/** display origin, e.g. "Marlin firmware" or "Custom (workspace)" */
	origin: string;
	/** profile directory containing the codes file (only for profile layers) */
	dir?: string;
	codes: RawDictionary;
	/** code key -> file/line, for clickable "Source" links on hover */
	locations?: Map<string, CodeLocation>;
}

interface ProfileEntry {
	profile: Profile;
	/** code layers in precedence order: bundled < user-global < user-workspace */
	layers: ProfileLayer[];
}

interface DictionaryRegistry {
	manufacturers: ProfileEntry[];
	machines: ProfileEntry[];
	generalLayers: ProfileLayer[];
}

export class DictionaryService implements vscode.Disposable {
	private readonly context: vscode.ExtensionContext;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.onDidChangeEmitter.event;

	private registry: DictionaryRegistry;
	private generalCache: CodeEntry[] | undefined;
	private userFileCache: CodeEntry[] | undefined;
	private readonly profileCache = new Map<string, CodeEntry[]>();
	private inlineEntries: CodeEntry[] = [];
	private inlineDocUri: string | undefined;
	/** per-file profile overrides + workspace profile, cached from .vscode/gcode.json */
	private fileProfileData: { workspace?: string; profiles: Record<string, string> } | undefined;

	constructor(context: vscode.ExtensionContext) {
		this.context = context;
		this.registry = this.scanAll();

		// Make sure the watched dictionary directories exist so file watchers work
		fs.mkdirSync(this.globalProfileRoot(), { recursive: true });
		const wsRoot = vscode.workspace.workspaceFolders?.[0];
		if (wsRoot) {
			fs.mkdirSync(this.workspaceProfileRoot(), { recursive: true });
		}

		// Reload everything when relevant settings change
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

		// Watch the flat user dictionary files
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

		// Watch user profile directories (any *.json added/changed/removed)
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

		// Keep per-file profile mappings in .vscode/gcode.json in sync with renames/deletes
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

		// Parse inline (G1: description) comments from g-code documents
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

	dispose(): void {
		this.onDidChangeEmitter.dispose();
		this.disposables.forEach((d) => d.dispose());
	}

	// ------------------------------------------------------------------
	// Public API
	// ------------------------------------------------------------------

	manufacturers(): ManufacturerProfile[] {
		return this.registry.manufacturers.map((e) => e.profile as ManufacturerProfile);
	}

	machines(): MachineProfile[] {
		return this.registry.machines.map((e) => e.profile as MachineProfile);
	}

	/** The profile explicitly chosen for this workspace, or undefined to inherit the global default. */
	workspaceProfile(): ProfileRef | undefined {
		const raw = this.loadFileProfileData().workspace;
		if (raw !== undefined) {
			return parseProfileRef(raw);
		}
		// Legacy fallback: profiles chosen before gcode.json stored the workspace key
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
	 */
	profileFormat(doc?: vscode.TextDocument): ProfileFormat {
		const { ref } = this.activeProfile(doc ?? this.activeGcodeDocument());
		if (ref.kind === "manufacturer") {
			return this.findProfile("manufacturer", ref.id!)?.profile.format ?? {};
		}
		if (ref.kind === "machine") {
			const mach = this.findProfile("machine", ref.id!);
			const mfrId = (mach?.profile as MachineProfile | undefined)?.manufacturer;
			const mfrFormat = mfrId
				? this.findProfile("manufacturer", mfrId)?.profile.format
				: undefined;
			return { ...mfrFormat, ...mach?.profile.format };
		}
		return {};
	}

	/**
	 * Program-state stat ids hidden for the active profile. Machine
	 * profiles union their own list with their manufacturer's.
	 */
	profileHiddenStats(doc?: vscode.TextDocument): string[] {
		const { ref } = this.activeProfile(doc ?? this.activeGcodeDocument());
		if (ref.kind === "manufacturer") {
			return this.findProfile("manufacturer", ref.id!)?.profile.hiddenStats ?? [];
		}
		if (ref.kind === "machine") {
			const mach = this.findProfile("machine", ref.id!);
			const mfrId = (mach?.profile as MachineProfile | undefined)?.manufacturer;
			const mfrStats = mfrId
				? this.findProfile("manufacturer", mfrId)?.profile.hiddenStats
				: undefined;
			return [...new Set([...(mfrStats ?? []), ...(mach?.profile.hiddenStats ?? [])])];
		}
		return [];
	}

	profileRefString(ref: ProfileRef): string {
		return ref.kind === "none" ? "none" : `${ref.kind}:${ref.id}`;
	}

	/** True if the profile has any user-defined (non-bundled) code layers. */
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

	setWorkspaceProfile(ref: ProfileRef): void {
		// 'none' as an explicit workspace choice is stored as a ref, not removed
		if (this.fileProfilePath()) {
			const data = this.loadFileProfileData();
			data.workspace = this.profileRefString(ref);
			this.saveFileProfiles();
			void this.context.workspaceState.update(PROFILE_STATE_KEY, undefined);
			this.invalidate();
			return;
		}
		// No workspace folder open: fall back to workspace state
		void this.context.workspaceState.update(PROFILE_STATE_KEY, ref);
		this.refresh();
	}

	async setGlobalProfile(ref: ProfileRef): Promise<void> {
		await vscode.workspace
			.getConfiguration("gcode")
			.update("machineProfile", this.profileRefString(ref), vscode.ConfigurationTarget.Global);
		// onDidChangeConfiguration triggers refresh()
	}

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

	lookup(code: string, doc?: vscode.TextDocument): CodeEntry | undefined {
		const normalized = normalizeCode(code);
		const all = this.entries(doc);
		// later sources win: scan in reverse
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
	modalCodeInfo(
		code: string,
		doc?: vscode.TextDocument,
	): { group?: number; counters?: string[] } | undefined {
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

	globalDictionaryPath(): string {
		const configured = vscode.workspace.getConfiguration("gcode").get<string>("userDictionaryPath", "");
		return configured || path.join(os.homedir(), ".gcode", "dictionary.json");
	}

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

	/** Root directory holding workspace-specific user profiles. */
	workspaceProfileRoot(): string {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		return root ? path.join(root, ".vscode", "gcode") : this.globalProfileRoot();
	}

	// ------------------------------------------------------------------
	// Editable dictionary targets (for the dictionary editor)
	// ------------------------------------------------------------------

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
				continue; // same root already scanned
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

	// ------------------------------------------------------------------
	// Per-file profile overrides (.vscode/gcode.json)
	// ------------------------------------------------------------------

	/** Path of the per-workspace file storing file -> profile mappings. */
	fileProfilePath(): string {
		const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		return root ? path.join(root, ".vscode", "gcode.json") : "";
	}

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

	private loadFileProfiles(): Record<string, string> {
		return this.loadFileProfileData().profiles;
	}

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

	/** Re-read user dictionary files and refresh providers. */
	refresh(): void {
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

	/** Re-scan all dictionaries (bundled + user profiles). */
	rescanAll(): void {
		this.rescan();
	}

	// ------------------------------------------------------------------
	// Internals
	// ------------------------------------------------------------------

	private invalidate(): void {
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

	private refreshFiles(): void {
		// flat user files changed: invalidate; profile registry untouched
		this.userFileCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	private rescan(): void {
		this.registry = this.scanAll();
		this.generalCache = undefined;
		this.userFileCache = undefined;
		this.profileCache.clear();
		this.onDidChangeEmitter.fire();
	}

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

		// general/*.json codes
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
				// a user re-definition of the same machine id may refine the manufacturer link
				(entry.profile as MachineProfile).manufacturer = meta.manufacturer;
			}

			// "format" settings merge across layers; later (user) layers win
			if (meta.format && typeof meta.format === "object") {
				entry.profile.format = { ...entry.profile.format, ...meta.format };
			}
			// "hiddenStats" union across layers (manufacturer + machine + user overrides)
			if (Array.isArray(meta.hiddenStats)) {
				const merged = new Set(entry.profile.hiddenStats ?? []);
				for (const s of meta.hiddenStats) {
					if (typeof s === "string") {
						merged.add(s);
					}
				}
				entry.profile.hiddenStats = [...merged];
			}
			// "source" documentation links accumulate across layers
			const metaSources = Array.isArray(meta.source) ? meta.source : meta.source !== undefined ? [meta.source] : [];
			const cleanSources = metaSources.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim());
			if (cleanSources.length > 0) {
				entry.profile.sources = [...new Set([...(entry.profile.sources ?? []), ...cleanSources])];
			}
			// "verified" is a maintainer badge: only bundled profiles may claim it,
			// so user layers cannot self-verify their own definitions.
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
		this.pushLayers(
			entries,
			entry.layers,
			entry.profile.kind === "manufacturer" ? "manufacturer" : "machine",
		);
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

	private findProfile(kind: "manufacturer" | "machine", id: string): ProfileEntry | undefined {
		const list = kind === "manufacturer" ? this.registry.manufacturers : this.registry.machines;
		return list.find((e) => e.profile.id === id);
	}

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
				const counters = spec.counters
					?.map((c) => normalizeCode(c))
					.filter((c): c is string => !!c);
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

	private pushLayers(entries: CodeEntry[], layers: ProfileLayer[], source: EntrySource): void {
		for (const layer of layers) {
			this.pushRaw(entries, layer.codes, source, layer.origin, layer.locations);
		}
	}

	/** General codes (bundled, then user-global, then user-workspace layers). */
	private buildGeneralEntries(): CodeEntry[] {
		const entries: CodeEntry[] = [];
		this.pushLayers(entries, this.registry.generalLayers, "general");
		return entries;
	}

	/** Manufacturer + machine code layers for one resolved profile. */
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

	/** Flat user dictionary files (global, then workspace). */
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

	private activeGcodeDocument(): vscode.TextDocument | undefined {
		const doc = vscode.window.activeTextEditor?.document;
		return doc?.languageId === "gcode" ? doc : undefined;
	}

	/** Parses `(G1: description)` / `(M3=description)` style inline comments. */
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
