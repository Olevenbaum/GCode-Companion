import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry, CodeVariant } from "../dictionary/types";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { parseParamValues, selectVariant, selectorLabel, selectorParams } from "../dictionary/variantSelection";
import { escapeMarkdown } from "../markdown";

/** Characters that can start or continue a completable G-code token. */
export const TRIGGER_CHARACTERS = ["G", "M", "T", "g", "m", "t", "#", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];

interface KeywordSpec {
	label: string;
	/** VS Code snippet; plain text when omitted */
	snippet?: string;
	detail: string;
}

const MACRO_KEYWORDS: KeywordSpec[] = [
	{ label: "IF", snippet: "IF [${1:condition}]", detail: "Macro: if condition then ... endif" },
	{ label: "IF … THEN", snippet: "IF [${1:condition}] THEN ${2}", detail: "Macro: if condition then <statement>" },
	{ label: "THEN", detail: "Macro: then (after IF)" },
	{ label: "ELSE", detail: "Macro: else (after IF)" },
	{ label: "ENDIF", detail: "Macro: end if" },
	{ label: "WHILE … DO", snippet: "WHILE [${1:condition}] DO", detail: "Macro: while condition do ... endwhile" },
	{
		label: "WHILE … DO … END",
		snippet: "WHILE [${1:condition}] DO\n\t${2}\nEND",
		detail: "Macro: while loop block",
	},
	{ label: "ENDWHILE", detail: "Macro: end while" },
	{ label: "DO", detail: "Macro: do (after WHILE)" },
	{ label: "END", detail: "Macro: end (block)" },
	{ label: "GOTO", snippet: "GOTO N${1}", detail: "Macro: jump to sequence number" },
	{ label: "SUB", detail: "Macro: subroutine start" },
	{ label: "ENDSUB", detail: "Macro: subroutine end" },
	{ label: "CALL", detail: "Macro: call subroutine" },
	{ label: "ENDCALL", detail: "Macro: end call" },
	{ label: "EQ", detail: "Comparator: equal" },
	{ label: "NE", detail: "Comparator: not equal" },
	{ label: "GT", detail: "Comparator: greater than" },
	{ label: "LT", detail: "Comparator: less than" },
	{ label: "GE", detail: "Comparator: greater or equal" },
	{ label: "LE", detail: "Comparator: less or equal" },
	{ label: "AND", detail: "Logic: and" },
	{ label: "OR", detail: "Logic: or" },
	{ label: "XOR", detail: "Logic: xor" },
];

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

/** A "#" followed by optional digits/dot at the end of the typed prefix. */
const VARIABLE_TAIL = /#([\d.]*)$/;
const VARIABLE_ASSIGN = /#(\d+(?:\.\d+)?)\s*=/g;

/**
 * Completion provider for G/M/T codes, macro keywords and `#` variables.
 * Entries are deduplicated by code keeping the most specific dictionary
 * layer; parameter-value completions and variant-aware snippets are
 * generated from the entry's `variants`/`selector` metadata.
 */
