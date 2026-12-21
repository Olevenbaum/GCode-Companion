import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { showProfileScopePicker } from "./profilePicker";

const SCOPE_LABELS = {
	file: "file",
	workspace: "workspace",
	global: "global",
} as const;

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Status bar item showing the active machine profile and its scope (file/workspace/global). */
export class ProfileStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly subscriptions: vscode.Disposable[] = [];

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

	private update(): void {
		const doc = vscode.window.activeTextEditor?.document;
		if (!doc || doc.languageId !== "gcode") {
			this.item.hide();
			return;
		}
		const { label, scope } = this.service.activeProfile(doc);
		const scopeText = scope === "global" ? "" : ` (${SCOPE_LABELS[scope]})`;
		this.item.text = `$(library) Profile: ${label}${scopeText}`;
		// Markdown tables size to their content, so a plain | table | can never
		// stretch; an HTML table with width:100% fills the hover box instead.
		const md = new vscode.MarkdownString(
			`**Machine Profile**\n\n` +
				`<table style="width:100%; border-collapse:collapse">` +
				`<tr><th align="left" style="padding:0 12px 2px 0">Profile</th>` +
				`<th align="left" style="padding:0 0 2px 0">Scope</th></tr>` +
				`<tr><td style="padding:0 12px 0 0">${escapeHtml(label)}</td>` +
				`<td>${SCOPE_LABELS[scope]}</td></tr>` +
				`</table>\n\n` +
				`Click to choose where the profile applies ` +
				`(this file, this workspace, or the global default).`,
		);
		md.supportHtml = true;
		this.item.tooltip = md;
		this.item.show();
	}

	dispose(): void {
		this.item.dispose();
		this.subscriptions.forEach((s) => s.dispose());
	}
}
