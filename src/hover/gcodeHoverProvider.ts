/**
 * Hover provider for G/M/T codes: resolves the dictionary entry for the
 * code under the cursor, selects the variant matching the line's
 * parameter values and renders description, parameters, modal group and
 * source.
 */
import * as vscode from "vscode";
import { DictionaryService, normalizeCode } from "../dictionary/dictionaryService";
import { CodeEntry, CodeVariant, ParamSpec } from "../dictionary/types";
import {
	PARAM_ASSIGN_INDEXED,
	ParamValues,
	VariantSelection,
	parseParamValues,
	selectVariant,
	selectorLabel,
	selectorParams,
	effectiveParams,
	paramRequired,
} from "../dictionary/variantSelection";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { MODAL_GROUPS } from "../dictionary/modalGroups";
import { compareCodes } from "../dictionary/codeOrder";
import { escapeMarkdown, escapeMarkdownTableCell } from "../markdown";

/** Matches G/M/T code words including decimals, global regex for line scans. */
const CODE_AT = /[GMTgmt]\d*(\.\d+)?/g;

/**
 * Hover provider for G/M/T codes. Picks the variant matching the line's
 * parameter values and renders the winning dictionary layer via `lookup()`.
 */
export class GcodeHoverProvider implements vscode.HoverProvider {
	/**
	 * @param dictionary dictionary service for entry lookup
	 */
	constructor(private readonly dictionary: DictionaryService) {}

	/**
	 * Returns hover markdown for the G/M/T code under the cursor, or
	 * undefined when the position isn't on a known code.
	 *
	 * @param document active document
	 * @param position cursor position
	 * @param token cancellation token
	 * @returns hover, or undefined
	 */
	provideHover(
		document: vscode.TextDocument,
		position: vscode.Position,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Hover> {
		const line = document.lineAt(position.line).text;
		const paramHover = this.parameterHover(maskCommentsAndStrings(line), position, document);
		if (paramHover) {
			return paramHover;
		}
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

		const tail = line.slice(range.end.character).split(/[;(]/)[0];
		const params = parseParamValues(tail);
		return new vscode.Hover(this.markdown(entry, params), range);
	}

	/**
	 * Hover for a parameter assignment (e.g. `X-10.5`) on the line: resolves
	 * the parameter's owning code word — the nearest preceding G/M/T word —
	 * and shows that letter's documented {@linkcode ParamSpec}, including
	 * variant-level overrides. Returns undefined when the cursor isn't on a
	 * parameter, the letter isn't documented, or the cursor sits inside a
	 * `#`-variable value (handled by the variable hover provider).
	 *
	 * @param masked line text with comments/strings already blanked out
	 * @param position cursor position within the line
	 * @param document document the line belongs to (for profile-aware lookup)
	 * @returns hover, or undefined
	 */
	private parameterHover(
		masked: string,
		position: vscode.Position,
		document: vscode.TextDocument,
	): vscode.Hover | undefined {
		const char = position.character;
		/** code words on the masked line with their offsets */
		const codes = [...masked.matchAll(CODE_AT)].map((m) => ({
			start: m.index ?? 0,
			end: (m.index ?? 0) + m[0].length,
			text: m[0],
		}));
		for (const m of masked.matchAll(PARAM_ASSIGN_INDEXED)) {
			const start = m.index ?? 0;
			const end = start + m[0].length;
			if (char < start || char > end) {
				continue;
			}
			/** a match overlapping a code word is the code itself, not a parameter */
			if (codes.some((c) => start < c.end && end > c.start)) {
				return undefined;
			}
			/** matches inside [...] expressions are not parameters */
			const before = masked.slice(0, start);
			if ((before.match(/\[/g) ?? []).length > (before.match(/\]/g) ?? []).length) {
				return undefined;
			}
			const letter = m[1].toUpperCase();
			const value = m[2];
			/** defer #-variable values to the variable hover provider */
			const valueStart = end - value.length;
			const hash = value.indexOf("#");
			if (hash >= 0 && char >= valueStart + hash) {
				return undefined;
			}
			/** owning code = nearest preceding code word */
			const owner = [...codes].reverse().find((c) => c.end <= start);
			if (!owner) {
				return undefined;
			}
			const entry = this.dictionary.lookup(normalizeCode(owner.text), document);
			if (!entry) {
				return undefined;
			}
			/** variant selection uses all values in the owner's segment */
			const segEnd = codes.find((c) => c.start >= owner.end)?.start ?? masked.length;
			const params = this.segmentParams(masked, owner.end, segEnd);
			const selection = selectVariant(entry, params);
			const variant = selection?.matched ? selection.variant : undefined;
			const spec = effectiveParams(entry, variant)[letter];
			if (!spec) {
				return undefined;
			}
			const range = new vscode.Range(position.line, start, position.line, end);
			return new vscode.Hover(this.parameterMarkdown(letter, entry, variant, selection, spec), range);
		}
		return undefined;
	}

	/**
	 * Collects letter->value assignments inside `masked[start:end]`, skipping
	 * matches nested in `[...]` expressions — feeds variant selection.
	 *
	 * @param masked masked line text
	 * @param start segment start offset
	 * @param end segment end offset
	 * @returns {@linkcode ParamValues} for the segment
	 */
	private segmentParams(masked: string, start: number, end: number): ParamValues {
		const out: ParamValues = new Map();
		const seg = masked.slice(start, end);
		for (const m of seg.matchAll(PARAM_ASSIGN_INDEXED)) {
			const idx = m.index ?? 0;
			const before = seg.slice(0, idx);
			if ((before.match(/\[/g) ?? []).length > (before.match(/\]/g) ?? []).length) {
				continue;
			}
			out.set(m[1].toUpperCase(), m[2]);
		}
		return out;
	}

	/**
	 * Renders the hover markdown for a single parameter: letter, description,
	 * type/required/allowed-values meta, the owning code and variant, and the
	 * dictionary source link.
	 *
	 * @param letter parameter letter, upper-cased
	 * @param entry dictionary entry of the owning code
	 * @param variant active {@linkcode CodeVariant}, if the entry has variants
	 * @param selection variant selection result, for the default-variant marker
	 * @param spec resolved {@linkcode ParamSpec} for the letter
	 * @returns markdown string
	 */
	private parameterMarkdown(
		letter: string,
		entry: CodeEntry,
		variant: CodeVariant | undefined,
		selection: VariantSelection | undefined,
		spec: ParamSpec,
	): vscode.MarkdownString {
		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${letter}** — ${spec.description}\n\n`);
		const bits: string[] = [];
		if (spec.type) {
			bits.push(`type \`${spec.type}\``);
		}
		if (paramRequired(entry, variant, letter)) {
			bits.push("required");
		}
		if (spec.allowedValues?.length) {
			bits.push(`values: ${spec.allowedValues.join(", ")}`);
		}
		if (bits.length > 0) {
			md.appendMarkdown(`${bits.join(" · ")}\n\n`);
		}
		let context = `Parameter of \`${entry.code}\``;
		if (variant) {
			const vname = variant.label ?? `#${(selection?.index ?? 0) + 1}`;
			context += selection?.matched ? ` — variant "${vname}"` : ` — default variant "${vname}"`;
		}
		md.appendMarkdown(`*${context}*\n\n`);
		const origin = escapeMarkdown(entry.origin);
		if (entry.sourceFile && entry.sourceLine !== undefined) {
			const args = encodeURIComponent(JSON.stringify([{ file: entry.sourceFile, line: entry.sourceLine }]));
			md.appendMarkdown(`*Source:* [${origin}](command:gcode.openDictionaryLocation?${args})`);
			md.isTrusted = true;
		} else {
			md.appendMarkdown(`*Source:* ${origin}`);
		}
		return md;
	}