export class GcodeCompletionProvider implements vscode.CompletionItemProvider {
	constructor(private readonly dictionary: DictionaryService) {}

	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
		context: vscode.CompletionContext,
	): vscode.ProviderResult<vscode.CompletionItem[]> {
		const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

		// Variable context: cursor sits right after "#" or "#123" — suggest
		// variables assigned earlier in this file (also inside parameter lists)
		const inComment =
			linePrefix.includes(";") ||
			linePrefix.split("(").length > linePrefix.split(")").length;
		if (!inComment) {
			const varMatch = VARIABLE_TAIL.exec(linePrefix);
			if (varMatch) {
				return this.variableCompletions(document, position, varMatch[1]);
			}
		}

		// Parameter context: cursor sits after "G68.2 ..." on the same line
		const paramItems = this.parameterCompletions(document, linePrefix);
		if (paramItems) {
			return paramItems;
		}

		// Keyword context: a plain alphabetic word (IF, WHILE, EQ, ...) —
		// not a G/M/T code (those contain digits or are a single letter)
		const word = document.getWordRangeAtPosition(position);
		const wordText = word ? document.getText(word) : "";
		if (!inComment && /^[A-Za-z]+$/.test(wordText) && !/^[GMT]$/i.test(wordText)) {
			const prefix = wordText.toUpperCase();
			return MACRO_KEYWORDS.filter((k) => k.label.toUpperCase().startsWith(prefix)).map((k) =>
				this.keywordItem(k),
			);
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

		// Later layers win (machine > manufacturer > general, then user files
		// and inline comments) — same precedence as lookup(). Dedupe by code so
		// a code defined at several levels is only suggested once, from the
		// most specific layer.
		const byCode = new Map<string, CodeEntry>();
		const entries = this.dictionary.entries(document);
		for (const entry of entries) {
			byCode.set(entry.code, entry);
		}
		const items: vscode.CompletionItem[] = [];
		for (const entry of byCode.values()) {
			if (entry.code.startsWith(prefix)) {
				items.push(this.toCompletionItem(entry, padWidth));
			}
		}
		return items;
	}

	/**
	 * Suggests #-variables assigned anywhere above the cursor in this file.
	 * Comments and strings are masked first so "#N =" inside them is ignored.
	 */
	private variableCompletions(
		document: vscode.TextDocument,
		position: vscode.Position,
		typed: string,
	): vscode.CompletionItem[] {
		const upto = document.getText(
			new vscode.Range(new vscode.Position(0, 0), position),
		);
		const masked = maskCommentsAndStrings(upto);
		const assigned = new Map<string, string>(); // "500" -> "100" (expr)
		VARIABLE_ASSIGN.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = VARIABLE_ASSIGN.exec(masked)) !== null) {
			const rest = masked.slice(m.index + m[0].length);
			const nl = rest.indexOf("\n");
			const expr = (nl < 0 ? rest : rest.slice(0, nl)).trim();
			assigned.set(m[1], expr);
		}

		// Replace "#<typed>" so accepting a suggestion yields "#500", not "##500"
		const range = new vscode.Range(
			position.translate(0, -(typed.length + 1)),
			position,
		);
		const items: vscode.CompletionItem[] = [];
		for (const [num, expr] of assigned) {
			if (typed && !num.startsWith(typed)) {
				continue;
			}
			const item = new vscode.CompletionItem(`#${num}`, vscode.CompletionItemKind.Variable);
			item.detail = expr ? `= ${expr}` : "variable";
			item.documentation = new vscode.MarkdownString(
				`**#${num}** — assigned \`${expr || "?"}\` earlier in this file`,
			);
			item.insertText = `#${num}`;
			item.range = range;
			item.sortText = `v-${num.padStart(12, "0")}`;
			items.push(item);
		}
		return items;
	}

	/**
	 * Returns parameter/variant completions when the cursor is inside a code's
	 * parameter list, or undefined when not in that context. Returns an empty
	 * array to suppress other completions when the code has no parameter docs.
	 */
	private parameterCompletions(document: vscode.TextDocument, linePrefix: string): vscode.CompletionItem[] | undefined {
		// Don't offer parameters inside comments
		if (linePrefix.includes(";") || (linePrefix.split("(").length > linePrefix.split(")").length)) {
			return undefined;
		}
		const ctx = PARAM_CONTEXT.exec(linePrefix);
		if (!ctx) {
			return undefined;
		}
		const code = normalizeCode(ctx[1]);
		const entry = this.dictionary.lookup(code, document);
		if (!entry || (!entry.parameters && !entry.variants?.length)) {
			return [];
		}

		// Split the typed parameter tail into letter -> value pairs
		const tail = ctx[2] ?? "";
		const used = new Set<string>();
		const values = parseParamValues(tail);
		let typedLetter: string | undefined;
		for (const m of tail.matchAll(PARAM_TOKEN)) {
			const letter = m[1].toUpperCase();
			const hasValue = /[0-9]/.test(m[0].slice(1));
			if (hasValue) {
				used.add(letter);
			} else {
				// bare letter at the end = the one currently being typed
				typedLetter = letter;
			}
		}

		const items: vscode.CompletionItem[] = [];

		// Usage variants are only offered before any parameter value was typed
		if (!used.size) {
			for (const [i, variant] of (entry.variants ?? []).entries()) {
				items.push(this.variantItem(entry, variant, i));
			}
		}

		// When a selector value was typed (e.g. P2), narrow the parameter
		// suggestions to that variant's letters. Without a match, offer
		// the full documented set — no variant is active yet.
		const selection = selectVariant(entry, values);
		const variant = selection?.matched ? selection.variant : undefined;
		const paramDocs = variant?.parameterDocs
			? { ...entry.parameters, ...variant.parameterDocs }
			: entry.parameters;
		const letters = variant?.parameters
			? [...variant.parameters]
			: Object.keys(paramDocs ?? {});
		const offered = new Set(letters);
		for (const p of selectorParams(entry)) {
			offered.add(p);
		}

		for (const letter of offered) {
			if (used.has(letter)) {
				continue;
			}
			const doc = paramDocs?.[letter];
			if (!doc) {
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

	private keywordItem(spec: KeywordSpec): vscode.CompletionItem {
		const item = new vscode.CompletionItem(spec.label, vscode.CompletionItemKind.Keyword);
		item.detail = spec.detail;
		item.documentation = new vscode.MarkdownString(`**${spec.label}** — ${spec.detail}`);
		item.insertText = spec.snippet
			? new vscode.SnippetString(spec.snippet)
			: spec.label;
		item.filterText = spec.label;
		item.sortText = "0-keyword";
		return item;
	}

	private paramDocs(entry: CodeEntry, letter: string, doc: string): vscode.MarkdownString {
		return new vscode.MarkdownString(
			`**${letter}** — ${doc}\n\n*${entry.code} — ${entry.description}*`,
		);
	}

	private variantItem(entry: CodeEntry, variant: CodeVariant, index: number): vscode.CompletionItem {
		const label = variant.label ?? `Usage ${index + 1}`;
		const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Snippet);
		const sel = variant.selector ? ` · ${selectorLabel(variant.selector)}` : "";
		item.detail =
			(variant.parameters ? `Parameters: ${variant.parameters.split("").join(" ")}` : entry.description) + sel;
		const md = new vscode.MarkdownString(`**${entry.code}** — ${entry.description}\n\n`);
		if (variant.label) {
			md.appendMarkdown(`*${variant.label}*\n\n`);
		}
		if (variant.selector) {
			md.appendMarkdown(`Selected by \`${selectorLabel(variant.selector)}\`\n\n`);
		}
		if (variant.parameters) {
			const docs = { ...entry.parameters, ...variant.parameterDocs };
			const params = [...variant.parameters]
				.map((l) => {
					const d = docs[l];
					return d ? `- **${l}** — ${d}` : `- **${l}**`;
				})
				.join("\n");
			md.appendMarkdown(`${params}\n\n`);
		}
		md.appendMarkdown(`*Source: ${escapeMarkdown(entry.origin)}*`);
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
			`**${entry.code}** — ${entry.description}\n\n*Source: ${escapeMarkdown(entry.origin)}*`,
		);
		item.sortText = `${entry.code[0] === "G" ? "1" : entry.code[0] === "M" ? "2" : "3"}-${entry.code}`;
		item.filterText = display;
		return item;
	}
}
