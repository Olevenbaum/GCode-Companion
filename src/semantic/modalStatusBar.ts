import * as vscode from "vscode";
import { ModalState } from "./modalModel";
import { ModalTrackerCache } from "./modalTrackers";

/**
 * Status bar item showing the best-effort modal state at the cursor
 * (motion mode, units, positioning, work offset, feed rate). Hovering it
 * shows the full state bubble; clicking runs `gcode.showProgramState`
 * for the output-panel detail.
 */
export class ModalStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly cache: ModalTrackerCache) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
		this.item.command = "gcode.showProgramState";
		this.item.tooltip = "G-code program state at cursor (best-effort)";
		this.item.hide();

		this.disposables.push(
			cache.onDidRebuild(() => this.refresh()),
			vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
			vscode.window.onDidChangeTextEditorSelection(() => this.refresh()),
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.document.languageId === "gcode") {
					this.cache.scheduleRebuild(e.document);
				}
			}),
		);
		this.refresh();
	}

	dispose(): void {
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
		const tracker = this.cache.trackerFor(doc);
		if (!tracker) {
			return undefined;
		}
		const line = editor.selection.active.line;
		return { state: tracker.stateAtLine(line), line };
	}

	private refresh(): void {
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode" || doc.uri.scheme !== "file") {
			this.item.hide();
			return;
		}
		const tracker = this.cache.trackerFor(doc);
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
 * All tracked settings as `[label, display value]` pairs, shared by the
 * status-bar hover bubble, the output panel and the Program State view.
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
