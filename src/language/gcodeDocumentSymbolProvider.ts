/**
 * Document-symbol extraction for g-code files: program number, #-variable
 * assignments, GOTO-targeted sequence labels, tool changes, subprogram and
 * macro calls, and program-end markers. Feeds the Outline view,
 * breadcrumbs and Ctrl+Shift+O.
 */
import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { normalizeCode } from "../dictionary/dictionaryService";

/** Program number at line start: "O123". */
const PROGRAM_NUMBER = /^\s*O(\d+)/;
/** #-variable assignment anywhere on a line. */
const VARIABLE_ASSIGN = /(?<![A-Za-z#])#(\d+(?:\.\d+)?)\s*=/g;
/** Sequence label at line start: "N100" (not followed by . or digit). */
const N_LABEL = /^\s*N(\d+)(?![\d.])/;
/** GOTO targets with optional N prefix: "GOTO N100" / "GOTO100". */
const GOTO_TARGET = /\bGOTO[ \t]*(?:N[ \t]*)?(\d+)/gi;
/** G/M/T code words. */
const CODE_WORD = /(?<![A-Za-z])[GMT]\d+(?:\.\d+)?/g;
/** T parameter (tool number). */
const T_PARAM = /(?<![A-Za-z])T(\d+)/;
/** P parameter (subprogram number). */
const P_PARAM = /(?<![A-Za-z])P(\d+)/;

/** Maximum length of a symbol's detail text before truncation. */
const MAX_DETAIL = 48;

/** Symbol categories mapped to VS Code {@linkcode vscode.SymbolKind}s. */
export type GcodeSymbolKind = "module" | "variable" | "number" | "event" | "function";

/** One extracted symbol before conversion to a {@linkcode vscode.DocumentSymbol}. */
export interface GcodeSymbol {
	name: string;
	detail?: string;
	kind: GcodeSymbolKind;
	/** 0-based line */
	line: number;
	/** character offsets within the line for the selection range */
	startChar: number;
	endChar: number;
}

/**
 * Collapses whitespace and truncates detail text to {@linkcode MAX_DETAIL}.
 *
 * @param text raw line fragment
 * @returns clipped single-line text
 */
function clip(text: string): string {
	const t = text.trim().replace(/\s+/g, " ");
	return t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1)}…` : t;
}

/**
 * Pure symbol extraction for G-code: program number, #-variable
 * assignments, sequence labels that are GOTO targets, tool changes,
 * subprogram/macro calls and program end markers. Comments are masked
 * out first so tokens inside them are ignored.
 */
export function collectGcodeSymbols(text: string): GcodeSymbol[] {
	const masked = maskCommentsAndStrings(text);
	const lines = masked.split("\n");

	const gotoTargets = new Set<string>();
	for (const m of masked.matchAll(GOTO_TARGET)) {
		gotoTargets.add(m[1]);
	}

	const symbols: GcodeSymbol[] = [];

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		const prog = PROGRAM_NUMBER.exec(line);
		if (prog) {
			symbols.push({
				name: `Program O${prog[1]}`,
				kind: "module",
				line: i,
				startChar: prog.index,
				endChar: prog.index + prog[0].length,
			});
		}

		for (const m of line.matchAll(VARIABLE_ASSIGN)) {
			const value = line.slice(m.index + m[0].length).split(/\s+#\d|[;()]/)[0];
			symbols.push({
				name: `#${m[1]}`,
				detail: clip(`= ${value}`),
				kind: "variable",
				line: i,
				startChar: m.index,
				endChar: m.index + m[0].length,
			});
		}

		const nLabel = N_LABEL.exec(line);
		if (nLabel && gotoTargets.has(nLabel[1])) {
			symbols.push({
				name: `N${nLabel[1]}`,
				detail: "branch target",
				kind: "number",
				line: i,
				startChar: nLabel.index,
				endChar: nLabel.index + nLabel[0].length,
			});
		}

		const codeHits = [...line.matchAll(CODE_WORD)].map((c) => ({
			norm: normalizeCode(c[0]),
			index: c.index!,
			word: c[0],
		}));
		const at = (norm: string) => codeHits.find((c) => c.norm === norm);

		const tool = at("M6");
		if (tool) {
			const t = T_PARAM.exec(line);
			symbols.push({
				name: "Tool change",
				detail: t ? `T${t[1]}` : undefined,
				kind: "event",
				line: i,
				startChar: tool.index,
				endChar: tool.index + tool.word.length,
			});
		}
		const sub = at("M98");
		if (sub) {
			const p = P_PARAM.exec(line);
			symbols.push({
				name: "Subprogram call",
				detail: p ? `P${p[1]}` : undefined,
				kind: "function",
				line: i,
				startChar: sub.index,
				endChar: sub.index + sub.word.length,
			});
		}
		const macro = at("G65");
		if (macro) {
			symbols.push({
				name: "Macro call",
				kind: "function",
				line: i,
				startChar: macro.index,
				endChar: macro.index + macro.word.length,
			});
		}
		const end = at("M2") ?? at("M30");
		if (end) {
			symbols.push({
				name: "Program end",
				kind: "event",
				line: i,
				startChar: end.index,
				endChar: end.index + end.word.length,
			});
		}
	}

	return symbols;
}

/**
 * Document symbols for G-code — feeds the Outline view, breadcrumbs and
 * "Go to Symbol" (Ctrl+Shift+O).
 */
export class GcodeDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
	/**
	 * Returns outline symbols for a g-code document.
	 *
	 * @param document document to scan
	 * @param token cancellation token
	 * @returns document symbols
	 */
	provideDocumentSymbols(
		document: vscode.TextDocument,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.DocumentSymbol[]> {
		const kindMap: Record<GcodeSymbolKind, vscode.SymbolKind> = {
			module: vscode.SymbolKind.Module,
			variable: vscode.SymbolKind.Variable,
			number: vscode.SymbolKind.Number,
			event: vscode.SymbolKind.Event,
			function: vscode.SymbolKind.Function,
		};
		return collectGcodeSymbols(document.getText()).map((s) => {
			const lineText = document.lineAt(s.line);
			const range = new vscode.Range(s.line, 0, s.line, lineText.text.length);
			const selection = new vscode.Range(s.line, s.startChar, s.line, s.endChar);
			return new vscode.DocumentSymbol(s.name, s.detail ?? "", kindMap[s.kind], range, selection);
		});
	}
}
