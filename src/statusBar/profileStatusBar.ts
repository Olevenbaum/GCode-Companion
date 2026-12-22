/**
 * Status bar item showing the active machine profile and its scope
 * (file/workspace/global); clicking opens the profile scope picker.
 */
import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { showProfileScopePicker } from "./profilePicker";

/** Short scope labels for status bar text and tooltip. */
const SCOPE_LABELS = {
	file: "file",
	workspace: "workspace",
	global: "global",
} as const;

/**
 * Escapes text for interpolation into the HTML tooltip table.
 *
 * @param text raw label
 * @returns HTML-escaped text
 */
function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Status bar item showing the active machine profile and its scope (file/workspace/global). */
export class ProfileStatusBarItem implements vscode.Disposable {
	private readonly item: vscode.StatusBarItem;
	private readonly subscriptions: vscode.Disposable[] = [];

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
	 * Uses the active g-code document when present (file scope wins);
	 * otherwise falls back to workspace/global resolution so the item
	 * stays visible while webviews, browsers or other editors are
	 * focused.
	 */
	private update(): void {
		const doc = vscode.window.activeTextEditor?.document;
		const gcodeDoc = doc && doc.languageId === "gcode" ? doc : undefined;
		const { label, scope } = this.service.activeProfile(gcodeDoc);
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
