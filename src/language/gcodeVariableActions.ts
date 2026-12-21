import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";

const VARIABLE_TOKEN = /#\d+(?:\.\d+)?/g;
const VARIABLE_WORD = /#\d+(?:\.\d+)?/;

export interface VariableDeclaration {
	/** offset of the '#N' token in the document */
	offset: number;
	/** assigned expression, e.g. "100" or "#1+#2" */
	expr: string;
	/** 0-based line number of the assignment */
	line: number;
}

/** The #-variable token at the given position, if any. */
export function variableAt(
	document: vscode.TextDocument,
	position: vscode.Position,
): { name: string; range: vscode.Range } | undefined {
	const range = document.getWordRangeAtPosition(position, VARIABLE_WORD);
	return range ? { name: document.getText(range), range } : undefined;
}

/**
 * All `#name = …` assignments in the document, in document order.
 * Comments and strings are masked first so assignments inside them are
 * ignored; matches inside `;`/`()`/`[]` comments or conditions on the same
 * line are skipped.
 */
export function findVariableDeclarations(
	document: vscode.TextDocument,
	name: string,
): VariableDeclaration[] {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const assignRe = new RegExp(`${escaped}\\s*=`);
	const decls: VariableDeclaration[] = [];

	for (let i = 0; i < document.lineCount; i++) {
		const text = document.lineAt(i).text;
		const m = assignRe.exec(text);
		if (!m) {
			continue;
		}
		const semiIdx = text.indexOf(";");
		if (semiIdx >= 0 && semiIdx < m.index) {
			continue;
		}
		const openIdx = text.lastIndexOf("(", m.index);
		const closeIdx = text.lastIndexOf(")", m.index);
		if (openIdx > closeIdx) {
			continue;
		}
		const bOpen = text.lastIndexOf("[", m.index);
		const bClose = text.lastIndexOf("]", m.index);
		if (bOpen > bClose) {
			continue;
		}
		const after = text.slice(m.index + m[0].length);
		const exprMatch = /^[ \t]*([^;()]+)/.exec(after);
		decls.push({
			offset: document.offsetAt(new vscode.Position(i, m.index)),
			expr: (exprMatch?.[1] ?? "").trim(),
			line: i,
		});
	}
	return decls;
}

/** Declaration nearest before the use, falling back to the first one. */
export function findVariableInit(
	document: vscode.TextDocument,
	name: string,
	useOffset: number,
): VariableDeclaration | undefined {
	const decls = findVariableDeclarations(document, name);
	if (decls.length === 0) {
		return undefined;
	}
	let best = decls[0];
	for (const d of decls) {
		if (d.offset < useOffset) {
			best = d;
		} else {
			break;
		}
	}
	return best;
}

/** All occurrences of `#name` outside comments/strings, as document ranges. */
function variableReferences(document: vscode.TextDocument, name: string): vscode.Location[] {
	const masked = maskCommentsAndStrings(document.getText());
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const re = new RegExp(`${escaped}(?![\\d.])`, "g");
	const refs: vscode.Location[] = [];
	let m: RegExpExecArray | null;
	while ((m = re.exec(masked)) !== null) {
		refs.push(
			new vscode.Location(
				document.uri,
				new vscode.Range(
					document.positionAt(m.index),
					document.positionAt(m.index + m[0].length),
				),
			),
		);
	}
	return refs;
}

/** Reference provider so Shift+F12 / "Go to References" works on #variables. */
class GcodeVariableReferenceProvider implements vscode.ReferenceProvider {
	provideReferences(
		document: vscode.TextDocument,
		position: vscode.Position,
		_context: vscode.ReferenceContext,
		_token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Location[]> {
		const hit = variableAt(document, position);
		return hit ? variableReferences(document, hit.name) : undefined;
	}
}

const CONTEXT_KEY = "gcode.onVariable";

function refreshContextKey(): void {
	const editor = vscode.window.activeTextEditor;
	const doc = editor?.document;
	const onVar =
		!!doc &&
		doc.languageId === "gcode" &&
		!!variableAt(doc, editor.selection.active);
	void vscode.commands.executeCommand("setContext", CONTEXT_KEY, onVar);
}

/**
 * Registers the #-variable UX: a ReferenceProvider (Shift+F12), the
 * "Go to Variable Initialization" and "Find All References" context-menu
 * commands, and the `gcode.onVariable` context key that gates the menu.
 */
export function registerVariableActions(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.languages.registerReferenceProvider(
			{ language: "gcode" },
			new GcodeVariableReferenceProvider(),
		),
		vscode.commands.registerCommand("gcode.goToVariableInit", () => {
			const editor = vscode.window.activeTextEditor;
			const doc = editor?.document;
			if (!editor || !doc || doc.languageId !== "gcode") {
				return;
			}
			const hit = variableAt(doc, editor.selection.active);
			const decl = hit && findVariableInit(doc, hit.name, doc.offsetAt(hit.range.start));
			if (!decl) {
				vscode.window.showInformationMessage(
					"G-Code Companion: No assignment found for this variable in the file.",
				);
				return;
			}
			const pos = doc.positionAt(decl.offset);
			void vscode.window.showTextDocument(doc, {
				selection: new vscode.Range(pos, pos),
			});
		}),
		vscode.commands.registerCommand("gcode.findVariableReferences", () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor || editor.document.languageId !== "gcode") {
				return;
			}
			void vscode.commands.executeCommand("editor.action.goToReferences");
		}),
		vscode.window.onDidChangeTextEditorSelection(refreshContextKey),
		vscode.window.onDidChangeActiveTextEditor(refreshContextKey),
	);
	refreshContextKey();
}
