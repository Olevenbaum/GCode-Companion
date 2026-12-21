import { CodeEntry, CodeVariant, ParamSpec } from "./types";

/** letter -> raw value, e.g. "P2 X-10.5" -> { P: "2", X: "-10.5" } */
export type ParamValues = Map<string, string>;

const PARAM_ASSIGN = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*|\[[^\]\n]*\])/g;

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

/**
 * Effective parameter specs for an entry: entry-level specs with the active
 * variant's `parameterDocs` overriding descriptions. Letters only present as
 * variant parameterDocs still appear (with an empty base spec).
 */
export function effectiveParams(
    entry: CodeEntry,
    variant?: CodeVariant,
): Record<string, ParamSpec> {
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
 */
export function paramRequired(
    entry: CodeEntry,
    variant: CodeVariant | undefined,
    letter: string,
): boolean {
    const l = letter.toUpperCase();
    if (variant?.required) {
        return variant.required.some((r) => r.toUpperCase() === l);
    }
    return entry.parameters?.[l]?.required === true;
}

export interface SelectorIssue {
    /** offset of the parameter letter within the line */
    start: number;
    /** offset just past the value */
    end: number;
    param: string;
    value: string;
}

export interface ParameterIssue {
    start: number;
    end: number;
    message: string;
}

const CODE_WORDS = /[GMTgmt]\d*(?:\.\d+)?/g;
const PARAM_ASSIGN_INDEXED = /([A-Za-z])[ \t]*([-+]?(?:\d+\.?\d*|\.\d+)|#\d[\d.]*|\[[^\]\n]*\])/g;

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
    // Params belong to the last code word on the line (G90 G1 P2 -> G1)
    let last: RegExpExecArray | null = null;
    CODE_WORDS.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = CODE_WORDS.exec(line)) !== null) {
        last = cm;
    }
    if (!last) {
        return [];
    }
    const issues: SelectorIssue[] = [];
    const tail = line.slice(last.index + last[0].length);
    const base = last.index + last[0].length;
    for (const m of tail.matchAll(PARAM_ASSIGN_INDEXED)) {
        const letter = m[1].toUpperCase();
        if (!selParams.has(letter)) {
            continue;
        }
        const value = m[2];
        if (value.startsWith("#") || value.startsWith("[") || value.startsWith("+")) {
            continue; // variable, expression or explicit plus: cannot validate statically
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

/**
 * Validates the parameters on a masked line against the entry's
 * documentation:
 *  - selector params whose value matches no variant (e.g. P9 when only
 *    P1/P2 are documented)
 *  - parameter letters not documented anywhere for the code
 * Parameter assignments inside [...] expressions are ignored.
 * Returns issues with line-relative offsets.
 */
export function parameterIssues(line: string, entry: CodeEntry): ParameterIssue[] {
    // Params belong to the last code word on the line (G90 G0 X0 -> G0)
    let last: RegExpExecArray | null = null;
    CODE_WORDS.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CODE_WORDS.exec(line)) !== null) {
        last = m;
    }
    if (!last) {
        return [];
    }
    const base = last.index + last[0].length;
    const tail = line.slice(base);

    // Letters documented anywhere for this code: entry params + every
    // variant's letters + selector params. Empty -> nothing to check against.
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

    const issues: ParameterIssue[] = [];
    const warned = new Set<string>();
    const present = new Map<string, { start: number; end: number }>();
    const presentValues: ParamValues = new Map();
    PARAM_ASSIGN_INDEXED.lastIndex = 0;
    while ((m = PARAM_ASSIGN_INDEXED.exec(tail)) !== null) {
        const idx = m.index ?? 0;
        // Skip assignments inside [...] macro expressions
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
            const ok = (entry.variants ?? []).some(
                (v) =>
                    v.selector &&
                    v.selector.param.toUpperCase() === letter &&
                    valueMatches(value, v.selector.value),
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

    // Missing required parameters: a matched variant's `required` list wins;
    // otherwise entry-level `required: true` specs apply. Reported once at
    // the end of the parameter tail.
    const selection = selectVariant(entry, presentValues);
    const variant = selection?.matched ? selection.variant : undefined;

    // Strict variant check: when a selector matched a variant that declares
    // its own parameter set, letters documented elsewhere but not valid for
    // that variant are flagged. Selector params and parameterDocs keys stay
    // allowed (the selector chose the variant; docs may cover shared params).
    if (variant?.parameters) {
        const strict = new Set(
            [...variant.parameters].map((l) => l.toUpperCase()),
        );
        for (const p of selectorParams(entry)) {
            strict.add(p);
        }
        for (const l of Object.keys(variant.parameterDocs ?? {})) {
            strict.add(l.toUpperCase());
        }
        const sel = variant.selector ? ` ${selectorLabel(variant.selector)}` : "";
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
