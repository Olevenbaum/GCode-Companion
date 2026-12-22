/**
 * Command: recomputes every per-line '*nn' checksum (XOR of the line's
 * characters before the '*', Fanuc/RS274 style) in the active G-code
 * document and reports how many were fixed.
 */
import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";

/**
 * Recomputes every per-line '*nn' checksum (XOR of the line's characters
 * before the '*', Fanuc/RS274 style) in the active G-code document.
 */
export async function recalculateChecksums(): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	const doc = editor?.document;
	if (!editor || !doc || doc.languageId !== "gcode") {
		vscode.window.showWarningMessage("G-Code Companion: Open a G-code file first.");
		return;
	}

	const rawLines = doc.getText().split("\n");
	const maskedLines = maskCommentsAndStrings(doc.getText()).split("\n");
	const edit = new vscode.WorkspaceEdit();
	let fixed = 0;

	for (let i = 0; i < rawLines.length; i++) {
		const line = rawLines[i];
		const STAR = /\*(\d+)/g;
		let m: RegExpExecArray | null;
		while ((m = STAR.exec(line)) !== null) {
			const star = m.index;
			if (maskedLines[i]?.[star] !== "*") {
				continue;
			}
			const tail = line.slice(star + m[0].length);
			if (!/^[ \t]*(;.*|\(.*)?$/.test(tail)) {
				continue;
			}
			let x = 0;
			for (let c = 0; c < star; c++) {
				x ^= line.charCodeAt(c);
			}
			const expected = parseInt(m[1], 10);
			if (x === expected) {
				continue;
			}
			edit.replace(
				doc.uri,
				new vscode.Range(new vscode.Position(i, star), new vscode.Position(i, star + m[0].length)),
				`*${x}`,
			);
			fixed++;
		}
	}

	if (fixed === 0) {
		vscode.window.showInformationMessage("G-Code Companion: All checksums are already correct.");
		return;
	}
	await vscode.workspace.applyEdit(edit);
	vscode.window.showInformationMessage(`G-Code Companion: Recalculated ${fixed} checksum(s).`);
}
