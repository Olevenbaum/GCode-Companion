/**
 * Shared rendering helpers for the dictionary webviews: entry sorting,
 * letter/modal-group grouping, collapsible tables and minimal inline
 * markdown. Used by {@linkcode DictionaryView} and {@linkcode ProfileView}.
 */
import { CodeEntry, CodeVariant, ParamSpec } from "../dictionary/types";
import { MODAL_GROUPS } from "../dictionary/modalGroups";
import { effectiveParams, paramRequired, selectorLabel } from "../dictionary/variantSelection";
import { escapeHtml } from "../html";

/** Preferred letter order for grouped output: G, M, T, then alphabetical. */
export const LETTER_ORDER = ["G", "M", "T"];

/**
 * Theme-adaptive color palette shared by all webviews. Accent marks
 * headings/decorative elements, `code` colors G/M/T codes, `param` colors
 * parameter letters, and `symbol` is the theme's muted color for
 * separators, counts and disclosure markers.
 */
export const WEBVIEW_THEME_VARS = `
    --gcode-accent: var(--vscode-charts-purple, #b180d7);
    --gcode-code: var(--vscode-symbolIcon-keywordForeground, var(--vscode-charts-orange, #d18616));
    --gcode-param: var(--vscode-charts-blue, #3794ff);
    --gcode-symbol: var(--vscode-descriptionForeground);`;

/** How entries are sorted inside tables: plain code order or modal-group order. */
export type SortMode = "alpha" | "group";

/**
 * Natural-alphabetical comparator for code strings ("G1" < "G10").
 *
 * @param a first entry
 * @param b second entry
 * @returns negative/zero/positive comparison result
 */
export function byCode(a: CodeEntry, b: CodeEntry): number {
	return a.code.localeCompare(b.code, undefined, { numeric: true });
}

/** Sort by modal group (undefined last), then alphabetically within a group. */
export function byGroupThenCode(a: CodeEntry, b: CodeEntry): number {
	const ga = a.group ?? 999;
	const gb = b.group ?? 999;
	return ga - gb || byCode(a, b);
}

/**
 * Heading text for a modal group number.
 *
 * @param group modal group id
 * @returns e.g. "Group 02 — Motion"
 */
export function groupHeading(group: number): string {
	const name = MODAL_GROUPS[group];
	return `Group ${String(group).padStart(2, "0")}${name ? ` — ${name}` : ""}`;
}

/**
 * Renders a table of entries. In "group" mode, entries are sorted by modal
 * group and each group gets a collapsible header; entries without a group
 * trail at the end in a plain table.
 */
export function entriesTable(items: CodeEntry[], sort: SortMode, row: (e: CodeEntry) => string): string {
	const sorted = [...items].sort(sort === "group" ? byGroupThenCode : byCode);
	if (sort !== "group") {
		return "<table>" + sorted.map(row).join("") + "</table>";
	}
	let out = "";
	let current: number | undefined;
	let rows: string[] = [];
	const flush = () => {
		if (rows.length === 0) {
			return;
		}
		if (current === undefined) {
			out += "<table>" + rows.join("") + "</table>";
		} else {
			out += `<details class="mg" data-group="${current}" open><summary><h5>${escapeHtml(
				groupHeading(current),
			)}</h5> <span class="count">${rows.length}</span></summary><table>${rows.join("")}</table></details>`;
		}
		rows = [];
	};
	for (const e of sorted) {
		if (e.group !== current) {
			flush();
			current = e.group;
		}
		rows.push(row(e));
	}
	flush();
	return out;
}

/**
 * Leading letter of a code, uppercased.
 *
 * @param code normalized code like "G1" or "M30"
 * @returns single-letter group key
 */
export function letterOf(code: string): string {
	return code.charAt(0).toUpperCase();
}

