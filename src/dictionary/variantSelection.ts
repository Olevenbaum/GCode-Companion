/**
 * Parameter parsing and validation helpers for dictionary entries.
 *
 * Extracts letter->value assignments from masked G-code lines, selects the
 * applicable {@linkcode CodeVariant} via {@linkcode VariantSelector}, merges
 * variant-level parameter metadata, and produces the
 * {@linkcode ParameterIssue} / {@linkcode SelectorIssue} diagnostics consumed by
 * src/diagnostics/gcodeDiagnostics.ts.
 */
import { CodeEntry, CodeVariant, ParamSpec } from "./types";

/** letter -> raw value, e.g. "P2 X-10.5" -> { P: "2", X: "-10.5" } */
export type ParamValues = Map<string, string>;

/** matches one parameter assignment: letter, then number, #variable or [expr] */
const PARAM_ASSIGN = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*|\[[^\]\n]*\])/g;

/**
 * Parses parameter assignments ("P2 X-10.5 #3") from a string.
 * Letters are uppercased; values keep their raw text.
 *
 * @param text text to scan, typically the parameter tail of a masked code line
 * @returns map of parameter letter -> raw value text
 */
export function parseParamValues(text: string): ParamValues {
	/** assignments collected so far */
	const out: ParamValues = new Map();
	for (const m of text.matchAll(PARAM_ASSIGN)) {
		out.set(m[1].toUpperCase(), m[2]);
	}
	return out;
}

/**
 * Numeric-aware equality: "2", "2.0" and "02" all match selector value 2.
 *
 * @param typed value text found on the line
 * @param expected selector value from the dictionary
 * @returns true when both parse to the same number, else case-insensitive text equality
 */
function valueMatches(typed: string, expected: string | number): boolean {
	/** numeric interpretation of the typed value, NaN for non-numeric text */
	const num = Number(typed);
	/** numeric interpretation of the expected selector value */
	const exp = Number(expected);
	if (!Number.isNaN(num) && !Number.isNaN(exp)) {
		return num === exp;
	}
	return typed.toUpperCase() === String(expected).toUpperCase();
}

/** The {@linkcode CodeVariant} chosen for a line plus how it was chosen. */
export interface VariantSelection {
	/** index into {@linkcode CodeEntry.variants} */
	index: number;
	/** the selected variant */
	variant: CodeVariant;
	/** true when a selector parameter matched this variant */
	matched: boolean;
}

/**
 * Picks the variant that applies to the given parameter values.
 * A variant with a `selector` matches when its param carries the expected
 * value; otherwise the first variant is the default. Entries without
 * variants return undefined.
 *
 * @param entry dictionary entry whose variants are inspected
 * @param params parameter values parsed from the current line
 * @returns the {@linkcode VariantSelection}, or undefined for entries without variants
 */
export function selectVariant(entry: CodeEntry, params: ParamValues): VariantSelection | undefined {
	/** variants declared on the entry, if any */
	const variants = entry.variants;
	if (!variants?.length) {
		return undefined;
	}
	for (const [i, v] of variants.entries()) {
		if (!v.selector) {
			continue;
		}
		/** raw value the line assigns to the selector's parameter letter */
		const typed = params.get(v.selector.param.toUpperCase());
		if (typed !== undefined && valueMatches(typed, v.selector.value)) {
			return { index: i, variant: v, matched: true };
		}
	}
	return { index: 0, variant: variants[0], matched: false };
}

/**
 * All parameter letters used as variant selectors, e.g. "P".
 *
 * @param entry dictionary entry to inspect
 * @returns set of upper-cased selector parameter letters
 */
export function selectorParams(entry: CodeEntry): Set<string> {
	/** selector letters collected so far */
	const out = new Set<string>();
	for (const v of entry.variants ?? []) {
		if (v.selector) {
			out.add(v.selector.param.toUpperCase());
		}
	}
	return out;
}

/**
 * "P2" style label for a selector, for display in docs.
 *
 * @param selector variant selector to render
 * @returns e.g. "P2"
 */
export function selectorLabel(selector: { param: string; value: string | number }): string {
	return `${selector.param.toUpperCase()}${selector.value}`;
}

/**
 * Effective parameter specs for an entry: entry-level specs with the active
 * variant's `parameterDocs` overriding descriptions. Letters only present as
 * variant parameterDocs still appear (with an empty base spec).
 *
 * @param entry dictionary entry
 * @param variant active variant, if one was selected
 * @returns merged letter -> {@linkcode ParamSpec} map
 */
export function effectiveParams(entry: CodeEntry, variant?: CodeVariant): Record<string, ParamSpec> {
	/** merged spec map being built */
	const out: Record<string, ParamSpec> = {};
	for (const [l, spec] of Object.entries(entry.parameters ?? {})) {
		out[l.toUpperCase()] = { ...spec };
	}
	for (const [l, doc] of Object.entries(variant?.parameterDocs ?? {})) {
		const key = l.toUpperCase();
		out[key] = { ...(out[key] ?? { description: "" }), description: doc };
	}
	return out;
}

