import * as vscode from "vscode";
import { ModalState } from "../semantic/modalModel";
import { ModalTrackerCache } from "../semantic/modalTrackers";
import { stateDetailRows } from "../semantic/modalStatusBar";

const HEADER_CONTEXT = "gcode.programState.header";

/**
 * "Program State" tree view (Explorer sidebar): a persistent, live view
 * of the best-effort modal state at the cursor — the same data the
 * status bar hover bubble and output panel show.
 */
export class ProgramStateViewProvider
	implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable
{
	private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined>();
	readonly onDidChangeTreeData = this.emitter.event;
	private readonly subscriptions: vscode.Disposable[] = [];

	constructor(private readonly cache: ModalTrackerCache) {
		this.subscriptions.push(
			cache.onDidRebuild(() => this.emitter.fire(undefined)),
			vscode.window.onDidChangeActiveTextEditor(() => this.emitter.fire(undefined)),
			vscode.window.onDidChangeTextEditorSelection(() => this.emitter.fire(undefined)),
		);
	}

	getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
		return item;
	}

	getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
		if (element) {
			return stateRows(element);
		}
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode") {
			return [infoItem("Open a G-code file to see the program state at the cursor.")];
		}
		const tracker = this.cache.trackerFor(doc);
		if (!tracker) {
			return [infoItem("Open a G-code file to see the program state at the cursor.")];
		}
		const line = editor.selection.active.line;
		const header = new vscode.TreeItem(
			`$(symbol-misc) Line ${line + 1}`,
			vscode.TreeItemCollapsibleState.Expanded,
		) as StateHeaderItem;
		header.contextValue = HEADER_CONTEXT;
		header.iconPath = new vscode.ThemeIcon("symbol-misc");
		header.tooltip = "Best-effort modal state after this line";
		header.state = tracker.stateAtLine(line);
		return [header];
	}

	dispose(): void {
		this.emitter.dispose();
		this.subscriptions.forEach((d) => d.dispose());
	}
}

/** Rows under the header item, or a placeholder for non-header elements. */
function stateRows(element: vscode.TreeItem): vscode.TreeItem[] {
	if (element.contextValue !== HEADER_CONTEXT) {
		return [];
	}
	const state = element as StateHeaderItem;
	return stateDetailRows(state.state).map(([label, value]) => {
		const item = new vscode.TreeItem(label);
		item.description = value;
		item.tooltip = `${label}: ${value}`;
		return item;
	});
}

/** TreeItem carrying the ModalState snapshot for its children. */
interface StateHeaderItem extends vscode.TreeItem {
	state: ModalState;
}

function infoItem(text: string): vscode.TreeItem {
	const item = new vscode.TreeItem(`$(info) ${text}`);
	item.iconPath = new vscode.ThemeIcon("info");
	return item;
}
