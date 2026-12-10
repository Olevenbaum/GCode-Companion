import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { CodeEntry } from "../dictionary/types";

export const TRIGGER_CHARACTERS = ["G", "M", "T", "g", "m", "t", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

export class GcodeCompletionProvider implements vscode.CompletionItemProvider {
	constructor(private readonly dictionary: DictionaryService) {}

	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
		context: vscode.CompletionContext,
	): vscode.ProviderResult<vscode.CompletionItem[]> {
		// Only offer completions on code tokens (letter + optional digits/dot)
		const wordRange = document.getWordRangeAtPosition(position, /[GMTgmt]\d*(\.\d*)?/);
		if (!wordRange) {
			return undefined;
		}
		const prefix = document.getText(wordRange).toUpperCase().replace(/\.$/, "");
		if (!/^[GMT]/.test(prefix)) {
			return undefined;
		}

		const items: vscode.CompletionItem[] = [];
		for (const entry of this.dictionary.entries()) {
			if (entry.code.startsWith(prefix)) {
				items.push(this.toCompletionItem(entry));
			}
		}
		return items;
	}

	private toCompletionItem(entry: CodeEntry): vscode.CompletionItem {
		const item = new vscode.CompletionItem(entry.code, vscode.CompletionItemKind.Keyword);
		item.detail = entry.description;
		item.documentation = new vscode.MarkdownString(
			`**${entry.code}** — ${entry.description}\n\n*Source: ${entry.origin}*`,
		);
		item.sortText = `${entry.code[0] === "G" ? "1" : entry.code[0] === "M" ? "2" : "3"}-${entry.code}`;
		item.filterText = entry.code;
		return item;
	}
}