	/**
	 * Renders the hover markdown for an entry: header, variant, parameter
	 * table, modal group, counters, variants list and source link.
	 *
	 * @param entry resolved dictionary entry
	 * @param params parameter values parsed from the line
	 * @returns markdown string
	 */
	private markdown(entry: CodeEntry, params: Map<string, string>): vscode.MarkdownString {
		const md = new vscode.MarkdownString();
		md.appendMarkdown(`**${entry.code}** — ${entry.description}\n\n`);

		const selection = selectVariant(entry, params);
		const variant = selection?.matched ? selection.variant : undefined;
		const paramSpecs = effectiveParams(entry, variant);

		if (variant && selection) {
			const sel = variant.selector ? ` — selected by \`${selectorLabel(variant.selector)}\`` : "";
			md.appendMarkdown(`**Variant:** ${variant.label ?? `#${selection.index + 1}`}${sel}\n\n`);
		}

		const letters = variant?.parameters ? [...variant.parameters] : Object.keys(paramSpecs);
		const documented = letters.filter((l) => paramSpecs[l.toUpperCase()]);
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
				const type = spec?.type ? escapeMarkdownTableCell(spec.type) : "—";
				const values = spec?.allowedValues?.length
					? ` (${escapeMarkdownTableCell(spec.allowedValues.join(", "))})`
					: "";
				const desc = escapeMarkdownTableCell(spec?.description ?? "");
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
			const args = encodeURIComponent(JSON.stringify([{ file: entry.sourceFile, line: entry.sourceLine }]));
			md.appendMarkdown(`*Source:* [${origin}](command:gcode.openDictionaryLocation?${args})`);
			md.isTrusted = true;
		} else {
			md.appendMarkdown(`*Source:* ${origin}`);
		}
		return md;
	}
}
