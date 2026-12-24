/**
 * Completion provider for G/M/T codes, macro keywords and `#` variables.
 * Entries are deduplicated by code keeping the most specific dictionary
 * layer; parameter-value completions and variant-aware snippets are
 * generated from the entry's `variants`/`selector` metadata.
 */
import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry, CodeVariant } from "../dictionary/types";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { collectSequenceNumbers, nextSequenceNumber } from "../language/sequenceNumbers";
import {
	effectiveParams,
	parseParamValues,
	selectVariant,
	selectorLabel,
	selectorParams,
} from "../dictionary/variantSelection";
import { escapeMarkdown } from "../markdown";

/** Characters that can start or continue a completable G-code token. */
export const TRIGGER_CHARACTERS = [
	"G",
	"M",
	"T",
	"g",
	"m",
	"t",
	"#",
	"N",
	"n",
	"O",
	"o",
	"0",
	"1",
	"2",
	"3",
	"4",
	"5",
	"6",
	"7",
	"8",
	"9",
];

/** A macro-language keyword offered in completion. */
interface KeywordSpec {
	/** displayed label, also the default insert text */
	label: string;
	/** VS Code snippet; plain text when omitted */
	snippet?: string;
	/** short explanation shown as item detail */
	detail: string;
}

/** Macro keywords (IF/WHILE/GOTO/comparators/logic) offered in completion. */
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
/** Matches "CODE param param …" at end of the typed prefix (parameter context). */
const PARAM_CONTEXT = new RegExp(
	`(?<![A-Za-z0-9.])([GMTgmt]\\d+(?:\\.\\d+)?)[ \\t]+((?:[A-FH-LN-SU-Z][ \\t]*[-+]?${PARAM_VALUE}[ \\t]*)*)$`,
);
/** Matches one letter+value parameter pair inside a parameter tail. */
const PARAM_TOKEN = new RegExp(`([A-FH-LN-SU-Z])[ \\t]*[-+]?${PARAM_VALUE}`, "g");

/** A "#" followed by optional digits/dot at the end of the typed prefix. */
const VARIABLE_TAIL = /#([\d.]*)$/;
/** All "#N =" assignments in masked text (global regex, reset before use). */
const VARIABLE_ASSIGN = /#(\d+(?:\.\d+)?)\s*=/g;

/**
 * The {@linkcode vscode.CompletionItemProvider} registered for g-code files.
 */
export class GcodeCompletionProvider implements vscode.CompletionItemProvider {
	/**
	 * @param dictionary dictionary service supplying entries and variants
	 */
	constructor(private readonly dictionary: DictionaryService) {}

	/**
	 * Computes completion items for the cursor position: #-variables,
	 * parameter letters, macro keywords or G/M/T code words, whichever
	 * context applies.
	 *
	 * @param document active document
	 * @param position cursor position
	 * @param token cancellation token
	 * @param context how completion was triggered
	 * @returns completion items, or undefined to decline
	 */
	provideCompletionItems(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
		context: vscode.CompletionContext,
	): vscode.ProviderResult<vscode.CompletionItem[]> {
		const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

		const inComment = linePrefix.includes(";") || linePrefix.split("(").length > linePrefix.split(")").length;
		if (!inComment) {
			const seqItems = this.sequenceCompletions(document, position, linePrefix);
			if (seqItems) {
				return seqItems;
			}
			const varMatch = VARIABLE_TAIL.exec(linePrefix);
			if (varMatch) {
				return this.variableCompletions(document, position, varMatch[1]);
			}
		}

		const paramItems = this.parameterCompletions(document, linePrefix);
		if (paramItems) {
			return paramItems;
		}

		const word = document.getWordRangeAtPosition(position);
		const wordText = word ? document.getText(word) : "";
		if (!inComment && /^[A-Za-z]+$/.test(wordText) && !/^[GMT]$/i.test(wordText)) {
			const prefix = wordText.toUpperCase();
			return MACRO_KEYWORDS.filter((k) => k.label.toUpperCase().startsWith(prefix)).map((k) =>
				this.keywordItem(k),
			);
		}

		const wordRange = document.getWordRangeAtPosition(position, /[GMTgmt]\d*(\.\d*)?/);
		if (!wordRange) {
			return undefined;
		}
		const raw = document.getText(wordRange).toUpperCase().replace(/\.$/, "");
		const prefix = normalizeCode(raw);
		if (!/^[GMT]/.test(prefix)) {
			return undefined;
		}
		const digits = /^[GMT](\d*)/.exec(raw)?.[1] ?? "";
		const padWidth = digits.length;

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
	 * Suggests the next sequence (N) or program (O) number when the cursor is
	 * on a line-leading `N`/`O` token — the whole line prefix must be just
	 * whitespace, the letter and optional digits. The suggestion continues
	 * the detected increment between the file's existing numbers and is
	 * zero-padded to the widest literal used.
	 *
	 * @param document active document
	 * @param position cursor position
	 * @param linePrefix text before the cursor on the current line
	 * @returns a single completion item, or undefined outside this context
	 */
	private sequenceCompletions(
		document: vscode.TextDocument,
		position: vscode.Position,
		linePrefix: string,
	): vscode.CompletionItem[] | undefined {
		const m = /^[ \t]*([NnOo])(\d*)$/.exec(linePrefix);
		if (!m) {
			return undefined;
		}
		const letter = m[1].toUpperCase() as "N" | "O";
		const masked = maskCommentsAndStrings(document.getText());
		const series = collectSequenceNumbers(masked, letter);
		const { value, step } = nextSequenceNumber(series.values);
		const width = Math.max(series.width, m[2].length);
		const word = `${letter}${String(value).padStart(width, "0")}`;
		const item = new vscode.CompletionItem(word, vscode.CompletionItemKind.Value);
		item.detail = `Next ${letter} number (step ${step})`;
		item.documentation = new vscode.MarkdownString(
			`**${word}** — next ${letter === "N" ? "sequence" : "program"} number\n\n` +
				`Detected increment ${step} across ${series.values.length} existing ${letter} number(s)` +
				(series.values.length ? ` (highest: ${series.values[series.values.length - 1]}).` : "."),
		);
		item.filterText = word;
		item.sortText = "0-sequence";
		const range = document.getWordRangeAtPosition(position);
		if (range) {
			item.range = range;
		}
		return [item];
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
		const upto = document.getText(new vscode.Range(new vscode.Position(0, 0), position));
		const masked = maskCommentsAndStrings(upto);
		const assigned = new Map<string, string>();
		VARIABLE_ASSIGN.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = VARIABLE_ASSIGN.exec(masked)) !== null) {
			const rest = masked.slice(m.index + m[0].length);
			const nl = rest.indexOf("\n");
			const expr = (nl < 0 ? rest : rest.slice(0, nl)).trim();
			assigned.set(m[1], expr);
		}

