import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";

/**
 * Ensures the file is wrapped in the active profile's program markers
 * (e.g. Fanuc controls want the program enclosed in '%' lines).
 * Idempotent: existing markers are detected and not duplicated.
 */
export async function applyProgramMarkers(service: DictionaryService): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor || editor.document.languageId !== "gcode") {
		vscode.window.showWarningMessage("G-Code Companion: Open a G-code file first.");
		return;
	}
	const doc = editor.document;
	const fmt = service.profileFormat(doc);
	const start = fmt.programStart?.trim();
	const end = fmt.programEnd?.trim();
	if (!start && !end) {
		vscode.window.showInformationMessage(
			"G-Code Companion: the active profile defines no program markers.",
		);
		return;
	}

	// First/last non-blank lines decide whether markers are already present.
	let firstIdx = -1;
	let lastIdx = -1;
	for (let i = 0; i < doc.lineCount; i++) {
		if (doc.lineAt(i).text.trim() !== "") {
			if (firstIdx < 0) {
				firstIdx = i;
			}
			lastIdx = i;
		}
	}
	const hasStart = start !== undefined && firstIdx >= 0 && doc.lineAt(firstIdx).text.trim() === start;
	const hasEnd = end !== undefined && lastIdx >= 0 && doc.lineAt(lastIdx).text.trim() === end;

	if (hasStart && hasEnd) {
		vscode.window.showInformationMessage("G-Code Companion: program markers already present.");
		return;
	}

	await editor.edit((edit) => {
		if (firstIdx < 0) {
			// empty file: write both markers
			const body = [start, end].filter(Boolean).join("\n");
			edit.insert(new vscode.Position(0, 0), body + "\n");
			return;
		}
		if (start && !hasStart) {
			edit.insert(new vscode.Position(0, 0), start + "\n");
		}
		if (end && !hasEnd) {
			const lastLine = doc.lineAt(doc.lineCount - 1);
			const endsWithNewline = lastLine.text === "" && doc.lineCount > 1;
			const pos = endsWithNewline
				? new vscode.Position(doc.lineCount - 1, 0)
				: new vscode.Position(doc.lineCount - 1, lastLine.text.length);
			edit.insert(pos, (endsWithNewline ? "" : "\n") + end + "\n");
		}
	});
	vscode.window.showInformationMessage("G-Code Companion: program markers applied.");
}
