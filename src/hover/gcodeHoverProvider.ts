import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry, CodeVariant } from "../dictionary/types";
import { parseParamValues, selectVariant, selectorLabel, selectorParams, effectiveParams, paramRequired } from "../dictionary/variantSelection";
import { MODAL_GROUPS } from "../dictionary/modalGroups";
import { compareCodes } from "../dictionary/codeOrder";
import { escapeMarkdown } from "../markdown";

const CODE_AT = /[GMTgmt]\d*(\.\d+)?/g;

/**
 * Hover provider for G/M/T codes. Picks the variant matching the line's
 * parameter values and renders the winning dictionary layer via `lookup()`.
 */
export class GcodeHoverProvider implements vscode.HoverProvider {
	constructor(private readonly dictionary: DictionaryService) {}

	provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Hover> {
		// Scan the whole line so codes with decimals (G68.2) match fully —
		// getWordRangeAtPosition splits at the dot and would only see "G68".
		const line = document.lineAt(position.line).text;
		let range: vscode.Range | undefined;
		let code = "";
		for (const m of line.matchAll(CODE_AT)) {
			const start = m.index ?? 0;
			const end = start + m[0].length;
			if (position.character >= start && position.character <= end) {
				range = new vscode.Range(position.line, start, position.line, end);
				code = m[0];
				break;
			}
		}
		if (!range) {
			return undefined;
		}
		const entry = this.dictionary.lookup(normalizeCode(code), document);
		if (!entry) {
			return undefined;
		}

		// Parameter values on the rest of the line select the variant (P2 etc.)
		const tail = line.slice(range.end.character).split(/[;(]/)[0];
		const params = parseParamValues(tail);
		// Pass the full code range (e.g. all of G68.2) so VS Code highlights
		// the whole token instead of just the word under the cursor.
		return new vscode.Hover(this.markdown(entry, params), range);
	}

	private markdown(entry: CodeEntry, params: Map<string, string>): vscode.MarkdownString {
		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${entry.code}** — ${entry.description}\n\n`);

		const selection = selectVariant(entry, params);
		// Variant-specific docs only apply when a selector value actually
		// matched on this line — otherwise show the full parameter set.
		const variant = selection?.matched ? selection.variant : undefined;
		// Variant docs layer over the entry's parameter specs
		const paramSpecs = effectiveParams(entry, variant);

		if (variant && selection) {
			const sel = variant.selector ? ` — selected by \`${selectorLabel(variant.selector)}\`` : "";
			md.appendMarkdown(`**Variant:** ${variant.label ?? `#${selection.index + 1}`}${sel}\n\n`);
		}

		// Parameter letters: the variant's own set when one is active,
		// else all documented parameters
		const letters = variant?.parameters
			? [...variant.parameters]
			: Object.keys(paramSpecs);
		const documented = letters.filter((l) => paramSpecs[l.toUpperCase()]);
		// Always surface selector params even if the variant omits them
		for (const p of selectorParams(entry)) {
			const up = p.toUpperCase();
			if (!documented.includes(up) && paramSpecs[up]) {
				documented.push(up);
			}
		}

		if (documented.length > 0) {
			md.appendMarkdown("**Parameters**\n\n");
			md.appendMarkdown("| Parameter | Required | Type / Values | Description |\n");
			md.appendMarkdown("| --- | --- | --- | --- |\n");
			for (const letter of documented) {
				const spec = paramSpecs[letter.toUpperCase()];
				const required = paramRequired(entry, variant, letter) ? "yes" : "—";
				const type = spec?.type ?? "—";
				const values = spec?.allowedValues?.length
					? ` (${spec.allowedValues.join(", ")})`
					: "";
				const desc = (spec?.description ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
				md.appendMarkdown(`| **${letter.toUpperCase()}** | ${required} | ${type}${values} | ${desc} |\n`);
			}
			md.appendMarkdown("\n");
		}

		if (entry.group !== undefined) {
			const name = MODAL_GROUPS[entry.group] ?? "custom group";
			md.appendMarkdown(`**Modal group:** \`${entry.group}\` (${name})\n\n`);
		}

		if (entry.counters?.length) {
			const sorted = [...entry.counters].sort(compareCodes);
			md.appendMarkdown(`**Cancelled by:** ${sorted.join(", ")}\n\n`);
		}

		if (entry.variants?.length) {
			md.appendMarkdown("**Variants**\n\n");
			for (const [i, v] of entry.variants.entries()) {
				const marker = v.selector ? ` \`${selectorLabel(v.selector)}\`` : "";
				const active = selection?.matched && selection.index === i ? " ← active" : "";
				md.appendMarkdown(`- ${v.label ?? `Variant ${i + 1}`}${marker}${active}\n`);
			}
			md.appendMarkdown("\n");
		}

		const origin = escapeMarkdown(entry.origin);
		if (entry.sourceFile && entry.sourceLine !== undefined) {
			const args = encodeURIComponent(
				JSON.stringify([{ file: entry.sourceFile, line: entry.sourceLine }]),
			);
			md.appendMarkdown(`*Source:* [${origin}](command:gcode.openDictionaryLocation?${args})`);
			md.isTrusted = true;
		} else {
			md.appendMarkdown(`*Source:* ${origin}`);
		}
		return md;
	}
}
