/**
 * G-code document formatter: pure {@linkcode formatGcode} core plus the
 * {@linkcode GcodeFormattingProvider} bridging VS Code formatting options
 * and `gcode.format.*`/profile settings.
 */
import * as vscode from "vscode";
import type { LineTerminatorSpec, ProfileFormat } from "../dictionary/types";
import type { DictionaryService } from "../dictionary/dictionaryService";

/** Formatting behavior knobs resolved from settings plus the active profile. */
export interface FormatOptions {
	/** "spaced" -> X10 Y20, "compact" -> X10Y20 (letter+value always fused) */
	parameterSpacing: "compact" | "spaced";
	/** space between the G/M/T code word and the first parameter */
	spaceAfterCode: boolean;
	/** uppercase codes and parameter letters */
	uppercase: boolean;
	/** align trailing ; comments into a column */
	alignComments: boolean;
	/** fixed comment column; 0 = auto (longest code part in block + 1) */
	commentColumn: number;
	/** pad between code and aligned comment: spaces or tabs (default spaces) */
	commentPadding?: "spaces" | "tabs";
	/** visual tab width used when commentPadding is "tabs" */
	tabSize?: number;
	trimTrailingWhitespace: boolean;
	/** per-profile end-of-line terminators (from profile format.lineTerminator) */
	lineTerminator?: ProfileFormat["lineTerminator"];
}

/**
 * Column where aligned comment text starts. In tabs mode the target is
 * rounded up to the next tab stop, so tabs alone reach it exactly.
 */
function commentTarget(textColumn: number, minColumn: number, tabSize: number, useTabs: boolean): number {
	const target = Math.max(textColumn, minColumn);
	return useTabs && tabSize > 0 ? Math.ceil(target / tabSize) * tabSize : target;
}

/** Gap between ';' and the comment text: tabs to the target column, or spaces. */
function commentPad(fromColumn: number, targetColumn: number, tabSize: number, useTabs: boolean): string {
	if (!useTabs || tabSize <= 0) {
		return " ".repeat(targetColumn - fromColumn);
	}
	let out = "";
	let col = fromColumn;
	while (col < targetColumn) {
		out += "\t";
		col = (Math.floor(col / tabSize) + 1) * tabSize;
	}
	return out;
}

/** A line split into code part and trailing `;` comment. */
interface SplitLine {
	/** everything before the `;` comment marker */
	code: string;
	/** comment text including the leading `;` */
	comment: string;
	/** whether a `;` comment was found */
	hasComment: boolean;
	/** whether the line contains only a comment */
	isCommentOnly: boolean;
}

/** Splits a line into code part and trailing ';' comment, respecting () and "". */
function splitComment(line: string): SplitLine {
	let depth = 0;
	let inString = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (inString) {
			if (c === '"') {
				inString = false;
			}
			continue;
		}
		if (c === '"') {
			inString = true;
		} else if (c === "(") {
			depth++;
		} else if (c === ")") {
			depth = Math.max(0, depth - 1);
		} else if (c === ";" && depth === 0) {
			return {
				code: line.slice(0, i),
				comment: line.slice(i),
				hasComment: true,
				isCommentOnly: line.slice(0, i).trim() === "",
			};
		}
	}
	return { code: line, comment: "", hasComment: false, isCommentOnly: false };
}