/**
 * Whether `letter` is required for the entry/variant combination.
 * A variant's `required` list is authoritative when present; otherwise the
 * parameter's own `required` flag applies.
 *
 * @param entry dictionary entry
 * @param variant active variant, if one was selected
 * @param letter parameter letter to check
 * @returns true when the parameter must be present
 */
export function paramRequired(entry: CodeEntry, variant: CodeVariant | undefined, letter: string): boolean {
	const l = letter.toUpperCase();
	if (variant?.required) {
		return variant.required.some((r) => r.toUpperCase() === l);
	}
	return entry.parameters?.[l]?.required === true;
}

/** A malformed selector-parameter value found by {@linkcode selectorIssues}. */
export interface SelectorIssue {
	/** offset of the parameter letter within the line */
	start: number;
	/** offset just past the value */
	end: number;
	/** parameter letter, upper-cased */
	param: string;
	/** raw value text as written */
	value: string;
}

/** A parameter problem found by {@linkcode parameterIssues}. */
export interface ParameterIssue {
	/** offset of the offending parameter (or tail end for missing-required) within the line */
	start: number;
	/** offset just past the offending parameter */
	end: number;
	/** human-readable diagnostic message */
	message: string;
}

/** matches G/M/T code words (with optional decimals) on a line */
const CODE_WORDS = /[GMTgmt]\d*(?:\.\d+)?/g;
/**
 * Like {@linkcode PARAM_ASSIGN} but indexed for `matchAll` offsets —
 * exposes the letter (`m[1]`), raw value (`m[2]`) and match position.
 */
export const PARAM_ASSIGN_INDEXED = /([A-Za-z])[ \t]*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*|\[[^\]\n]*\])/g;

/**
 * Finds selector parameters on a masked line whose values are not plain
 * integers — decimals (P2.5), leading zeros (P02) and negatives make no
 * sense for a mode selector. "#var" values are skipped (not statically
 * checkable). Returns issues with line-relative offsets.
 *
 * @param line masked line text (comments/strings already stripped)
 * @param entry dictionary entry the line's code resolved to
 * @returns one {@linkcode SelectorIssue} per malformed selector value
 */
export function selectorIssues(line: string, entry: CodeEntry): SelectorIssue[] {
	/** selector parameter letters declared by the entry's variants */
	const selParams = selectorParams(entry);
	if (selParams.size === 0) {
		return [];
	}
	/** last code-word match on the line — params belong to it (G90 G1 P2 -> G1) */
	let last: RegExpExecArray | null = null;
	CODE_WORDS.lastIndex = 0;
	let cm: RegExpExecArray | null;
	while ((cm = CODE_WORDS.exec(line)) !== null) {
		last = cm;
	}
	if (!last) {
		return [];
	}
	/** issues collected so far */
	const issues: SelectorIssue[] = [];
	/** text after the last code word, where its parameters live */
	const tail = line.slice(last.index + last[0].length);
	/** line offset where `tail` begins */
	const base = last.index + last[0].length;
	for (const m of tail.matchAll(PARAM_ASSIGN_INDEXED)) {
		const letter = m[1].toUpperCase();
		if (!selParams.has(letter)) {
			continue;
		}
		const value = m[2];
		if (value.startsWith("#") || value.startsWith("[") || value.startsWith("+")) {
			continue;
		}
		/** true when the value isn't a plain unsigned integer without leading zeros */
		const bad = !/^\d+$/.test(value) || (value.length > 1 && value.startsWith("0"));
		if (bad) {
			issues.push({
				start: base + (m.index ?? 0),
				end: base + (m.index ?? 0) + m[0].length,
				param: letter,
				value,
			});
		}
	}
	return issues;
}

/**
 * Validates the parameters on a masked line against the entry's
 * documentation:
 *  - selector params whose value matches no variant (e.g. P9 when only
 *    P1/P2 are documented)
 *  - parameter letters not documented anywhere for the code
 *  - letters documented elsewhere but invalid for the matched variant
 *    (strict check, only when a selector unambiguously matched)
 *  - required parameters missing from the line
 * Parameter assignments inside [...] expressions are ignored.
 * Returns issues with line-relative offsets.
 *
 * @param line masked line text (comments/strings already stripped)
 * @param entry dictionary entry the line's code resolved to
 * @returns {@linkcode ParameterIssue}s for the diagnostics provider
 */
