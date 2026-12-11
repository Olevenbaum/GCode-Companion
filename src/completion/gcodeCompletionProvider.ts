import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry, CodeVariant } from "../dictionary/types";

export const TRIGGER_CHARACTERS = ["G", "M", "T", "g", "m", "t", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * A G/M/T code followed by whitespace and optional parameter assignments,
 * anchored at the end of the typed prefix. The whitespace requirement keeps
 * plain code completion working while the code word is still being typed.
 */
const PARAM_VALUE = "(?:#\\d[\\d.]*|[0-9.]*)";
const PARAM_CONTEXT = new RegExp(
	`(?<![A-Za-z0-9.])([GMTgmt]\\d+(?:\\.\\d+)?)[ \\t]+((?:[A-FH-LN-SU-Z][ \\t]*[-+]?${PARAM_VALUE}[ \\t]*)*)$`,
);
const PARAM_TOKEN = new RegExp(`([A-FH-LN-SU-Z])[ \\t]*[-+]?${PARAM_VALUE}`, "g");

export class GcodeCompletionProvider implements vscode.CompletionItemProvider {
	constructor(private readonly dictionary: DictionaryService) {}

	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
		context: vscode.CompletionContext,
	): vscode.ProviderResult<vscode.CompletionItem[]> {
		const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

		// Parameter context: cursor sits after "G68.2 ..." on the same line
		const paramItems = this.parameterCompletions(linePrefix);
		if (paramItems) {
			return paramItems;
		}

		// Code context: completing the G/M/T word itself
		const wordRange = document.getWordRangeAtPosition(position, /[GMTgmt]\d*(\.\d*)?/);
		if (!wordRange) {
			return undefined;
		}
		// Normalize so G01/G001/G1 all match the same entries (leading zeros ignored)
		const raw = document.getText(wordRange).toUpperCase().replace(/\.$/, "");
		const prefix = normalizeCode(raw);
		if (!/^[GMT]/.test(prefix)) {
			return undefined;
		}
		// Preserve the user's zero-padding: "G01" suggests "G01", "G001" -> "G001"
		const digits = /^[GMT](\d*)/.exec(raw)?.[1] ?? "";
		const padWidth = digits.length;

		const items: vscode.CompletionItem[] = [];
		for (const entry of this.dictionary.entries()) {
			if (entry.code.startsWith(prefix)) {
				items.push(this.toCompletionItem(entry, padWidth));
			}
		}
		return items;
	}

	/**
	 * Returns parameter/variant completions when the cursor is inside a code's
	 * parameter list, or undefined when not in that context. Returns an empty
	 * array to suppress other completions when the code has no parameter docs.
	 */
	private parameterCompletions(linePrefix: string): vscode.CompletionItem[] | undefined {
		// Don't offer parameters inside comments
		if (linePrefix.includes(";") || (linePrefix.split("(").length > linePrefix.split(")").length)) {
			return undefined;
		}
		const ctx = PARAM_CONTEXT.exec(linePrefix);
		if (!ctx) {
			return undefined;
		}
		const code = normalizeCode(ctx[1]);
		const entry = this.dictionary.lookup(code);
		if (!entry || (!entry.parameters && !entry.variants?.length)) {
			return [];
		}

		// Split the typed parameter tail into letter -> hasValue pairs
		const tail = ctx[2] ?? "";
		const used = new Set<string>();
		let typedLetter: string | undefined;
		let sawValue = false;
		for (const m of tail.matchAll(PARAM_TOKEN)) {
			const letter = m[1].toUpperCase();
			const hasValue = /[0-9]/.test(m[0].slice(1));
			if (hasValue) {
				used.add(letter);
				sawValue = true;
			} else {
				// bare letter at the end = the one currently being typed
				typedLetter = letter;
			}
		}

		const items: vscode.CompletionItem[] = [];

		// Usage variants are only offered before any parameter value was typed
		if (!sawValue) {
			for (const [i, variant] of (entry.variants ?? []).entries()) {
				items.push(this.variantItem(entry, variant, i));
			}
		}

		for (const [letter, doc] of Object.entries(entry.parameters ?? {})) {
			if (used.has(letter)) {
				continue;
			}
			const item = new vscode.CompletionItem(letter, vscode.CompletionItemKind.Field);
			item.detail = `Parameter for ${entry.code}`;
			item.documentation = this.paramDocs(entry, letter, doc);
			item.insertText = letter;
			item.filterText = letter;
			item.sortText = `0-${letter}`;
			// Pre-select the just-typed letter so accepting replaces it cleanly
			if (typedLetter === letter) {
				item.preselect = true;
			}
			items.push(item);
		}
		return items;
	}

	private paramDocs(entry: CodeEntry, letter: string, doc: string): vscode.MarkdownString {
		return new vscode.MarkdownString(
			`**${letter}** — ${doc}\n\n*${entry.code} — ${entry.description}*`,
		);
	}

	private variantItem(entry: CodeEntry, variant: CodeVariant, index: number): vscode.CompletionItem {
		const label = variant.label ?? `Usage ${index + 1}`;
		const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Snippet);
		item.detail = variant.parameters ? `Parameters: ${variant.parameters.split("").join(" ")}` : entry.description;
		const md = new vscode.MarkdownString(`**${entry.code}** — ${entry.description}\n\n`);
		if (variant.label) {
			md.appendMarkdown(`*${variant.label}*\n\n`);
		}
		if (variant.parameters) {
			const docs = [...variant.parameters]
				.map((l) => {
					const d = entry.parameters?.[l];
					return d ? `- **${l}** — ${d}` : `- **${l}**`;
				})
				.join("\n");
			md.appendMarkdown(`${docs}\n\n`);
		}
		md.appendMarkdown(`*Source: ${entry.origin}*`);
		item.documentation = md;
		item.insertText = new vscode.SnippetString(
			variant.snippet ?? this.defaultSnippet(variant.parameters ?? ""),
		);
		item.filterText = `${entry.code} ${label}`;
		item.sortText = `0-variant-${index}`;
		return item;
	}

	/** Builds "X${1:0} Y${2:0} ..." style snippet from a parameter letter string. */
	private defaultSnippet(parameters: string): string {
		return [...parameters]
			.map((l, i) => `${l}\${${i + 1}:0}`)
			.join(" ");
	}

	/** Pads the integer part of a code to the user's digit count: G1 -> G01 at width 2. */
	private padCode(code: string, width: number): string {
		const m = /^([GMT])(\d+)(\.\d+)?$/.exec(code);
		if (!m || width <= m[2].length) {
			return code;
		}
		return `${m[1]}${m[2].padStart(width, "0")}${m[3] ?? ""}`;
	}

	private toCompletionItem(entry: CodeEntry, padWidth: number): vscode.CompletionItem {
		const display = this.padCode(entry.code, padWidth);
		const item = new vscode.CompletionItem(display, vscode.CompletionItemKind.Keyword);
		item.detail = entry.description;
		item.documentation = new vscode.MarkdownString(
			`**${entry.code}** — ${entry.description}\n\n*Source: ${entry.origin}*`,
		);
		item.sortText = `${entry.code[0] === "G" ? "1" : entry.code[0] === "M" ? "2" : "3"}-${entry.code}`;
		item.filterText = display;
		return item;
	}
}
