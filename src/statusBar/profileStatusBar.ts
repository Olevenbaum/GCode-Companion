/**
 * Status bar item showing the active machine profile and its scope
 * (file/workspace/global); clicking opens the profile scope picker.
 */
import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { escapeHtml } from "../html";
import { showProfileScopePicker } from "./profilePicker";

/** Short scope labels for status bar text and tooltip. */
const SCOPE_LABELS = {
	file: "file",
	workspace: "workspace",
	global: "global",
} as const;

/** Status bar item showing the active machine profile and its scope (file/workspace/global). */
export class ProfileStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly subscriptions: vscode.Disposable[] = [];
	/** last focused g-code document — file-scoped profiles stay visible on other editors */
	private lastGcodeDoc: vscode.TextDocument | undefined;

	/**
	 * @param service dictionary service supplying the active profile
	 */
	constructor(private readonly service: DictionaryService) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
		this.item.command = "gcode.selectProfileScope";
		this.item.show();
		this.update();
		this.subscriptions.push(
			service.onDidChange(() => this.update()),
			vscode.window.onDidChangeActiveTextEditor(() => this.update()),
		);
	}

	/**
	 * Recomputes the status bar text/tooltip for the effective profile.
	 * Resolution sticks to the last focused g-code document, so a
	 * file-scoped profile stays visible on non-gcode editors and only
	 * changes when another g-code file is selected. With no profile
	 * selected anywhere the item only shows while a g-code file is
	 * focused, as the entry point to pick one.
	 */
	private update(): void {
		const doc = vscode.window.activeTextEditor?.document;
		if (this.lastGcodeDoc?.isClosed) {
			this.lastGcodeDoc = undefined;
		}
		if (doc?.languageId === "gcode") {
			this.lastGcodeDoc = doc;
		}
		const gcodeDoc = doc?.languageId === "gcode" ? doc : this.lastGcodeDoc;
		const { ref, label, scope } = this.service.activeProfile(gcodeDoc);
		if (ref.kind === "none" && doc?.languageId !== "gcode") {
			this.item.hide();
			return;
		}
		const scopeText = scope === "global" ? "" : ` (${SCOPE_LABELS[scope]})`;
		this.item.text = `$(library) Profile: ${label}${scopeText}`;
		const md = new vscode.MarkdownString(
			`**Machine Profile**\n\n` +
				`<table style="width:100%; min-width:32ch; max-width:70ch; border-collapse:collapse">` +
				`<tr><th align="left" style="padding:0 12px 2px 0">Profile</th>` +
				`<th align="left" style="padding:0 0 2px 0">Scope</th></tr>` +
				`<tr><td style="padding:0 12px 0 0">${escapeHtml(label)}</td>` +
				`<td>${SCOPE_LABELS[scope]}</td></tr>` +
				`</table>\n\n` +
				`Choose profile and scope`,
		);
		md.supportHtml = true;
		this.item.tooltip = md;
		this.item.show();
	}

	/**
	 * Disposes the status bar item and subscriptions.
	 */
	dispose(): void {
		this.item.dispose();
		this.subscriptions.forEach((s) => s.dispose());
	}
}
