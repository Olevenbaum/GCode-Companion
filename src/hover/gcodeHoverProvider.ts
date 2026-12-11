import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry } from "../dictionary/types";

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
		return new vscode.Hover(this.markdown(entry));
	}

	private markdown(entry: CodeEntry): vscode.MarkdownString {
		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${entry.code}** — ${entry.description}\n\n`);

		if (entry.parameters && Object.keys(entry.parameters).length > 0) {
			md.appendMarkdown("**Parameters**\n\n");
			for (const [letter, doc] of Object.entries(entry.parameters)) {
				md.appendMarkdown(`- **${letter}** — ${doc}\n`);
			}
			md.appendMarkdown("\n");
		}

		if (entry.variants?.length) {
			md.appendMarkdown("**Usage variants**\n\n");
			for (const v of entry.variants) {
				const params = v.parameters ? ` \`${v.parameters.split("").join(" ")}\`` : "";
				md.appendMarkdown(`- ${v.label ?? "Variant"}${params}\n`);
			}
			md.appendMarkdown("\n");
		}

		md.appendMarkdown(`*Source: ${entry.origin}*`);
		return md;
	}
}
