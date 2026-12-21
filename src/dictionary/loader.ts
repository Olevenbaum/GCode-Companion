import * as fs from 'fs';
import * as path from 'path';
import { CodeVariant, ParamSpec } from './types';
import { legacyFileStage } from './deprecation';

/** Object form of a dictionary entry. */
export interface CodeSpec {
    description?: string;
    /** parameter letter -> documentation, or a full ParamSpec object */
    parameters?: Record<string, string | ParamSpec>;
    variants?: (string | CodeVariant)[];
    /** modal group number, e.g. 1 = motion */
    group?: number;
    /** codes that cancel this code's modal effect, e.g. ["G40"] for G41 */
    counters?: string[];
}

/** Raw code -> spec map as found in dictionary JSON files. */
export type RawDictionary = Record<string, string | CodeSpec>;

/** Where a code key was found inside a dictionary file. */
export interface CodeLocation {
    /** absolute path of the JSON file */
    file: string;
    /** 1-based line of the code's top-level key */
    line: number;
}

/**
 * Records the 1-based line of each top-level `"KEY"` in `text`. Code keys
 * (G81, M104, …) can never collide with parameter keys (single letters) or
 * JSON-escaped quotes inside string values, so a plain indexOf is safe.
 * Later files overwrite earlier entries, matching merge order.
 */
function recordLocations(
    text: string,
    file: string,
    keys: string[],
    locations: Map<string, CodeLocation>,
): void {
    for (const key of keys) {
        const idx = text.indexOf(`"${key}"`);
        if (idx < 0) {
            continue;
        }
        locations.set(key, { file, line: text.slice(0, idx).split("\n").length });
    }
}

/** Normalized view of a dictionary value. */
export interface ParsedCode {
    description: string;
    parameters?: Record<string, ParamSpec>;
    variants?: CodeVariant[];
    group?: number;
    counters?: string[];
}

/** Normalizes a raw parameters map: string values become `{description}`. */
function parseParams(
    raw: Record<string, string | ParamSpec> | undefined,
): Record<string, ParamSpec> | undefined {
    if (!raw) {
        return undefined;
    }
    const out: Record<string, ParamSpec> = {};
    for (const [letter, v] of Object.entries(raw)) {
        out[letter.toUpperCase()] =
            typeof v === 'string' ? { description: v } : { ...v, description: v.description ?? '' };
    }
    return out;
}

/** Parses a raw dictionary value into description + parameter docs + variants. */
export function parseCodeSpec(value: string | CodeSpec | undefined): ParsedCode {
    if (typeof value === 'string' || value === undefined) {
        return { description: value ?? '' };
    }
    const variants = Array.isArray(value.variants)
        ? value.variants.map((v): CodeVariant =>
              typeof v === 'string'
                  ? { label: v }
                  : {
                        label: v.label,
                        parameters: v.parameters,
                        required: v.required,
                        snippet: v.snippet,
                        selector: v.selector,
                        parameterDocs: v.parameterDocs,
                    })
        : undefined;
    const counters = Array.isArray(value.counters)
        ? value.counters.filter((c): c is string => typeof c === 'string')
        : undefined;
    return {
        description: value.description ?? '',
        parameters: parseParams(value.parameters),
        variants: variants?.length ? variants : undefined,
        ...(typeof value.group === 'number' ? { group: value.group } : {}),
        ...(counters?.length ? { counters } : {}),
    };
}

/**
 * Reads every *.json file in `dir` except files named `excludeNames`,
 * parses each as a RawDictionary and merges them (later files win).
 * Since deprecation stage 3 (extension >= 1.9.0) only <letter>-codes.json
 * files are loaded — legacy names like codes.json are ignored.
 */
export function loadCodeFiles(
    dir: string,
    excludeNames: string[] = [],
    locations?: Map<string, CodeLocation>,
): RawDictionary {
    const result: RawDictionary = {};
    if (!fs.existsSync(dir)) {
        return result;
    }
    const strictNames = legacyFileStage() >= 3;
    const files = fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json') && !excludeNames.includes(f.toLowerCase()))
        .filter(f => !strictNames || /^[gmt]\-codes\.json$/i.test(f))
        .sort();
    for (const file of files) {
        try {
            const filePath = path.join(dir, file);
            const text = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                Object.assign(result, parsed);
                if (locations) {
                    recordLocations(text, filePath, Object.keys(parsed), locations);
                }
            }
        } catch (e) {
            console.warn(`[gcode] Failed to parse dictionary file ${file}:`, e);
        }
    }
    return result;
}

/** Reads a single dictionary file; returns {} when missing or invalid. */
export function loadCodeFile(
    file: string,
    locations?: Map<string, CodeLocation>,
): RawDictionary {
    try {
        if (!fs.existsSync(file)) {
            return {};
        }
        const text = fs.readFileSync(file, 'utf8');
        const parsed = JSON.parse(text);
        if (!(parsed && typeof parsed === 'object' && !Array.isArray(parsed))) {
            return {};
        }
        if (locations) {
            recordLocations(text, file, Object.keys(parsed), locations);
        }
        return parsed;
    } catch (e) {
        console.warn(`[gcode] Failed to parse dictionary file ${file}:`, e);
        return {};
    }
}

