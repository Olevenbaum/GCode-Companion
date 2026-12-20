import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { parameterIssues, selectorIssues } from "../dictionary/variantSelection";
import { modalGroupLabel } from "../dictionary/modalGroups";
import { checkModalState } from "./modalChecks";

const VARIABLE = /#(\d+(?:\.\d+)?)/g;

/**
 * Returns the text with comment and string contents replaced by spaces
 * (newlines preserved) so regex offsets still map to document positions.
 */
export function maskCommentsAndStrings(text: string): string {
	const chars = text.split("");
	let i = 0;
	let parenDepth = 0;
	let inString = false;
	while (i < chars.length) {
		const c = chars[i];
		const next = chars[i + 1];
		if (inString) {
			if (c === '"') {
				inString = false;
			} else if (c !== "\n") {
				chars[i] = " ";
			}
			i++;
			continue;
		}
		if (parenDepth > 0) {
			if (c === "(") {
				parenDepth++;
			} else if (c === ")") {
				parenDepth--;
			}
			if (c !== "\n") {
				chars[i] = " ";
			}
			i++;
			continue;
		}
		if (c === ";") {
			// line comment: blank until newline
			while (i < chars.length && chars[i] !== "\n") {
				chars[i] = " ";
				i++;
			}
			continue;
		}
		if (c === "(") {
			parenDepth = 1;
			chars[i] = " ";
			i++;
			continue;
		}
		if (c === '"') {
			inString = true;
			chars[i] = " ";
			i++;
			continue;
		}
		i++;
	}
	return chars.join("");
}

/**
 Marks #-variables that are used before they are assigned in the same file.
 Comments (...) and ; comments as well as "strings" are masked out first so
 tokens inside them are ignored.
 */