/** Head patterns for the code part of a line. */
const HEAD_N = /^[Nn]\d+/;
const HEAD_CODE = /^[GMTgmt]\d+(?:\.\d+)?/;
/** Param letter followed by a value: X10, X-5.5, X#500, X[expr], X .5 */
const PARAM_WITH_VALUE = /^([A-Za-z])[ \t]*([-+]?(?:#\d*(?:\.\d+)?|\[[^\]]*\]|(?:\d+\.?\d*|\.\d+)))/;
/** Checksum suffix `*nn`. */
const CHECKSUM = /^\*\d+/;
/** Quoted string literal. */
const QUOTED = /^"[^"]*"/;
/** Any non-whitespace/non-operator run. */
const OTHER_WORD = /[^\s=+\-*/%]+/;
/** Signed value after an operator. */
const SIGNED_VALUE = /^[+-][^\s=+\-*/%]*/;
/** Plain numeric value used to detect G/M/T/N code words. */
const CODE_WORD_VALUE = /^[-+]?\d+(?:\.\d+)?$/;

/** One spacing unit of a code part. */
interface Unit {
	/** literal text */
	text: string;
	/** code words and checksums always keep a preceding space */
	hardSpace?: boolean;
}

/**
 * Rebuilds the code part of one line with normalized spacing:
 * optional N number and G/M/T head, then parameter/checksum/string
 * units joined per the format options.
 *
 * @param raw raw code-part text (untrimmed)
 * @param opts resolved format options
 * @returns normalized code part
 */
function formatCodePart(raw: string, opts: FormatOptions): string {
	const upper = (s: string) => (opts.uppercase ? s.toUpperCase() : s);
	let rest = raw.trim();
	if (rest === "") {
		return "";
	}

	const head: string[] = [];
	let m = HEAD_N.exec(rest);
	if (m) {
		head.push(upper(m[0]));
		rest = rest.slice(m[0].length).trimStart();
		m = HEAD_CODE.exec(rest);
		if (m) {
			head.push(upper(m[0]));
			rest = rest.slice(m[0].length);
		}
	} else {
		m = HEAD_CODE.exec(rest);
		if (m) {
			head.push(upper(m[0]));
			rest = rest.slice(m[0].length);
		}
	}

	const units: Unit[] = [];
	while (rest.length > 0) {
		rest = rest.trimStart();
		if (rest === "") {
			break;
		}
		const c = rest[0];
		if (c === "*") {
			const mm = CHECKSUM.exec(rest);
			if (mm) {
				units.push({ text: mm[0], hardSpace: true });
				rest = rest.slice(mm[0].length);
				continue;
			}
		}
		if (/[A-Za-z]/.test(c)) {
			const pm = PARAM_WITH_VALUE.exec(rest);
			if (pm) {
				const letter = upper(pm[1]);
				const isCodeWord = /[GMTN]/.test(letter) && CODE_WORD_VALUE.test(pm[2]);
				units.push({
					text: letter + pm[2],
					hardSpace: isCodeWord || undefined,
				});
				rest = rest.slice(pm[0].length);
				continue;
			}
			const after = rest.slice(1).trimStart();
			if (after !== "" && /[A-Za-z]/.test(after[0])) {
				const wm = OTHER_WORD.exec(rest)!;
				units.push({ text: wm[0] });
				rest = rest.slice(wm[0].length);
			} else {
				units.push({ text: upper(c) });
				rest = rest.slice(1);
			}
			continue;
		}
		if (c === '"') {
			const qm = QUOTED.exec(rest);
			if (qm) {
				units.push({ text: qm[0] });
				rest = rest.slice(qm[0].length);
				continue;
			}
		}
		if (c === "=") {
			units.push({ text: "=" });
			rest = rest.slice(1);
			continue;
		}
		if ("+-*/%".includes(c)) {
			const prev = units.length > 0 ? units[units.length - 1].text : "";
			const binary = (c !== "+" && c !== "-") || (prev !== "" && !/[+\-*/%=]$/.test(prev));
			if (!binary) {
				const sm = SIGNED_VALUE.exec(rest)!;
				units.push({ text: sm[0] });
				rest = rest.slice(sm[0].length);
			} else {
				units.push({ text: c });
				rest = rest.slice(1);
			}
			continue;
		}
		const om = OTHER_WORD.exec(rest)!;
		units.push({ text: om[0] });
		rest = rest.slice(om[0].length);
	}

	const sep = opts.parameterSpacing === "spaced" ? " " : "";
	const headStr = head.join(" ");
	let result = headStr;
	let firstParam = true;
	let prevText = "";
	for (const { text: unit, hardSpace } of units) {
		if (result === "") {
			result = unit;
			prevText = unit;
			firstParam = false;
			continue;
		}
		const bracketGlue = /[\[\]]$/.test(prevText) && /^[\[\]]/.test(unit);
		const gap = bracketGlue
			? ""
			: hardSpace
				? " "
				: firstParam && head.length > 0
					? opts.spaceAfterCode
						? " "
						: ""
					: sep;
		result += gap + unit;
		prevText = unit;
		firstParam = false;
	}
	return result;
}

/** Depth of (...) block comments at the start of each line. */
function blockCommentDepths(text: string): number[] {
	const depths: number[] = [];
	let depth = 0;
	let inString = false;
	let inLineComment = false;
	for (const line of text.split("\n")) {
		depths.push(depth);
		for (let i = 0; i < line.length; i++) {
			const c = line[i];
			if (inLineComment) {
				break;
			}
			if (depth > 0) {
				if (c === "(") depth++;
				else if (c === ")") depth--;
				continue;
			}
			if (inString) {
				if (c === '"') inString = false;
				continue;
			}
			if (c === ";") {
				inLineComment = true;
			} else if (c === '"') {
				inString = true;
			} else if (c === "(") {
				depth++;
			} else if (c === ")") {
				depth = Math.max(0, depth - 1);
			}
		}
		inLineComment = false;
	}
	return depths;
}

/** Resolved per-kind line terminators from a profile's `format.lineTerminator`. */
export interface ResolvedTerminator {
	code: string;
	comment: string;
	mixedChar: string;
	mixedPlacement: "beforeComment" | "endOfLine";
}

/**
 * Normalizes the profile's lineTerminator (string or object) into per-kind values.
 *
 * @param spec raw `format.lineTerminator` profile value
 * @returns resolved terminator, or undefined when nothing is configured
 */
export function resolveLineTerminator(spec: ProfileFormat["lineTerminator"]): ResolvedTerminator | undefined {
	if (spec === undefined) {
		return undefined;
	}
	const obj: LineTerminatorSpec = typeof spec === "string" ? { code: spec } : spec;
	const code = obj.code ?? "";
	const comment = obj.comment ?? code;
	const mixed = obj.mixed;
	const mixedChar = typeof mixed === "string" ? mixed : (mixed?.char ?? code);
	const mixedPlacement = mixed && typeof mixed === "object" ? (mixed.placement ?? "beforeComment") : "beforeComment";
	const resolved = { code, comment, mixedChar, mixedPlacement };
	return resolved.code || resolved.comment || resolved.mixedChar ? resolved : undefined;
}

/**
 * Index where the trailing comment starts: the first ';' or '(' outside a
 * quoted string. Everything from that index on is comment text.
 */
function commentStartIndex(line: string): number {
	let inString = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (inString) {
			if (c === '"') {
				inString = false;
			}
			continue;
		}
		if (c === '"') {
			inString = true;
		} else if (c === ";" || c === "(") {
			return i;
		}
	}
	return -1;
}

