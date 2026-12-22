import * as vscode from "vscode";

/** Lines that never get a sequence number: blank, comment-only, % markers. */
function isSkippable(line: string): boolean {
	const t = line.trim();
	return t === "" || t.startsWith(";") || t.startsWith("(") || t === "%";
}

/** A tool-change line: M6/M06 or a T word. */
function isToolChange(line: string): boolean {
	return /\bM0?6\b|\bT\d+\b/.test(line);
}

/**
 * Adds or replaces N sequence numbers. Existing leading "N123" is stripped
 * first, so running the command twice renumbers cleanly.
 */
export async function addLineNumbers(): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor || editor.document.languageId !== "gcode") {
		vscode.window.showWarningMessage("G-Code Companion: Open a G-code file first.");
		return;
	}
	const config = vscode.workspace.getConfiguration("gcode", editor.document.uri);

	const modePick = await vscode.window.showQuickPick(
		[
			{ label: "Every code line", description: "N10, N20, N30 ... on each line", mode: "every" as const },
			{
				label: "Tool changes only",
				description: "Number only M6/T tool-change lines",
				mode: "toolChange" as const,
			},
		],
		{ placeHolder: "Where should sequence numbers be added?" },
	);
	if (!modePick) {
		return;
	}
	const mode = modePick.mode;

	const start = await vscode.window.showInputBox({
		prompt: "First sequence number",
		value: String(config.get<number>("lineNumbering.start", 10)),
		validateInput: (v) => (/^\d+$/.test(v.trim()) ? undefined : "Enter a positive integer"),
	});
	if (start === undefined) {
		return;
	}
	const increment = await vscode.window.showInputBox({
		prompt: "Increment between numbers",
		value: String(config.get<number>("lineNumbering.increment", 10)),
		validateInput: (v) => (/^\d+$/.test(v.trim()) && parseInt(v, 10) > 0 ? undefined : "Enter a positive integer"),
	});
	if (increment === undefined) {
		return;
	}

	let n = parseInt(start.trim(), 10);
	const step = parseInt(increment.trim(), 10);
	const doc = editor.document;

	await editor.edit((edit) => {
		for (let i = 0; i < doc.lineCount; i++) {
			const line = doc.lineAt(i);
			if (isSkippable(line.text)) {
				continue;
			}
			if (mode === "toolChange" && !isToolChange(line.text)) {
				continue;
			}
			// Strip an existing leading N-number (with its whitespace), keep indent.
			const m = /^([ \t]*)(?:N[\d.]+[ \t]*)?/.exec(line.text)!;
			const rest = line.text.slice(m[0].length);
			if (rest.trim() === "") {
				continue;
			}
			const range = new vscode.Range(i, 0, i, m[0].length);
			edit.replace(range, `${m[1]}N${n} `);
			n += step;
		}
	});
}

/** Removes leading N sequence numbers from every line. */
export async function removeLineNumbers(): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	if (!editor || editor.document.languageId !== "gcode") {
		vscode.window.showWarningMessage("G-Code Companion: Open a G-code file first.");
		return;
	}
	const doc = editor.document;
	await editor.edit((edit) => {
		for (let i = 0; i < doc.lineCount; i++) {
			const line = doc.lineAt(i);
			// Keep leading indent; remove "N123" and the whitespace after it.
			const m = /^([ \t]*)N[\d.]+[ \t]*/.exec(line.text);
			if (m) {
				edit.delete(new vscode.Range(i, m[1].length, i, m[0].length));
			}
		}
	});
}
