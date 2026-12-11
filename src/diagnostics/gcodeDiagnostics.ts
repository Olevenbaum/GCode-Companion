import * as vscode from "vscode";

const VARIABLE = /#(\d+(?:\.\d+)?)/g;

/**
 Marks #-variables that are used before they are assigned in the same file.
 Comments (...) and ; comments as well as "strings" are masked out first so
 tokens inside them are ignored.
 */
export class GcodeDiagnostics implements vscode.Disposable {
	private readonly collection = vscode.languages.createDiagnosticCollection("gcode-companion");
	private readonly disposables: vscode.Disposable[] = [];

	constructor() {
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
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration("gcode.warnUndeclaredVariables")) {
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
		const enabled = vscode.workspace
			.getConfiguration("gcode", doc.uri)
			.get<boolean>("warnUndeclaredVariables", true);
		if (!enabled) {
			this.collection.delete(doc.uri);
			return;
		}

		const masked = this.maskCommentsAndStrings(doc.getText());
		const diagnostics: vscode.Diagnostic[] = [];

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
				const range = new vscode.Range(
					doc.positionAt(m.index),
					doc.positionAt(m.index + m[0].length),
				);
				diagnostics.push(
					new vscode.Diagnostic(
						range,
						`Variable #${m[1]} is used before it is assigned in this file`,
						vscode.DiagnosticSeverity.Warning,
					),
				);
			}
		}

		this.collection.set(doc.uri, diagnostics);
	}

	/**
	 * Returns the text with comment and string contents replaced by spaces
	 * (newlines preserved) so regex offsets still map to document positions.
	 */
	private maskCommentsAndStrings(text: string): string {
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
}