export class GcodeDiagnostics implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection("gcode-companion");
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly dictionary: DictionaryService) {
		const refresh = (doc: vscode.TextDocument) => {
			if (doc.languageId === "gcode") {
				this.update(doc);
			}
		};
		this.disposables.push(
			vscode.workspace.onDidOpenTextDocument(refresh),
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.contentChanges.length > 0) {
					refresh(e.document);
				}
			}),
			vscode.workspace.onDidCloseTextDocument((doc) => this.collection.delete(doc.uri)),
			dictionary.onDidChange(() => {
				for (const doc of vscode.workspace.textDocuments) {
					if (doc.languageId === "gcode") {
						this.update(doc);
					}
				}
			}),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (
					e.affectsConfiguration("gcode.warnUndeclaredVariables") ||
					e.affectsConfiguration("gcode.warnSyntaxErrors") ||
					e.affectsConfiguration("gcode.warnUnknownParameters") ||
					e.affectsConfiguration("gcode.validateChecksums") ||
					e.affectsConfiguration("gcode.warnModalState")
				) {
					for (const doc of vscode.workspace.textDocuments) {
						if (doc.languageId === "gcode") {
							this.update(doc);
						}
					}
				}
			}),
		);
		for (const doc of vscode.workspace.textDocuments) {
			refresh(doc);
		}
	}

	dispose(): void {
		this.collection.dispose();
		this.disposables.forEach((d) => d.dispose());
	}

	private update(doc: vscode.TextDocument): void {
		const config = vscode.workspace.getConfiguration("gcode", doc.uri);
		const warnVars = config.get<boolean>("warnUndeclaredVariables", true);
		const warnSyntax = config.get<boolean>("warnSyntaxErrors", true);
		const warnParams = config.get<boolean>("warnUnknownParameters", true);
		const validateSums = config.get<boolean>("validateChecksums", true);
		const warnModal = config.get<boolean>("warnModalState", true);
		if (!warnVars && !warnSyntax && !warnParams && !validateSums && !warnModal) {
			this.collection.delete(doc.uri);
			return;
		}

		const masked = maskCommentsAndStrings(doc.getText());
		const diagnostics: vscode.Diagnostic[] = [];
		const report = (
			start: number,
			end: number,
			message: string,
			severity: vscode.DiagnosticSeverity,
		) => {
			diagnostics.push(
				new vscode.Diagnostic(
					new vscode.Range(doc.positionAt(start), doc.positionAt(end)),
					message,
					severity,
				),
			);
		};
		// Concrete syntax/structure problems are errors; heuristic
		// modal-state findings stay warnings.
		const error = (start: number, end: number, message: string) =>
			report(start, end, message, vscode.DiagnosticSeverity.Error);
		const warn = (start: number, end: number, message: string) =>
			report(start, end, message, vscode.DiagnosticSeverity.Warning);

		if (warnVars) {
			this.checkVariables(masked, error);
		}
		if (warnSyntax) {
			this.checkSyntax(masked, error);
			this.checkSelectors(masked, error, doc);
			this.checkLineStructure(masked, error, this.dictionary.profileFormat?.(doc).allowMultipleMCodes === true, doc);
		}
		if (warnParams) {
			this.checkParameters(masked, error, doc);
		}
		if (validateSums) {
			this.checkChecksums(doc, masked, error);
		}
		if (warnModal) {
			checkModalState(masked, warn, (code) => this.dictionary.modalCodeInfo(code, doc));
		}

		this.collection.set(doc.uri, diagnostics);
	}

	/** Warns on #-variables used before their first assignment in the file. */
	private checkVariables(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
	): void {
		// First pass: positions of all declarations (#N = ...)
		const declaredAt = new Map<string, number>();
		VARIABLE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = VARIABLE.exec(masked)) !== null) {
			const after = masked.slice(m.index + m[0].length);
			if (/^\s*=/.test(after) && !declaredAt.has(m[1])) {
				declaredAt.set(m[1], m.index);
			}
		}

		// Second pass: warn on uses that precede the declaration (or have none)
		VARIABLE.lastIndex = 0;
		while ((m = VARIABLE.exec(masked)) !== null) {
			const after = masked.slice(m.index + m[0].length);
			if (/^\s*=/.test(after)) {
				continue; // this occurrence is the declaration itself
			}
			const declared = declaredAt.get(m[1]);
			if (declared === undefined || declared > m.index) {
				warn(m.index, m.index + m[0].length, `Variable #${m[1]} is used before it is assigned in this file`);
			}
		}
	}

	/**
	 * Warns on malformed syntax: N numbers that aren't positive integers,
	 * G/M/T code words without a number, and '#' not followed by digits.
	 */
	private checkSyntax(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
	): void {
		// N sequence numbers: "N10" ok; "N", "N-5", "N10.5", "N0" warn.
		// Skip matches that are actually words (next char is a letter).
		const N_TOKEN = /\bN[ \t]*[-+]?\d*\.?\d*/g;
		let m: RegExpExecArray | null;
		while ((m = N_TOKEN.exec(masked)) !== null) {
			const end = m.index + m[0].length;
			// A letter directly after 'N' means this is a word (e.g. "NA"),
			// not a sequence number. "N G1" still warns: the space breaks it.
			if (/[A-Za-z]/.test(masked[m.index + 1] ?? "")) {
				continue;
			}
			const num = /[-+]?\d*\.?\d*$/.exec(m[0])?.[0] ?? "";
			if (!/^\d+$/.test(num)) {
				warn(m.index, end, "Sequence number must be a positive integer (e.g. N10)");
			} else if (parseInt(num, 10) === 0) {
				warn(m.index, end, "Sequence number must be positive — N0 is not valid");
			}
		}

		// G/M/T code words must be followed by a number. Skip alphabetic
		// words (GOTO, TOOL, MOD, TAN...) — a letter directly after means word.
		const CODE_LETTER = /\b[GMT]/g;
		while ((m = CODE_LETTER.exec(masked)) !== null) {
			const next = masked[m.index + 1];
			if (next !== undefined && /[A-Za-z]/.test(next)) {
				continue; // fused word like GOTO or TOOL
			}
			const rest = masked.slice(m.index + 1);
			const k = /^[ \t]*/.exec(rest)![0].length;
			const afterSpace = rest[k];
			if (afterSpace !== undefined && /[A-Za-z]/.test(afterSpace)) {
				// "G X5": code letter, space, then a letter -> missing number
				warn(m.index, m.index + 1, `'${m[0]}' code is missing its number (e.g. ${m[0]}1, ${m[0]}81)`);
			} else if (afterSpace === undefined || !/[\d.#]/.test(afterSpace)) {
				warn(m.index, m.index + 1, `'${m[0]}' code is missing its number (e.g. ${m[0]}1, ${m[0]}81)`);
			}
		}

		// '#' must be followed by a variable number
		const HASH = /#(?!\d)/g;
		while ((m = HASH.exec(masked)) !== null) {
			warn(m.index, m.index + 1, "'#' must be followed by a variable number (e.g. #500)");
		}

		this.checkGoto(masked, warn);
	}

	/**
	 * GOTO must be followed by a sequence number, and that number must be
	 * defined by an N... line somewhere in the file. N numbers that are
	 * themselves GOTO targets don't count as definitions.
	 */
	private checkGoto(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
	): void {
		// Collect defined sequence numbers (N100, but not N20.5 fragments
		// and not the N of a GOTO target itself); warn on duplicates
		const defined = new Set<string>();
		const seenAt = new Map<string, number>();
		const N_DEF = /\bN(\d+)(?![\d.])/g;
		let m: RegExpExecArray | null;
		while ((m = N_DEF.exec(masked)) !== null) {
			const before = masked.slice(Math.max(0, m.index - 40), m.index);
			if (/\bGOTO[ \t]*$/i.test(before)) {
				continue;
			}
			if (seenAt.has(m[1])) {
				warn(m.index, m.index + m[0].length, `Sequence number N${m[1]} is defined more than once`);
			} else {
				seenAt.set(m[1], m.index);
			}
			defined.add(m[1]);
		}

		// GOTO may fuse with its number (GOTO10) or take N100 / bare 100
		const GOTO = /\bGOTO(?=[\d\s]|$)/gi;
		while ((m = GOTO.exec(masked)) !== null) {
			let i = m.index + m[0].length;
			while (masked[i] === " " || masked[i] === "\t") {
				i++;
			}
			const target = /^(?:N[ \t]*)?(\d+)/.exec(masked.slice(i));
			if (!target) {
				warn(m.index, m.index + m[0].length, "GOTO must be followed by a sequence number (e.g. GOTO N100)");
			} else if (!defined.has(target[1])) {
				warn(i, i + target[0].length, `GOTO target N${target[1]} is not defined in this file`);
			}
		}
	}

	/**
	 * Warns when a variant-selector parameter (e.g. P2) carries a value that
	 * can't select a variant: decimals, leading zeros or negatives. Only
	 * applies to codes whose dictionary variants declare a selector, so
	 * ordinary P parameters (dwell times etc.) are unaffected.
	 */
	private checkSelectors(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
		doc: vscode.TextDocument,
	): void {
		let pos = 0;
		for (const line of masked.split("\n")) {
			const codeMatch = [...line.matchAll(/[GMTgmt]\d*(?:\.\d+)?/g)].at(-1);
			if (codeMatch) {
				const entry = this.dictionary.lookup(normalizeCode(codeMatch[0]), doc);
				if (entry) {
					for (const issue of selectorIssues(line, entry)) {
						warn(
							pos + issue.start,
							pos + issue.end,
							`Selector parameter ${issue.param}${issue.value} for ${entry.code} must be a plain integer (e.g. ${issue.param}2)`,
						);
					}
				}
			}
			pos += line.length + 1;
		}
	}

	/**
	 * Warns when line parameters don't match the dictionary documentation:
	 * selector values matching no variant, and parameter letters that aren't
	 * documented for the code at all.
	 */
	private checkParameters(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
		doc: vscode.TextDocument,
	): void {
		let pos = 0;
		for (const line of masked.split("\n")) {
			// Params belong to the last code word on the line (G90 G0 X0 -> G0)
			const codeMatch = [...line.matchAll(/[GMTgmt]\d*(?:\.\d+)?/g)].at(-1);
			if (codeMatch) {
				const entry = this.dictionary.lookup(normalizeCode(codeMatch[0]), doc);
				if (entry) {
					for (const issue of parameterIssues(line, entry)) {
						warn(pos + issue.start, pos + issue.end, issue.message);
					}
				}
			}
			pos += line.length + 1;
		}
	}

	/**
	 * Warns on line-structure violations: more than one M code per line
	 * (unless the active profile sets format.allowMultipleMCodes) and
	 * multiple G codes belonging to the same modal group.
	 */
	private checkLineStructure(
		masked: string,
		warn: (start: number, end: number, message: string) => void,
		allowMultipleMCodes: boolean,
		doc: vscode.TextDocument,
	): void {
		let pos = 0;
		for (const line of masked.split("\n")) {
			// (?<![A-Za-z]) keeps fused forms like N10G1 / M30T2 working while
			// skipping words such as GOTO or LOG4. T codes are not collected.
			const codes = [...line.matchAll(/(?<![A-Za-z])[GMgm]\d+(?:\.\d+)?/g)];

			const mCodes = codes.filter((c) => /[Mm]/.test(c[0][0]));
			if (!allowMultipleMCodes && mCodes.length > 1) {
				const first = mCodes[0];
				const last = mCodes[mCodes.length - 1];
				warn(
					pos + first.index!,
					pos + last.index! + last[0].length,
					"Multiple M codes on one line — most controls only accept one M code per line",
				);
			}

			const seenGroups = new Map<number, string>();
			for (const c of codes) {
				if (!/[Gg]/.test(c[0][0])) {
					continue;
				}
				const entry = this.dictionary.lookup(normalizeCode(c[0]), doc);
				const group = entry?.group;
				if (group === undefined) {
					continue;
				}
				const prev = seenGroups.get(group);
				if (prev !== undefined) {
					warn(
						pos + c.index!,
						pos + c.index! + c[0].length,
						`${entry!.code} and ${prev} are both ${modalGroupLabel(group)} — only one G code per modal group per line`,
					);
				} else {
					seenGroups.set(group, entry!.code);
				}
			}
			pos += line.length + 1;
		}
	}

	/**
	 * Validates per-line '*nn' checksums: XOR of all characters before the
	 * '*' on the same line, compared as a decimal number (Fanuc/RS274 style).
	 */
	private checkChecksums(
		doc: vscode.TextDocument,
		masked: string,
		warn: (start: number, end: number, message: string) => void,
	): void {
		const raw = doc.getText();
		const rawLines = raw.split("\n");
		const maskedLines = masked.split("\n");
		let pos = 0;
		for (let i = 0; i < maskedLines.length; i++) {
			const star = maskedLines[i].indexOf("*");
			if (star >= 0) {
				const lineStart = pos;
				const before = rawLines[i].slice(0, star);
				const sumMatch = /^\*(\d+)/.exec(rawLines[i].slice(star));
				if (sumMatch) {
					let x = 0;
					for (let c = 0; c < before.length; c++) {
						x ^= before.charCodeAt(c);
					}
					const expected = parseInt(sumMatch[1], 10);
					if (x !== expected) {
						warn(
							lineStart + star,
							lineStart + star + sumMatch[0].length,
							`Checksum *${sumMatch[1]} does not match — expected *${x} (XOR of line)`,
						);
					}
				}
			}
			pos += maskedLines[i].length + 1;
		}
	}
}