/** Groups entries by leading letter: G, M, T first, then anything else. */
export function groupByLetter(entries: CodeEntry[]): [string, CodeEntry[]][] {
	const groups = new Map<string, CodeEntry[]>();
	for (const e of entries) {
		const l = letterOf(e.code);
		const list = groups.get(l) ?? [];
		list.push(e);
		groups.set(l, list);
	}
	return [...groups.entries()].sort(([a], [b]) => {
		const ia = LETTER_ORDER.indexOf(a);
		const ib = LETTER_ORDER.indexOf(b);
		if (ia !== -1 || ib !== -1) {
			return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
		}
		return a.localeCompare(b);
	});
}

/**
 * Minimal inline-markdown renderer for dictionary text: `code`, **bold**,
 * *italic*. Input is HTML-escaped first, so dictionary content cannot inject
 * markup — only the literal patterns below are converted.
 *
 * @param s raw description/parameter text
 * @returns safe HTML fragment
 */
export function mdInline(s: string): string {
	return escapeHtml(s)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
		.replace(/\n/g, "<br>");
}

/** Parameter letters accepted by a variant, in declaration order. */
function variantParamLetters(v: CodeVariant): string[] {
	const letters: string[] = [];
	const seen = new Set<string>();
	const add = (l: string) => {
		const u = l.toUpperCase();
		if (!seen.has(u)) {
			seen.add(u);
			letters.push(u);
		}
	};
	for (const l of v.parameters ?? "") {
		add(l);
	}
	for (const l of Object.keys(v.parameterDocs ?? {})) {
		add(l);
	}
	for (const l of v.required ?? []) {
		add(l);
	}
	return letters;
}

/** Renders one parameter table: letter, description, type/required/values meta. */
function paramTable(letters: string[], specs: Record<string, ParamSpec>, required: (l: string) => boolean): string {
	const rows = letters.map((l) => {
		const spec = specs[l] ?? { description: "" };
		const meta = [
			spec.type,
			required(l) ? "required" : undefined,
			spec.allowedValues?.length ? `one of ${spec.allowedValues.join(", ")}` : undefined,
		]
			.filter(Boolean)
			.join(" · ");
		return `<tr><td class="pn">${escapeHtml(l)}</td><td class="pd">${mdInline(spec.description)}</td><td class="pm">${escapeHtml(meta)}</td></tr>`;
	});
	return `<table class="params-table">${rows.join("")}</table>`;
}

/**
 * Renders an entry's parameters as a collapsible table. The summary lists
 * the accepted parameter letters; expanding shows the base parameter set
 * plus one table per variant with type, required flag, allowed values and
 * descriptions.
 *
 * @param e entry whose parameters should be rendered
 * @returns `<details>` HTML, or "" when the entry has no parameters
 */
export function paramsHtml(e: CodeEntry): string {
	const variants = e.variants ?? [];
	const summaryLetters = new Set<string>();
	for (const l of Object.keys(e.parameters ?? {})) {
		summaryLetters.add(l.toUpperCase());
	}
	for (const v of variants) {
		for (const l of variantParamLetters(v)) {
			summaryLetters.add(l);
		}
	}
	if (summaryLetters.size === 0) {
		return "";
	}
	const chips = [...summaryLetters].map((l) => `<span class="pletter">${escapeHtml(l)}</span>`).join("");
	let body = "";
	const baseLetters = Object.keys(e.parameters ?? {});
	if (baseLetters.length > 0) {
		body += paramTable(baseLetters, effectiveParams(e), (l) => paramRequired(e, undefined, l));
	}
	variants.forEach((v, i) => {
		const letters = variantParamLetters(v);
		if (letters.length === 0) {
			return;
		}
		const label = `${v.label ?? `Variant ${i + 1}`}${v.selector ? ` · ${selectorLabel(v.selector)}` : ""}`;
		body += `<div class="pvariant"><div class="pv-label">${escapeHtml(label)}</div>${paramTable(
			letters,
			effectiveParams(e, v),
			(l) => paramRequired(e, v, l),
		)}</div>`;
	});
	return `<details class="params"><summary><span class="plabel">params</span>${chips}</summary><div class="params-body">${body}</div></details>`;
}
