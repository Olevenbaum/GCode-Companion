/**
 * F2 rename for #-variables and N sequence numbers: renaming a variable
 * updates every #N occurrence; renaming a sequence number updates the
 * N... labels plus bare GOTO references (GOTO 100 / GOTO100).
 */
import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";

/** #-variable token. */
const VARIABLE = /#(\d+(?:\.\d+)?)(?![\d.])/g;
/** N sequence number not part of a larger token. */
const SEQUENCE = /(?<![A-Za-z])N(\d+)(?![\d.])/g;
/** GOTO targets: "GOTO N100" is covered by SEQUENCE; these are the bare/fused forms. */
const GOTO_NUMBER = /\bGOTO[ \t]*(\d+)(?![\d.])/gi;

/** A renameable #-variable or N-number token found at an offset. */
interface Token {
	/** full match text, e.g. "#500" or "N100" */
	text: string;
	/** digits part, e.g. "500" or "100" */
	number: string;
	start: number;
	end: number;
}

/**
 * Finds the #-variable or N-number token covering a document offset.
 *
 * @param masked comment/string-masked document text
 * @param offset document offset to test
 * @returns the token, or undefined
 */
function findToken(masked: string, offset: number): Token | undefined {
	VARIABLE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = VARIABLE.exec(masked)) !== null) {
		if (offset >= m.index && offset <= m.index + m[0].length) {
			return { text: m[0], number: m[1], start: m.index, end: m.index + m[0].length };
		}
	}
	SEQUENCE.lastIndex = 0;
	while ((m = SEQUENCE.exec(masked)) !== null) {
		if (offset >= m.index && offset <= m.index + m[0].length) {
			return { text: m[0], number: m[1], start: m.index, end: m.index + m[0].length };
		}
	}
	return undefined;
}

/**
 * The {@linkcode vscode.RenameProvider} registered for g-code files.
 * See the module doc for the token model.
 */
export class GcodeRenameProvider implements vscode.RenameProvider {
	/**
	 * Validates the rename position and returns the token's range plus
	 * the current text as placeholder.
	 *
	 * @param document document containing the token
	 * @param position cursor position
	 * @returns range + placeholder, or undefined when not renameable
	 */
	prepareRename(
		document: vscode.TextDocument,
		position: vscode.Position,
	): vscode.Range | { range: vscode.Range; placeholder: string } | undefined {
		const masked = maskCommentsAndStrings(document.getText());
		const token = findToken(masked, document.offsetAt(position));
		if (!token) {
			return undefined;
		}
		return {
			range: new vscode.Range(document.positionAt(token.start), document.positionAt(token.end)),
			placeholder: token.text,
		};
	}

	/**
	 * Computes the edits for a rename: all `#N` occurrences for variables,
	 * or N-labels plus bare GOTO numbers for sequence labels.
	 *
	 * @param document document containing the token
	 * @param position cursor position
	 * @param newName typed replacement ("#500"/"500" for variables, "N100"/"100" for sequences)
	 * @returns workspace edit, or undefined for invalid input
	 */
	provideRenameEdits(
		document: vscode.TextDocument,
		position: vscode.Position,
		newName: string,
	): vscode.WorkspaceEdit | undefined {
		const masked = maskCommentsAndStrings(document.getText());
		const token = findToken(masked, document.offsetAt(position));
		if (!token) {
			return undefined;
		}

		const edit = new vscode.WorkspaceEdit();
		if (token.text.startsWith("#")) {
			const num = /^#?(\d+(?:\.\d+)?)$/.exec(newName.trim())?.[1];
			if (!num) {
				return undefined;
			}
			const replacement = `#${num}`;
			VARIABLE.lastIndex = 0;
			let m: RegExpExecArray | null;
			while ((m = VARIABLE.exec(masked)) !== null) {
				if (m[1] === token.number) {
					edit.replace(
						document.uri,
						new vscode.Range(document.positionAt(m.index), document.positionAt(m.index + m[0].length)),
						replacement,
					);
				}
			}
			return edit;
		}

		const num = /^N?(\d+)$/.exec(newName.trim())?.[1];
		if (!num) {
			return undefined;
		}
		SEQUENCE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = SEQUENCE.exec(masked)) !== null) {
			if (m[1] === token.number) {
				edit.replace(
					document.uri,
					new vscode.Range(document.positionAt(m.index), document.positionAt(m.index + m[0].length)),
					`N${num}`,
				);
			}
		}
		GOTO_NUMBER.lastIndex = 0;
		while ((m = GOTO_NUMBER.exec(masked)) !== null) {
			if (m[1] === token.number) {
				const start = m.index + m[0].length - m[1].length;
				edit.replace(
					document.uri,
					new vscode.Range(document.positionAt(start), document.positionAt(start + m[1].length)),
					num,
				);
			}
		}
		return edit;
	}
}
