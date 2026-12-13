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
