/**
 * Editor-area webview placement: detects tab groups that contain only
 * webview tabs and moves a freshly created panel into them, so opening
 * another dictionary/profile/editor stacks tabs instead of splitting the
 * editor area further.
 */
import * as vscode from "vscode";

/**
 * View types of the webview panels this extension opens as editors.
 * Used to recognize our own tabs inside {@linkcode vscode.TabGroup}s.
 */
const OWN_VIEW_TYPES = new Set(["gcodeDictionary", "gcodeProfile", "gcodeDictionaryEditor"]);

/**
 * Creates a webview panel with this extension's standard editor-area
 * options and kicks off {@linkcode mergePanelIntoWebviewGroup} so the
 * panel stacks into an existing webview-only tab group when possible.
 *
 * @param viewType unique view type identifying the panel
 * @param title initial panel/editor title
 * @returns the created {@linkcode vscode.WebviewPanel}
 */
export function createPanel(viewType: string, title: string): vscode.WebviewPanel {
	const panel = vscode.window.createWebviewPanel(viewType, title, vscode.ViewColumn.Beside, {
		enableScripts: true,
	});
	void mergePanelIntoWebviewGroup(panel);
	return panel;
}

/**
 * Whether a tab's input is a webview panel.
 *
 * @param tab tab to inspect
 * @returns true when the tab hosts a webview
 */
function isWebviewTab(tab: vscode.Tab): boolean {
	return tab.input instanceof vscode.TabInputWebview;
}

/**
 * Whether a tab is one of this extension's own webview panels.
 *
 * @param tab tab to inspect
 * @returns true for tabs whose {@linkcode vscode.TabInputWebview.viewType} is ours
 */
function isOwnWebviewTab(tab: vscode.Tab): tab is vscode.Tab & { input: vscode.TabInputWebview } {
	return isWebviewTab(tab) && OWN_VIEW_TYPES.has((tab.input as vscode.TabInputWebview).viewType);
}

/**
 * Groups whose tabs are all webviews and that host at least one of this
 * extension's panels — the merge targets for new webview panels. Groups
 * containing only foreign webviews are ignored so unrelated extensions'
 * panels are not mixed into ours.
 *
 * @returns candidate {@linkcode vscode.TabGroup}s in visual order
 */
function webviewGroups(): vscode.TabGroup[] {
	return vscode.window.tabGroups.all.filter(
		(group) => group.tabs.length > 0 && group.tabs.every(isWebviewTab) && group.tabs.some(isOwnWebviewTab),
	);
}

/**
 * Finds the group currently containing the tab for `viewType`.
 *
 * @param viewType {@linkcode vscode.WebviewPanel.viewType} to look up
 * @returns the containing group, or undefined while the tab is unregistered
 */
function groupOf(viewType: string): vscode.TabGroup | undefined {
	return vscode.window.tabGroups.all.find((group) =>
		group.tabs.some((tab) => isOwnWebviewTab(tab) && tab.input.viewType === viewType),
	);
}

/**
 * Index of the group containing `viewType` within `groups`.
 *
 * @param groups ordered group list
 * @param viewType view type identifying the group
 * @returns index, or -1 when absent
 */
function groupIndex(groups: readonly vscode.TabGroup[], viewType: string): number {
	return groups.findIndex((group) =>
		group.tabs.some((tab) => isOwnWebviewTab(tab) && tab.input.viewType === viewType),
	);
}

/**
 * Delays for `ms` milliseconds — lets the new panel's tab register with
 * the tab-group model and paces group-move commands.
 *
 * @param ms delay in milliseconds
 */
function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Moves `panel` into an existing group that holds only webview tabs when
 * one is available, so successive dictionary/profile/editor panels stack
 * as tabs in a single group. The panel's own freshly created group is
 * never a merge target; when several candidates exist the first in
 * visual order wins. Aborts silently when the user focuses something
 * else mid-move or no candidate exists.
 *
 * @param panel freshly created {@linkcode vscode.WebviewPanel}
 */
export async function mergePanelIntoWebviewGroup(panel: vscode.WebviewPanel): Promise<void> {
	const viewType = panel.viewType;
	for (let attempt = 0; attempt < 20; attempt++) {
		await delay(75);
		if (!panel.active) {
			return;
		}
		if (!groupOf(viewType)) {
			continue;
		}
		const target = webviewGroups().find(
			(group) => !group.tabs.some((tab) => isOwnWebviewTab(tab) && tab.input.viewType === viewType),
		);
		if (!target) {
			return;
		}
		const anchor = target.tabs
			.map((tab) => (isOwnWebviewTab(tab) ? tab.input.viewType : undefined))
			.find((v): v is string => v !== undefined);
		if (!anchor) {
			return;
		}
		const all = vscode.window.tabGroups.all;
		const currentIndex = groupIndex(all, viewType);
		const targetIndex = groupIndex(all, anchor);
		if (currentIndex < 0 || targetIndex < 0 || currentIndex === targetIndex) {
			return;
		}
		const command =
			targetIndex < currentIndex
				? "workbench.action.moveEditorToPreviousGroup"
				: "workbench.action.moveEditorToNextGroup";
		try {
			await vscode.commands.executeCommand(command);
		} catch {
			return;
		}
	}
}
