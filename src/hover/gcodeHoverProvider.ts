import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";

export class GcodeHoverProvider implements vscode.HoverProvider {
	constructor(private readonly dictionary: DictionaryService) {}

	provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Hover> {
		const range = document.getWordRangeAtPosition(position, /[GMTgmt]\d*(\.\d+)?/);
		if (!range) {
			return undefined;
		}
		const code = normalizeCode(document.getText(range));
		const entry = this.dictionary.lookup(code);
		if (!entry) {
			return undefined;
		}
		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${entry.code}** — ${entry.description}\n\n`);
		md.appendMarkdown(`*Source: ${entry.origin}*`);
		return new vscode.Hover(md);
	}
}
