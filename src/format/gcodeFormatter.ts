import * as vscode from "vscode";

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
	trimTrailingWhitespace: boolean;
}

const CODE_TOKEN = /^(?:[Nn]\d+|[GMTgmt]\d+(?:\.\d+)?|T\d+)$/;
const PARAM_LETTER = /^[A-Za-z]/;
const VALUE_START = /^[0-9.+#-]/;

interface SplitLine {
	code: string;
	comment: string; // includes the leading ';'
	hasComment: boolean;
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

/** Rebuilds the code part with normalized spacing. */
function formatCodePart(raw: string, opts: FormatOptions): string {
	const tokens = raw.trim().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) {
		return "";
	}
	let i = 0;
	const head: string[] = [];
	const upper = (s: string) => (opts.uppercase ? s.toUpperCase() : s);

	// Optional leading N line number
	if (i < tokens.length && /^[Nn]\d+$/.test(tokens[i])) {
		head.push(upper(tokens[i]));
		i++;
	}

	// Optional G/M/T code word
	if (i < tokens.length && CODE_TOKEN.test(tokens[i]) && !/^[Nn]/.test(tokens[i])) {
		head.push(upper(tokens[i]));
		i++;
	}

	// Remaining tokens: parameters, values, checksums, extra codes.
	// hardSpace units (extra code words, checksums) always keep a preceding space.
	const params: { text: string; hardSpace?: boolean }[] = [];
	while (i < tokens.length) {
		const tok = tokens[i];
		if (CODE_TOKEN.test(tok)) {
			params.push({ text: upper(tok), hardSpace: true });
			i++;
			continue;
		}
		if (PARAM_LETTER.test(tok) && /[A-Za-z]/.test(tok[0])) {
			const letter = upper(tok[0]);
			const rest = tok.slice(1);
			if (rest !== "") {
				// fused form: X10, X-5.5, X#500
				params.push({ text: letter + rest });
				i++;
			} else {
				// bare letter: look ahead for a value token
				const next = tokens[i + 1];
				const hasValue =
					next !== undefined &&
					!CODE_TOKEN.test(next) &&
					(VALUE_START.test(next) || next.startsWith("["));
				params.push({ text: hasValue ? letter + next : letter });
				i += hasValue ? 2 : 1;
			}
			continue;
		}
		// anything else (numbers, #vars, =, brackets, checksum...)
		params.push({ text: tok, hardSpace: tok.startsWith("*") });
		i++;
	}

	// Assemble: head tokens space-separated; params joined by parameterSpacing;
	// spaceAfterCode controls the gap between the code word and first parameter;
	// code words and checksums always keep a preceding space.
	const sep = opts.parameterSpacing === "spaced" ? " " : "";
	const headStr = head.join(" ");
	let result = headStr;
	let firstParam = true;
	for (const { text: unit, hardSpace } of params) {
		if (result === "") {
			result = unit;
			firstParam = false;
			continue;
		}
		const gap = hardSpace
			? " "
			: firstParam && head.length > 0
				? opts.spaceAfterCode
					? " "
					: ""
				: sep;
		result += gap + unit;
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

/** Formats a whole g-code document. */
export function formatGcode(text: string, opts: FormatOptions): string {
	const lines = text.split("\n");
	const depths = blockCommentDepths(text);
	const parsed = lines.map((line, idx) => {
		const trimmedEnd = opts.trimTrailingWhitespace ? line.replace(/[ \t]+$/, "") : line;
		// lines inside (...) block comments are left completely untouched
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
		// keep any (...) block comment tail verbatim (no re-casing/re-spacing)
		const parenIdx = split.code.indexOf("(");
		const codePart = parenIdx >= 0 ? split.code.slice(0, parenIdx) : split.code;
		const tail = parenIdx >= 0 ? split.code.slice(parenIdx).trim() : "";
		if (codePart.trim() === "" && tail !== "") {
			return { code: tail, comment: split.comment, alignable: false, untouched: false };
		}
		const code =
			formatCodePart(codePart, opts) + (tail !== "" ? (codePart.trim() !== "" ? " " : "") + tail : "");
		return { code, comment: split.comment, alignable: opts.alignComments && split.hasComment && code !== "", untouched: false };
	});

	// Align trailing comments per block of consecutive alignable lines
	const result: string[] = [];
	let block: number[] = [];
	const flush = () => {
		if (block.length === 0) {
			return;
		}
		const widths = block.map((idx) => formatted[idx].code.length);
		const auto = Math.max(...widths) + 1;
		const column = opts.commentColumn > 0 ? opts.commentColumn : auto;
		for (const idx of block) {
			const f = formatted[idx];
			const pad = Math.max(column - f.code.length, 1);
			result[idx] = f.code + " ".repeat(pad) + f.comment;
		}
		block = [];
	};

	for (let i = 0; i < formatted.length; i++) {
		const f = formatted[i];
		if (f.alignable) {
			block.push(i);
			result[i] = ""; // placeholder, filled by flush
		} else {
			flush();
			result[i] = [f.code, f.comment].filter(Boolean).join(f.code && f.comment ? " " : "");
		}
	}
	flush();

	let out = result.join("\n");
	if (out.length > 0 && !out.endsWith("\n")) {
		out += "\n";
	}
	return out;
}

export class GcodeFormattingProvider implements vscode.DocumentFormattingEditProvider {
	provideDocumentFormattingEdits(
		document: vscode.TextDocument,
		options: vscode.FormattingOptions,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.TextEdit[]> {
		const config = vscode.workspace.getConfiguration("gcode", document.uri);
		const opts: FormatOptions = {
			parameterSpacing: config.get<"compact" | "spaced">("format.parameterSpacing", "compact"),
			spaceAfterCode: config.get<boolean>("format.spaceAfterCode", true),
			uppercase: config.get<boolean>("format.uppercase", true),
			alignComments: config.get<boolean>("format.alignComments", true),
			commentColumn: config.get<number>("format.commentColumn", 0),
			trimTrailingWhitespace: config.get<boolean>("format.trimTrailingWhitespace", true),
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
