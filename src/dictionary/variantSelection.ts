import { CodeEntry, CodeVariant } from "./types";

/** letter -> raw value, e.g. "P2 X-10.5" -> { P: "2", X: "-10.5" } */
export type ParamValues = Map<string, string>;

const PARAM_ASSIGN = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*)/g;

/**
 * Parses parameter assignments ("P2 X-10.5 #3") from a string.
 * Letters are uppercased; values keep their raw text.
 */
export function parseParamValues(text: string): ParamValues {
    const out: ParamValues = new Map();
    for (const m of text.matchAll(PARAM_ASSIGN)) {
        out.set(m[1].toUpperCase(), m[2]);
    }
    return out;
}

/** Numeric-aware equality: "2", "2.0" and "02" all match selector value 2. */
function valueMatches(typed: string, expected: string | number): boolean {
    const num = Number(typed);
    const exp = Number(expected);
    if (!Number.isNaN(num) && !Number.isNaN(exp)) {
        return num === exp;
    }
    return typed.toUpperCase() === String(expected).toUpperCase();
}

export interface VariantSelection {
    /** index into entry.variants */
    index: number;
    variant: CodeVariant;
    /** true when a selector parameter matched this variant */
    matched: boolean;
}

/**
 * Picks the variant that applies to the given parameter values.
 * A variant with a `selector` matches when its param carries the expected
 * value; otherwise the first variant is the default. Entries without
 * variants return undefined.
 */
export function selectVariant(entry: CodeEntry, params: ParamValues): VariantSelection | undefined {
    const variants = entry.variants;
    if (!variants?.length) {
        return undefined;
    }
    for (const [i, v] of variants.entries()) {
        if (!v.selector) {
            continue;
        }
        const typed = params.get(v.selector.param.toUpperCase());
        if (typed !== undefined && valueMatches(typed, v.selector.value)) {
            return { index: i, variant: v, matched: true };
        }
    }
    return { index: 0, variant: variants[0], matched: false };
}

/** All parameter letters used as variant selectors, e.g. "P". */
export function selectorParams(entry: CodeEntry): Set<string> {
    const out = new Set<string>();
    for (const v of entry.variants ?? []) {
        if (v.selector) {
            out.add(v.selector.param.toUpperCase());
        }
    }
    return out;
}

/** "P2" style label for a selector, for display in docs. */
export function selectorLabel(selector: { param: string; value: string | number }): string {
    return `${selector.param.toUpperCase()}${selector.value}`;
}

export interface SelectorIssue {
    /** offset of the parameter letter within the line */
    start: number;
    /** offset just past the value */
    end: number;
    param: string;
    value: string;
}

const CODE_WORD = /[GMTgmt]\d*(?:\.\d+)?/;
const PARAM_ASSIGN_INDEXED = /([A-Za-z])[ \t]*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*)/g;

/**
 * Finds selector parameters on a masked line whose values are not plain
 * integers — decimals (P2.5), leading zeros (P02) and negatives make no
 * sense for a mode selector. "#var" values are skipped (not statically
 * checkable). Returns issues with line-relative offsets.
 */
export function selectorIssues(line: string, entry: CodeEntry): SelectorIssue[] {
    const selParams = selectorParams(entry);
    if (selParams.size === 0) {
        return [];
    }
    const codeMatch = CODE_WORD.exec(line);
    if (!codeMatch) {
        return [];
    }
    const issues: SelectorIssue[] = [];
    const tail = line.slice(codeMatch.index + codeMatch[0].length);
    const base = codeMatch.index + codeMatch[0].length;
    for (const m of tail.matchAll(PARAM_ASSIGN_INDEXED)) {
        const letter = m[1].toUpperCase();
        if (!selParams.has(letter)) {
            continue;
        }
        const value = m[2];
        if (value.startsWith("#") || value.startsWith("+")) {
            continue; // variable or explicit plus: cannot validate statically
        }
        const bad =
            !/^\d+$/.test(value) || // decimals, negatives
            (value.length > 1 && value.startsWith("0")); // leading zeros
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
