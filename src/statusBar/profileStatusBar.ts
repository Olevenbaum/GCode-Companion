import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { showProfilePicker } from "./profilePicker";

const SCOPE_LABELS = {
	file: "this file",
	workspace: "this workspace",
	global: "global default",
} as const;

export class ProfileStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly subscriptions: vscode.Disposable[] = [];

	constructor(private readonly service: DictionaryService) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
		this.item.command = "gcode.selectProfile";
		this.item.show();
		this.update();
		this.subscriptions.push(
			service.onDidChange(() => this.update()),
			vscode.window.onDidChangeActiveTextEditor(() => this.update()),
		);
	}

	private update(): void {
		const doc = vscode.window.activeTextEditor?.document;
		const gcodeDoc = doc?.languageId === "gcode" ? doc : undefined;
		const { label, scope } = this.service.activeProfile(gcodeDoc);
		const scopeText = scope === "global" ? "" : ` (${SCOPE_LABELS[scope]})`;
		this.item.text = `$(tools) Companion: ${label}${scopeText}`;
		this.item.tooltip = new vscode.MarkdownString(
			`**G-Code Companion machine profile**\n\n` +
				`Active: ${label} *(${SCOPE_LABELS[scope]})*\n\n` +
				`Click to choose a profile for this workspace. ` +
				`Use "G-Code Companion: Select File Profile" for a per-file override.`,
		);
	}

	dispose(): void {
		this.item.dispose();
		this.subscriptions.forEach((s) => s.dispose());
	}
}
