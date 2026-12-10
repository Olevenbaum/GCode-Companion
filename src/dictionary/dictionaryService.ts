import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { loadCodeFile, loadCodeFiles, describeValue, RawDictionary } from "./loader";
import { CodeEntry, EntrySource, MachineProfile, ManufacturerProfile, Profile, ProfileRef } from "./types";

const PROFILE_STATE_KEY = "gcode.profile";
const META_FILES = ["manufacturer.json", "machine.json"];

interface DictionaryBundle {
	manufacturers: ManufacturerProfile[];
	machines: MachineProfile[];
	/** manufacturer/machine id -> raw code map */
	manufacturerCodes: Map<string, RawDictionary>;
	machineCodes: Map<string, RawDictionary>;
	generalCodes: RawDictionary;
}

export class DictionaryService implements vscode.Disposable {
	private readonly context: vscode.ExtensionContext;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
	readonly onDidChange = this.onDidChangeEmitter.event;

	private bundle: DictionaryBundle;
	private entriesCache: CodeEntry[] | undefined;
	private inlineEntries: CodeEntry[] = [];
	private inlineDocUri: string | undefined;

	constructor(context: vscode.ExtensionContext) {
		this.context = context;
		this.bundle = this.scanBundledDictionaries();

		// Make sure the watched dictionary directories exist so file watchers work
		fs.mkdirSync(path.dirname(this.globalDictionaryPath()), { recursive: true });
		const wsRoot = vscode.workspace.workspaceFolders?.[0];
		if (wsRoot && this.workspaceDictionaryPath().startsWith(wsRoot.uri.fsPath)) {
			fs.mkdirSync(path.dirname(this.workspaceDictionaryPath()), { recursive: true });
		}

		// Reload everything when relevant settings change
		this.disposables.push(
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (
					e.affectsConfiguration("gcode.machineProfile") ||
					e.affectsConfiguration("gcode.userDictionaryPath") ||
					e.affectsConfiguration("gcode.workspaceDictionaryPath")
				) {
					this.refresh();
				}
			}),
		);

		// Watch user dictionary files (fires on create/change/delete)
		this.disposables.push(
			vscode.workspace
				.createFileSystemWatcher(
					new vscode.RelativePattern(
						path.dirname(this.globalDictionaryPath()),
						path.basename(this.globalDictionaryPath()),
					),
				)
				.onDidChange(() => this.refreshInlineSafe(), undefined, this.disposables),
		);
		this.disposables.push(
			vscode.workspace
				.createFileSystemWatcher(
					new vscode.RelativePattern(
						path.dirname(this.workspaceDictionaryPath()),
						path.basename(this.workspaceDictionaryPath()),
					),
				)
				.onDidChange(() => this.refreshInlineSafe(), undefined, this.disposables),
		);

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
		return this.bundle.manufacturers;
	}

	machines(): MachineProfile[] {
		return this.bundle.machines;
	}

	/** The profile explicitly chosen for this workspace, or undefined to inherit the global default. */
	workspaceProfile(): ProfileRef | undefined {
		return this.context.workspaceState.get<ProfileRef>(PROFILE_STATE_KEY);
	}

	/** The global default profile from the `gcode.machineProfile` setting. */
	globalProfile(): ProfileRef {
		return parseProfileRef(vscode.workspace.getConfiguration("gcode").get<string>("machineProfile", "none"));
	}

	/** Effective profile: workspace override if set, otherwise the global default. */
	activeProfile(): { ref: ProfileRef; label: string; overridden: boolean } {
		const ws = this.workspaceProfile();
		const ref = ws ?? this.globalProfile();
		return { ref, label: this.profileLabel(ref), overridden: ws !== undefined };
	}

	profileLabel(ref: ProfileRef): string {
		if (ref.kind === "none") {
			return "General codes only";
		}
		if (ref.kind === "manufacturer") {
			const m = this.bundle.manufacturers.find((p) => p.id === ref.id);
			return m ? m.label : `Unknown manufacturer (${ref.id})`;
		}
		const m = this.bundle.machines.find((p) => p.id === ref.id);
		return m ? m.label : `Unknown machine (${ref.id})`;
	}

	profileRefString(ref: ProfileRef): string {
		return ref.kind === "none" ? "none" : `${ref.kind}:${ref.id}`;
	}

	setWorkspaceProfile(ref: ProfileRef): void {
		// 'none' as an explicit workspace choice is stored as a ref, not removed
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
		void this.context.workspaceState.update(PROFILE_STATE_KEY, undefined);
		this.refresh();
	}

	/** All dictionary entries for the active profile, in merge order. */
	entries(): CodeEntry[] {
		if (!this.entriesCache) {
			this.entriesCache = this.buildEntries();
		}
		return this.entriesCache;
	}

	lookup(code: string): CodeEntry | undefined {
		const normalized = normalizeCode(code);
		const all = this.entries();
		// later sources win: scan in reverse
		for (let i = all.length - 1; i >= 0; i--) {
			if (all[i].code === normalized) {
				return all[i];
			}
		}
		return undefined;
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

	/** Re-read user dictionary files and refresh providers. */
	refresh(): void {
		this.entriesCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	/** Re-scan bundled dictionaries (they are static, but cheap and useful after dev edits). */
	rescanBundled(): void {
		this.bundle = this.scanBundledDictionaries();
		this.entriesCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	// ------------------------------------------------------------------
	// Internals
	// ------------------------------------------------------------------

	private invalidate(): void {
		this.entriesCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	private refreshInlineSafe(): void {
		// user files changed: just invalidate; inline entries untouched
		this.entriesCache = undefined;
		this.onDidChangeEmitter.fire();
	}

	private scanBundledDictionaries(): DictionaryBundle {
		const base = path.join(this.context.extensionPath, "dictionaries");
		const manufacturers: ManufacturerProfile[] = [];
		const machines: MachineProfile[] = [];
		const manufacturerCodes = new Map<string, RawDictionary>();
		const machineCodes = new Map<string, RawDictionary>();

		const mfrDir = path.join(base, "manufacturers");
		if (fs.existsSync(mfrDir)) {
			for (const id of fs.readdirSync(mfrDir)) {
				const dir = path.join(mfrDir, id);
				const metaFile = path.join(dir, "manufacturer.json");
				if (!fs.existsSync(metaFile)) {
					continue;
				}
				try {
					const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
					manufacturers.push({ kind: "manufacturer", id: meta.id ?? id, label: meta.label ?? id });
					manufacturerCodes.set(meta.id ?? id, loadCodeFiles(dir, META_FILES));
				} catch (e) {
					console.warn(`[gcode] Bad manufacturer.json in ${dir}:`, e);
				}
			}
		}

		const machDir = path.join(base, "machines");
		if (fs.existsSync(machDir)) {
			for (const id of fs.readdirSync(machDir)) {
				const dir = path.join(machDir, id);
				const metaFile = path.join(dir, "machine.json");
				if (!fs.existsSync(metaFile)) {
					continue;
				}
				try {
					const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
					machines.push({
						kind: "machine",
						id: meta.id ?? id,
						label: meta.label ?? id,
						manufacturer: meta.manufacturer,
					});
					machineCodes.set(meta.id ?? id, loadCodeFiles(dir, META_FILES));
				} catch (e) {
					console.warn(`[gcode] Bad machine.json in ${dir}:`, e);
				}
			}
		}

		return {
			manufacturers,
			machines,
			manufacturerCodes,
			machineCodes,
			generalCodes: loadCodeFiles(path.join(base, "general")),
		};
	}

	private buildEntries(): CodeEntry[] {
		const entries: CodeEntry[] = [];
		const pushRaw = (raw: RawDictionary, source: EntrySource, origin: string) => {
			for (const [key, value] of Object.entries(raw)) {
				const code = normalizeCode(key);
				const description = describeValue(value);
				if (code && description) {
					entries.push({ code, description, source, origin });
				}
			}
		};

		// 1. General bundled codes
		pushRaw(this.bundle.generalCodes, "general", "General");

		// 2./3. Manufacturer + machine codes for the active profile
		const { ref } = this.activeProfile();
		if (ref.kind === "manufacturer") {
			const m = this.bundle.manufacturers.find((p) => p.id === ref.id);
			pushRaw(this.bundle.manufacturerCodes.get(ref.id!) ?? {}, "manufacturer", m?.label ?? ref.id!);
		} else if (ref.kind === "machine") {
			const mach = this.bundle.machines.find((p) => p.id === ref.id);
			if (mach?.manufacturer) {
				const m = this.bundle.manufacturers.find((p) => p.id === mach.manufacturer);
				pushRaw(
					this.bundle.manufacturerCodes.get(mach.manufacturer) ?? {},
					"manufacturer",
					m?.label ?? mach.manufacturer,
				);
			}
			pushRaw(this.bundle.machineCodes.get(ref.id!) ?? {}, "machine", mach?.label ?? ref.id!);
		}

		// 4./5. User dictionaries
		pushRaw(loadCodeFile(this.globalDictionaryPath()), "user-global", this.globalDictionaryPath());
		const wsPath = this.workspaceDictionaryPath();
		if (wsPath !== this.globalDictionaryPath()) {
			pushRaw(loadCodeFile(wsPath), "user-workspace", wsPath);
		}

		// 6. Inline comments from the active document
		entries.push(...this.inlineEntries);

		return entries;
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