export function parameterIssues(line: string, entry: CodeEntry): ParameterIssue[] {
	/** last code-word match on the line — params belong to it (G90 G0 X0 -> G0) */
	let last: RegExpExecArray | null = null;
	CODE_WORDS.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = CODE_WORDS.exec(line)) !== null) {
		last = m;
	}
	if (!last) {
		return [];
	}
	/** line offset where the parameter tail begins */
	const base = last.index + last[0].length;
	/** text after the last code word */
	const tail = line.slice(base);

	/** letters documented anywhere for this code: entry params + every
	 *  variant's letters + selector params. Empty -> nothing to check against. */
	const allowed = new Set<string>();
	for (const l of Object.keys(entry.parameters ?? {})) {
		allowed.add(l.toUpperCase());
	}
	for (const v of entry.variants ?? []) {
		for (const l of v.parameters ?? "") {
			allowed.add(l.toUpperCase());
		}
	}
	const selParams = selectorParams(entry);
	for (const p of selParams) {
		allowed.add(p);
	}
	if (allowed.size === 0) {
		return [];
	}

	/** issues collected so far */
	const issues: ParameterIssue[] = [];
	/** dedupe keys so each problem class reports once per letter */
	const warned = new Set<string>();
	/** first occurrence range of each parameter letter on the line */
	const present = new Map<string, { start: number; end: number }>();
	/** parameter values collected for variant selection */
	const presentValues: ParamValues = new Map();
	PARAM_ASSIGN_INDEXED.lastIndex = 0;
	while ((m = PARAM_ASSIGN_INDEXED.exec(tail)) !== null) {
		const idx = m.index ?? 0;
		const before = tail.slice(0, idx);
		if ((before.match(/\[/g) ?? []).length > (before.match(/\]/g) ?? []).length) {
			continue;
		}
		const letter = m[1].toUpperCase();
		const value = m[2];
		const start = base + idx;
		const end = start + m[0].length;
		if (!present.has(letter)) {
			present.set(letter, { start, end });
		}
		presentValues.set(letter, value);

		if (selParams.has(letter) && !value.startsWith("#") && !value.startsWith("[")) {
			/** true when the value selects at least one documented variant */
			const ok = (entry.variants ?? []).some(
				(v) => v.selector && v.selector.param.toUpperCase() === letter && valueMatches(value, v.selector.value),
			);
			if (!ok && !warned.has(`sel:${letter}`)) {
				warned.add(`sel:${letter}`);
				const valid = [
					...new Set(
						(entry.variants ?? [])
							.filter((v) => v.selector?.param.toUpperCase() === letter)
							.map((v) => `${letter}${v.selector!.value}`),
					),
				].join(", ");
				issues.push({
					start,
					end,
					message: `${letter}${value} does not select a documented variant of ${entry.code} (valid: ${valid})`,
				});
			}
		}

		if (!allowed.has(letter) && !warned.has(letter)) {
			warned.add(letter);
			issues.push({
				start,
				end,
				message: `${letter} is not a documented parameter for ${entry.code}`,
			});
		}
	}

	/** variant chosen by the line's selector values, when one matched */
	const selection = selectVariant(entry, presentValues);
	const variant = selection?.matched ? selection.variant : undefined;

	/**
	 * Strict variant check: when a selector matched a variant that declares
	 * its own parameter set, letters documented elsewhere but not valid for
	 * that variant are flagged. Selector params and parameterDocs keys stay
	 * allowed (the selector chose the variant; docs may cover shared params).
	 */
	if (variant?.parameters) {
		/** letters valid for the matched variant, plus selector/doc letters */
		const strict = new Set([...variant.parameters].map((l) => l.toUpperCase()));
		for (const p of selectorParams(entry)) {
			strict.add(p);
		}
		for (const l of Object.keys(variant.parameterDocs ?? {})) {
			strict.add(l.toUpperCase());
		}
		/** selector suffix for messages, e.g. " P2" */
		const sel = variant.selector ? ` ${selectorLabel(variant.selector)}` : "";
		/** variant display name: label or 1-based position */
		const vname = variant.label ?? `#${selection!.index + 1}`;
		for (const [letter, range] of [...present].sort()) {
			if (!strict.has(letter) && allowed.has(letter) && !warned.has(`var:${letter}`)) {
				warned.add(`var:${letter}`);
				issues.push({
					start: range.start,
					end: range.end,
					message: `${letter} is not a parameter of ${entry.code}${sel} (${vname})`,
				});
			}
		}
	}

	/** letters that must be present, from the variant's list or entry specs */
	const required = new Set<string>();
	if (variant?.required) {
		for (const l of variant.required) {
			required.add(l.toUpperCase());
		}
	} else {
		for (const [l, spec] of Object.entries(entry.parameters ?? {})) {
			if (spec.required) {
				required.add(l.toUpperCase());
			}
		}
	}
	/** line offset at the end of the parameter tail, where missing-param squiggles go */
	const at = base + tail.trimEnd().length;
	for (const letter of [...required].sort()) {
		if (!present.has(letter) && allowed.has(letter)) {
			issues.push({
				start: at,
				end: at,
				message: `${entry.code} requires parameter ${letter}`,
			});
		}
	}
	return issues;
}
