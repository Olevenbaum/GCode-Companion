/**
 * Status-bar presentation and stat-row resolution for the best-effort
 * modal state: the {@linkcode ModalStatusBarItem} itself plus the
 * {@linkcode STATE_STATS} catalog consumed by the Program State view and
 * `gcode.showProgramState`.
 */
import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ModalState } from "./modalModel";
import { ModalTrackerCache } from "./modalTrackers";

/**
 * Status bar item showing the best-effort modal state at the cursor
 * (motion mode, units, positioning, work offset, feed rate). Only visible
 * in G-code files; clicking runs `gcode.showProgramState` for the
 * output-panel detail — the full breakdown lives in the Program State
 * sidebar view.
 */
export class ModalStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly disposables: vscode.Disposable[] = [];

	/**
	 * @param cache shared tracker cache supplying modal state per document
	 */
	constructor(private readonly cache: ModalTrackerCache) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
		this.item.command = "gcode.showProgramState";
		this.item.tooltip = "Program state at cursor (best-effort)";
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

	/**
	 * Disposes the status bar item and event subscriptions.
	 */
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

	/**
	 * Recomputes the status bar text from the cursor's modal state.
	 * When the active editor isn't a g-code file (webview, browser,
	 * output, …) the last computed state is kept instead of hiding —
	 * the item only hides when there is genuinely nothing to show.
	 */
	private refresh(): void {
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode" || doc.uri.scheme !== "file") {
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
		this.item.show();
	}
}

/**
 * Compact one-line summary of a modal state for the status bar.
 *
 * @param s modal state snapshot
 * @returns e.g. "G1 · Abs · mm · G54 · F500", or "" when empty
 */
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

/**
 * Formats a numeric state value, dropping trailing zeros.
 *
 * @param n raw value
 * @returns display string
 */
function formatNum(n: number): string {
	return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(4)));
}

/** One tracked program-state setting with a stable id (usable in profiles). */
export interface StateStat {
	id: string;
	label: string;
	/** resolved display value; undefined when the setting is not active */
	get(s: ModalState): string | undefined;
	/** text shown for unset values (default "—") */
	unsetText?: string;
}

/** All tracked settings, in display order. Ids are used by profile hiddenStats. */
export const STATE_STATS: StateStat[] = [
	{
		id: "activeCodes",
		label: "Active modal codes",
		get: (s) => (s.activeCodes?.length ? s.activeCodes.join(" · ") : undefined),
	},
	{ id: "motion", label: "Motion mode", get: (s) => s.motion, unsetText: "— (none / cancelled)" },
	{ id: "positioning", label: "Positioning", get: (s) => s.distanceMode },
	{ id: "units", label: "Units", get: (s) => s.units },
	{ id: "plane", label: "Plane", get: (s) => s.plane },
	{ id: "wcs", label: "Work offset", get: (s) => s.wcs },
	{ id: "feedMode", label: "Feed mode", get: (s) => s.feedMode },
	{
		id: "feedRate",
		label: "Feed rate",
		get: (s) => (s.feedRate !== undefined ? String(s.feedRate) : undefined),
	},
	{ id: "spindle", label: "Spindle", get: (s) => s.spindle },
	{
		id: "spindleSpeed",
		label: "Spindle speed",
		get: (s) => (s.spindleSpeed !== undefined ? String(s.spindleSpeed) : undefined),
	},
	{ id: "cutterComp", label: "Cutter compensation", get: (s) => s.cutterComp },
	{ id: "coordinateRotation", label: "Coordinate rotation", get: (s) => s.coordinateRotation },
	{ id: "cannedCycle", label: "Canned cycle", get: (s) => s.cannedCycle, unsetText: "— (none)" },
	{ id: "cannedReturn", label: "Cycle return", get: (s) => s.cannedReturn },
	{ id: "tool", label: "Tool", get: (s) => (s.tool !== undefined ? String(s.tool) : undefined) },
];

/** A resolved stat row ready for display. */
export interface StateStatRow {
	id: string;
	label: string;
	text: string;
	/** false when the underlying setting has no value ("—" rows) */
	isSet: boolean;
}

/** Resolves every tracked setting against a state snapshot. */
export function stateStats(s: ModalState): StateStatRow[] {
	return STATE_STATS.map((st) => {
		const v = st.get(s);
		return { id: st.id, label: st.label, text: v ?? st.unsetText ?? "—", isSet: v !== undefined };
	});
}

/**
 * User- and profile-driven visibility settings for program-state stats.
 */
export interface ProgramStateFilters {
	/** stat ids hidden for the document's profile (machine.json/manufacturer.json) */
	hiddenStats: ReadonlySet<string>;
	/** gcode.programState.hideUnsetStats */
	hideUnset: boolean;
	/** gcode.programState.showMotionCodes — motion codes are modal but read as one-line codes */
	showMotionCodes: boolean;
}

/** Resolves the user's stat-visibility settings for a document's profile. */
export function programStateFilters(service: DictionaryService, doc?: vscode.TextDocument): ProgramStateFilters {
	const cfg = vscode.workspace.getConfiguration("gcode");
	return {
		hiddenStats: new Set(service.profileHiddenStats(doc)),
		hideUnset: cfg.get<boolean>("programState.hideUnsetStats", false),
		showMotionCodes: cfg.get<boolean>("programState.showMotionCodes", false),
	};
}

/** State stat rows after applying profile exclusions and the unset filter. */
export function visibleStateStats(s: ModalState, filters: ProgramStateFilters): StateStatRow[] {
	return stateStats(s).filter((r) => !filters.hiddenStats.has(r.id) && (!filters.hideUnset || r.isSet));
}
