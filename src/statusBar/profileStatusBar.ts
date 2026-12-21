import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { escapeMarkdown } from "../markdown";
import { showProfileScopePicker } from "./profilePicker";

const SCOPE_LABELS = {
	file: "file",
	workspace: "workspace",
	global: "global",
} as const;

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
		this.item.tooltip = new vscode.MarkdownString(
			`**Machine Profile**\n\n` +
				`| Profile | Scope |\n` +
				`| --- | --- |\n` +
				`| ${escapeMarkdown(label)} | ${SCOPE_LABELS[scope]} |\n\n` +
				`Click to choose where the profile applies ` +
				`(this file, this workspace, or the global default).`,
		);
		this.item.show();
	}

	dispose(): void {
		this.item.dispose();
		this.subscriptions.forEach((s) => s.dispose());
	}
}