/** Appends the configured terminator to a formatted line, based on its kind. */
function applyLineTerminator(line: string, term: ResolvedTerminator): string {
	if (line.trim() === "" || line.trim() === "%") {
		return line;
	}
	const ci = commentStartIndex(line);
	const codePart = ci < 0 ? line : line.slice(0, ci);
	const commentPart = ci < 0 ? "" : line.slice(ci);
	const isCommentOnly = commentPart !== "" && codePart.trim() === "";

	if (isCommentOnly) {
		return term.comment && !line.endsWith(term.comment) ? line + term.comment : line;
	}
	if (commentPart === "") {
		return term.code && !line.endsWith(term.code) ? line + term.code : line;
	}
	if (term.mixedPlacement === "endOfLine") {
		return term.mixedChar && !line.endsWith(term.mixedChar) ? line + term.mixedChar : line;
	}
	if (commentPart.startsWith(term.mixedChar)) {
		return line;
	}
	return codePart.trimEnd() + term.mixedChar + " " + commentPart.trimStart();
}

/**
 * Formats a whole g-code document: normalizes line endings, rebuilds
 * each code part, aligns trailing comments in blocks, and appends the
 * profile's line terminators. Lines inside `(...)` block comments are
 * left untouched.
 *
 * @param text full document text
 * @param opts resolved format options
 * @returns formatted document text
 */
