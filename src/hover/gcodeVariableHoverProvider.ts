import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { resolveLineTerminator } from "../format/gcodeFormatter";
import { ModalTrackerCache } from "../semantic/modalTrackers";
import { findVariableDeclarations, variableAt } from "../language/gcodeVariableActions";
import { escapeMarkdown } from "../markdown";

interface Declaration {
	/** offset of the '#N' token in the document */
	offset: number;
	/** assigned expression, e.g. "100" or "#1+#2" */
	expr: string;
	/** 0-based line number of the assignment */
	line: number;
	/** description found in a comment, if any */
	comment?: string;
}

/**
 * Hover provider for #-variables: shows the assigned expression and a
 * description taken from a comment on the assignment line or the comment
 * line directly above it.
 */
export class GcodeVariableHoverProvider implements vscode.HoverProvider {
	constructor(
		private readonly dictionary: DictionaryService,
		private readonly trackerCache?: ModalTrackerCache,
	) {}

	provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Hover> {
		const hit = variableAt(document, position);
		if (!hit) {
			return undefined;
		}
		const decl = this.findDeclaration(document, hit.name, document.offsetAt(hit.range.start));
		const unit = this.unitsAt(document, position.line);

		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${hit.name}**\n\n`);
		if (decl) {
			const expr = decl.expr.replace(/`/g, "");
			let assigned = `\`${expr}\``;
			if (unit) {
				assigned = /^[+-]?\d+(\.\d+)?$/.test(expr)
					? `\`${expr} ${unit}\``
					: `\`${expr}\` (${unit})`;
			}
			md.appendMarkdown(`Assigned: ${assigned}\n\n`);
			if (decl.comment) {
				md.appendMarkdown(`${escapeMarkdown(decl.comment)}\n\n`);
			} else {
				md.appendMarkdown(`*No description found — add a \`;\` or \`()\` comment on or above the assignment.*\n\n`);
			}
		} else {
			md.appendMarkdown(`*No assignment found in this file.*\n\n`);
		}
		return new vscode.Hover(md);
	}

	/** Active units ("mm"/"in") at the hovered line, if G20/G21 was seen. */
	private unitsAt(document: vscode.TextDocument, line: number): string | undefined {
		const units = this.trackerCache?.trackerFor(document)?.stateAtLine(line).units;
		return units === "mm" ? "mm" : units === "inch" ? "in" : undefined;
	}

	/** Finds the declaration nearest before the use, falling back to the first one. */
	private findDeclaration(
		document: vscode.TextDocument,
		name: string,
		useOffset: number,
	): Declaration | undefined {
		const decls = findVariableDeclarations(document, name);
		if (decls.length === 0) {
			return undefined;
		}
		let best = decls[0];
		for (const d of decls) {
			if (d.offset < useOffset) {
				best = d; // keep the last one before the use
			} else {
				break;
			}
		}
		return {
			...best,
			comment: this.lineComment(document.lineAt(best.line).text, best.line, document),
		};
	}

	/** Extracts a description from a comment on the line or the line above. */
	private lineComment(line: string, lineIndex: number, document: vscode.TextDocument): string | undefined {
		// trailing ; comment
		const semi = line.indexOf(";");
		if (semi >= 0) {
			const c = line.slice(semi + 1).trim();
			if (c) {
				return c;
			}
		}
		// (...) comment anywhere on the line
		const paren = /\(([^)]*)\)/.exec(line);
		if (paren && paren[1].trim()) {
			return paren[1].trim();
		}
		// comment-only line directly above
		if (lineIndex > 0) {
			let above = document.lineAt(lineIndex - 1).text.trim();
			// Profiles may append a line terminator to comment-only lines
			// (e.g. ";"), which would otherwise break the ()-comment match.
			const term = resolveLineTerminator(this.dictionary.profileFormat(document).lineTerminator);
			const commentTerm = term?.comment ?? "";
			if (commentTerm && above.endsWith(commentTerm)) {
				above = above.slice(0, -commentTerm.length).trimEnd();
			}
			if (above.startsWith(";")) {
				const c = above.slice(1).trim();
				if (c) {
					return c;
				}
			} else if (above.startsWith("(") && above.endsWith(")")) {
				const c = above.slice(1, -1).trim();
				if (c) {
					return c;
				}
			}
		}
		return undefined;
	}
}