		const range = new vscode.Range(position.translate(0, -(typed.length + 1)), position);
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
	private parameterCompletions(
		document: vscode.TextDocument,
		linePrefix: string,
	): vscode.CompletionItem[] | undefined {
		if (linePrefix.includes(";") || linePrefix.split("(").length > linePrefix.split(")").length) {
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
				typedLetter = letter;
			}
		}

		const items: vscode.CompletionItem[] = [];

		if (!used.size) {
			for (const [i, variant] of (entry.variants ?? []).entries()) {
				items.push(this.variantItem(entry, variant, i));
			}
		}

		const selection = selectVariant(entry, values);
		const variant = selection?.matched ? selection.variant : undefined;
		const paramDocs = effectiveParams(entry, variant);
		const letters = variant?.parameters ? [...variant.parameters] : Object.keys(paramDocs);
		const offered = new Set(letters);
		for (const p of selectorParams(entry)) {
			offered.add(p);
		}

		for (const letter of offered) {
			if (used.has(letter)) {
				continue;
			}
			const spec = paramDocs[letter.toUpperCase()];
			if (!spec) {
				continue;
			}
			const item = new vscode.CompletionItem(letter, vscode.CompletionItemKind.Field);
			item.detail = `Parameter for ${entry.code}`;
			item.documentation = this.paramDocs(entry, letter, spec.description);
			item.insertText = letter;
			item.filterText = letter;
			item.sortText = `0-${letter}`;
			if (typedLetter === letter) {
				item.preselect = true;
			}
			items.push(item);
		}
		return items;
	}

	/**
	 * Builds a completion item for a macro keyword.
	 *
	 * @param spec keyword definition
	 * @returns configured completion item
	 */
	private keywordItem(spec: KeywordSpec): vscode.CompletionItem {
		const item = new vscode.CompletionItem(spec.label, vscode.CompletionItemKind.Keyword);
		item.detail = spec.detail;
		item.documentation = new vscode.MarkdownString(`**${spec.label}** — ${spec.detail}`);
		item.insertText = spec.snippet ? new vscode.SnippetString(spec.snippet) : spec.label;
		item.filterText = spec.label;
		item.sortText = "0-keyword";
		return item;
	}

	/**
	 * Markdown documentation for a parameter letter.
	 *
	 * @param entry owning code entry
	 * @param letter parameter letter
	 * @param doc parameter description
	 * @returns markdown string
	 */
	private paramDocs(entry: CodeEntry, letter: string, doc: string): vscode.MarkdownString {
		return new vscode.MarkdownString(`**${letter}** — ${doc}\n\n*${entry.code} — ${entry.description}*`);
	}

	/**
	 * Builds a snippet completion item for one usage variant.
	 *
	 * @param entry owning code entry
	 * @param variant variant to offer
	 * @param index variant position (for labels/sort order)
	 * @returns configured completion item
	 */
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
			const docs = effectiveParams(entry, variant);
			const params = [...variant.parameters]
				.map((l) => {
					const d = docs[l.toUpperCase()];
					return d ? `- **${l}** — ${d.description}` : `- **${l}**`;
				})
				.join("\n");
			md.appendMarkdown(`${params}\n\n`);
		}
		md.appendMarkdown(`*Source: ${escapeMarkdown(entry.origin)}*`);
		item.documentation = md;
		item.insertText = new vscode.SnippetString(variant.snippet ?? this.defaultSnippet(variant.parameters ?? ""));
		item.filterText = `${entry.code} ${label}`;
		item.sortText = `0-variant-${index}`;
		return item;
	}

	/** Builds "X${1:0} Y${2:0} ..." style snippet from a parameter letter string. */
	private defaultSnippet(parameters: string): string {
		return [...parameters].map((l, i) => `${l}\${${i + 1}:0}`).join(" ");
	}

	/** Pads the integer part of a code to the user's digit count: G1 -> G01 at width 2. */
	private padCode(code: string, width: number): string {
		const m = /^([GMT])(\d+)(\.\d+)?$/.exec(code);
		if (!m || width <= m[2].length) {
			return code;
		}
		return `${m[1]}${m[2].padStart(width, "0")}${m[3] ?? ""}`;
	}

	/**
	 * Converts a dictionary entry into a code completion item.
	 *
	 * @param entry dictionary entry to offer
	 * @param padWidth digit count to pad the code's integer part to
	 * @returns configured completion item
	 */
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