export function formatGcode(text: string, opts: FormatOptions): string {
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const lines = text.split(/\r?\n/);
	const depths = blockCommentDepths(text);
	const parsed = lines.map((line, idx) => {
		const trimmedEnd = opts.trimTrailingWhitespace ? line.replace(/[ \t]+$/, "") : line;
		if (depths[idx] > 0) {
			return { raw: trimmedEnd, skip: true as const };
		}
		return { raw: trimmedEnd, skip: false as const, split: splitComment(trimmedEnd) };
	});

	const formatted = parsed.map((entry) => {
		if (entry.skip) {
			return { code: entry.raw, comment: "", alignable: false, untouched: true };
		}
		const { split } = entry;
		if (split.isCommentOnly) {
			return { code: "", comment: split.comment, alignable: false, untouched: false };
		}
		const parenIdx = split.code.indexOf("(");
		const codePart = parenIdx >= 0 ? split.code.slice(0, parenIdx) : split.code;
		const tail = parenIdx >= 0 ? split.code.slice(parenIdx).trim() : "";
		if (codePart.trim() === "" && tail !== "") {
			return { code: tail, comment: split.comment, alignable: false, untouched: false };
		}
		const code = formatCodePart(codePart, opts) + (tail !== "" ? (codePart.trim() !== "" ? " " : "") + tail : "");
		return {
			code,
			comment: split.comment,
			alignable: opts.alignComments && split.hasComment && code !== "",
			untouched: false,
		};
	});

	const result: string[] = [];
	let block: number[] = [];
	const flush = () => {
		if (block.length === 0) {
			return;
		}
		const widths = block.map((idx) => formatted[idx].code.length);
		const auto = Math.max(...widths) + 2;
		const textColumn = opts.commentColumn > 0 ? opts.commentColumn : auto;
		for (const idx of block) {
			const f = formatted[idx];
			const semi = f.comment.startsWith(";") ? f.comment.slice(1).trimStart() : f.comment.trimStart();
			if (semi === "") {
				result[idx] = f.code + ";";
				continue;
			}
			const fromColumn = f.code.length + 1;
			const target = commentTarget(textColumn, fromColumn + 1, opts.tabSize ?? 4, opts.commentPadding === "tabs");
			result[idx] =
				f.code + ";" + commentPad(fromColumn, target, opts.tabSize ?? 4, opts.commentPadding === "tabs") + semi;
		}
		block = [];
	};

	for (let i = 0; i < formatted.length; i++) {
		const f = formatted[i];
		if (f.alignable) {
			block.push(i);
			result[i] = "";
		} else {
			flush();
			result[i] = [f.code, f.comment].filter(Boolean).join("");
		}
	}
	flush();

	const terminator = resolveLineTerminator(opts.lineTerminator);
	if (terminator) {
		for (let i = 0; i < result.length; i++) {
			if (!formatted[i].untouched) {
				result[i] = applyLineTerminator(result[i], terminator);
			}
		}
	}

	let out = result.join(eol);
	if (out.length > 0 && !out.endsWith(eol)) {
		out += eol;
	}
	return out;
}

/**
 * VS Code formatting provider that reads `gcode.format.*` settings and the
 * active profile's `format` block, then delegates to {@linkcode formatGcode}.
 */
export class GcodeFormattingProvider implements vscode.DocumentFormattingEditProvider {
	/**
	 * @param dictionary dictionary service for profile format settings
	 */
	constructor(private readonly dictionary: DictionaryService) {}

	/**
	 * Produces a full-document formatting edit from the resolved
	 * {@linkcode FormatOptions}.
	 *
	 * @param document document to format
	 * @param options editor formatting options (tab size, insertSpaces)
	 * @param token cancellation token (unused)
	 * @returns single replace edit, or empty when unchanged
	 */
	provideDocumentFormattingEdits(
		document: vscode.TextDocument,
		options: vscode.FormattingOptions,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.TextEdit[]> {
		const config = vscode.workspace.getConfiguration("gcode", document.uri);
		const commentPaddingSetting = config.get<"editor" | "spaces" | "tabs">("format.commentPadding", "editor");
		const opts: FormatOptions = {
			parameterSpacing: config.get<"compact" | "spaced">("format.parameterSpacing", "compact"),
			spaceAfterCode: config.get<boolean>("format.spaceAfterCode", true),
			uppercase: config.get<boolean>("format.uppercase", true),
			alignComments: config.get<boolean>("format.alignComments", true),
			commentColumn: config.get<number>("format.commentColumn", 0),
			commentPadding:
				commentPaddingSetting === "tabs" || (commentPaddingSetting === "editor" && !options.insertSpaces)
					? "tabs"
					: "spaces",
			tabSize: options.tabSize,
			trimTrailingWhitespace: config.get<boolean>("format.trimTrailingWhitespace", true),
			lineTerminator: this.dictionary.profileFormat(document).lineTerminator,
		};
		const formatted = formatGcode(document.getText(), opts);
		if (formatted === document.getText()) {
			return [];
		}
		const last = document.lineAt(document.lineCount - 1);
		const range = new vscode.Range(
			new vscode.Position(0, 0),
			new vscode.Position(document.lineCount - 1, last.text.length),
		);
		return [vscode.TextEdit.replace(range, formatted)];
	}
}
