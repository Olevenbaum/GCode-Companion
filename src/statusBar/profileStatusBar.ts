import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { showProfilePicker } from "./profilePicker";

export class ProfileStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly subscriptions: vscode.Disposable[] = [];

	constructor(private readonly service: DictionaryService) {
		this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
		this.item.command = "gcode.selectProfile";
		this.item.show();
		this.update();
		this.subscriptions.push(service.onDidChange(() => this.update()));
	}

	private update(): void {
		const { label, overridden } = this.service.activeProfile();
		this.item.text = `$(tools) Companion: ${label}`;
		this.item.tooltip = new vscode.MarkdownString(
			`**G-Code Companion machine profile**\n\n` +
				`Active: ${label}${overridden ? " *(workspace override)*" : ""}\n\n` +
				`Click to choose a different profile for this workspace.`,
		);
	}

	dispose(): void {
		this.item.dispose();
		this.subscriptions.forEach((s) => s.dispose());
	}
}
