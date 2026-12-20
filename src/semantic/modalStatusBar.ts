import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ModalState, ModalTracker, trackDocument } from "./modalModel";

interface CachedTracker {
	version: number;
	tracker: ModalTracker;
}

const REBUILD_DEBOUNCE_MS = 300;

/**
 * Status bar item showing the best-effort modal state at the cursor
 * (motion mode, units, positioning, work offset, feed rate). Clicking it
 * runs `gcode.showProgramState` for the full state detail.
 */
export class ModalStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly trackers = new Map<string, CachedTracker>();
	private rebuildTimer: NodeJS.Timeout | undefined;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly dictionary: DictionaryService) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
		this.item.command = "gcode.showProgramState";
		this.item.tooltip = "G-code program state at cursor (best-effort)";
		this.item.hide();

		this.disposables.push(
			vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
			vscode.window.onDidChangeTextEditorSelection(() => this.refresh()),
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.document.languageId === "gcode") {
					this.scheduleRebuild(e.document);
				}
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.trackers.delete(doc.uri.toString());
			}),
		);
		this.refresh();
	}

	dispose(): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.item.dispose();
		this.disposables.forEach((d) => d.dispose());
	}

	/** Modal state at the cursor of the active g-code document. */
	activeState(): { state: ModalState; line: number } | undefined {
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode") {
			return undefined;
		}
		const tracker = this.trackerFor(doc);
		if (!tracker) {
			return undefined;
		}
		const line = editor.selection.active.line;
		return { state: tracker.stateAtLine(line), line };
	}

	private trackerFor(doc: vscode.TextDocument): ModalTracker | undefined {
		const key = doc.uri.toString();
		const cached = this.trackers.get(key);
		if (cached && cached.version === doc.version) {
			return cached.tracker;
		}
		const tracker = trackDocument(doc.getText(), maskCommentsAndStrings, (code) =>
			this.dictionary.modalCodeInfo(code, doc),
		);
		this.trackers.set(key, { version: doc.version, tracker });
		return tracker;
	}

	private scheduleRebuild(doc: vscode.TextDocument): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.rebuildTimer = setTimeout(() => {
			this.trackers.delete(doc.uri.toString());
			this.refresh();
		}, REBUILD_DEBOUNCE_MS);
	}

	private refresh(): void {
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode" || doc.uri.scheme !== "file") {
			this.item.hide();
			return;
		}
		const tracker = this.trackerFor(doc);
		if (!tracker) {
			this.item.hide();
			return;
		}
		const state = tracker.stateAtLine(editor.selection.active.line);
		const label = formatStateShort(state);
		if (!label) {
			this.item.hide();
			return;
		}
		this.item.text = `$(pulse) ${label}`;
		this.item.tooltip = stateTooltip(editor.selection.active.line, state);
		this.item.show();
	}
}

/**
 * Rich hover bubble shown above the status bar item: the full program
 * state at the cursor as a markdown list. Updates on every cursor move.
 */
function stateTooltip(line: number, s: ModalState): vscode.MarkdownString {
	const md = new vscode.MarkdownString(`**G-code program state** — line ${line + 1}\n\n`);
	for (const [k, v] of stateDetailRows(s)) {
		md.appendMarkdown(`- **${k}:** ${v}\n`);
	}
	md.appendMarkdown(
		"\n_Best-effort — subprograms are not followed and macro expressions are not evaluated._",
	);
	return md;
}

function formatStateShort(s: ModalState): string {
	const parts: string[] = [];
	if (s.motion) {
		parts.push(s.motion);
	}
	if (s.distanceMode) {
		parts.push(s.distanceMode === "absolute" ? "Abs" : "Inc");
	}
	if (s.units) {
		parts.push(s.units);
	}
	if (s.wcs) {
		parts.push(s.wcs);
	}
	if (s.feedRate !== undefined) {
		parts.push(`F${formatNum(s.feedRate)}`);
	}
	if (s.cannedCycle) {
		parts.push(s.cannedCycle);
	}
	return parts.join(" · ");
}

function formatNum(n: number): string {
	return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(4)));
}

/**
 * All tracked settings as `[label, display value]` pairs, for the
 * "show program state" quick pick.
 */
export function stateDetailRows(s: ModalState): [string, string][] {
	return [
		["Active modal codes", s.activeCodes?.length ? s.activeCodes.join(" · ") : "—"],
		["Motion mode", s.motion ?? "— (none / cancelled)"],
		["Positioning", s.distanceMode ?? "—"],
		["Units", s.units ?? "—"],
		["Plane", s.plane ?? "—"],
		["Work offset", s.wcs ?? "—"],
		["Feed mode", s.feedMode ?? "—"],
		["Feed rate", s.feedRate !== undefined ? String(s.feedRate) : "—"],
		["Spindle", s.spindle ?? "—"],
		["Spindle speed", s.spindleSpeed !== undefined ? String(s.spindleSpeed) : "—"],
		["Cutter compensation", s.cutterComp ?? "—"],
		["Canned cycle", s.cannedCycle ?? "— (none)"],
		["Cycle return", s.cannedReturn ?? "—"],
		["Tool", s.tool !== undefined ? String(s.tool) : "—"],
	];
}
