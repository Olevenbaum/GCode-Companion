/**
 * #-variable language features: token lookup, assignment/reference
 * scanning, go-to-initialization and find-references commands.
 */
import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";

/** All #-variable tokens (for masked-text scans). */
const VARIABLE_TOKEN = /#\d+(?:\.\d+)?/g;
/** A single #-variable token usable as a word range. */
const VARIABLE_WORD = /#\d+(?:\.\d+)?/;

/** A `#name = …` assignment location in a document. */
export interface VariableDeclaration {
	/** offset of the '#N' token in the document */
	offset: number;
	/** assigned expression, e.g. "100" or "#1+#2" */
	expr: string;
	/** 0-based line number of the assignment */
	line: number;
}

/**
 * The #-variable token at the given position, if any.
 *
 * @param document document to inspect
 * @param position cursor position
 * @returns variable name and range, or undefined
 */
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
export function findVariableDeclarations(document: vscode.TextDocument, name: string): VariableDeclaration[] {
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

/**
 * Finds the declaration nearest before the use, falling back to the first one.
 *
 * @param document document to scan
 * @param name variable name like "#500"
 * @param useOffset document offset of the use site
 * @returns declaration, or undefined
 */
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

/**
 * All occurrences of `#name` outside comments/strings, as document ranges.
 *
 * @param document document to scan
 * @param name variable name like "#500"
 * @returns reference locations
 */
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
				new vscode.Range(document.positionAt(m.index), document.positionAt(m.index + m[0].length)),
			),
		);
	}
	return refs;
}

/** Reference provider so Shift+F12 / "Go to References" works on #variables. */
class GcodeVariableReferenceProvider implements vscode.ReferenceProvider {
	/**
	 * Returns all `#name` references when the position is on a variable.
	 *
	 * @param document document containing the position
	 * @param position cursor position
	 * @param _context reference context (unused)
	 * @param _token cancellation token (unused)
	 * @returns reference locations, or undefined
	 */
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

/** Context key set while the cursor is on a #-variable (gates menu items). */
const CONTEXT_KEY = "gcode.onVariable";

/**
 * Updates {@linkcode CONTEXT_KEY} from the active editor's cursor position.
 */
function refreshContextKey(): void {
	const editor = vscode.window.activeTextEditor;
	const doc = editor?.document;
	const onVar = !!doc && doc.languageId === "gcode" && !!variableAt(doc, editor.selection.active);
	void vscode.commands.executeCommand("setContext", CONTEXT_KEY, onVar);
}

/**
 * Registers the #-variable UX: a ReferenceProvider (Shift+F12), the
 * "Go to Variable Initialization" and "Find All References" context-menu
 * commands, and the `gcode.onVariable` context key that gates the menu.
 */
export function registerVariableActions(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.languages.registerReferenceProvider({ language: "gcode" }, new GcodeVariableReferenceProvider()),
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
