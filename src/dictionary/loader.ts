import * as fs from 'fs';
import * as path from 'path';
import { CodeVariant } from './types';
import { legacyFileStage } from './deprecation';

/** Object form of a dictionary entry. */
export interface CodeSpec {
    description?: string;
    /** parameter letter -> documentation */
    parameters?: Record<string, string>;
    variants?: (string | CodeVariant)[];
    /** modal group number, e.g. 1 = motion */
    group?: number;
    /** codes that cancel this code's modal effect, e.g. ["G40"] for G41 */
    counters?: string[];
}

/** Raw code -> spec map as found in dictionary JSON files. */
export type RawDictionary = Record<string, string | CodeSpec>;

/** Normalized view of a dictionary value. */
export interface ParsedCode {
    description: string;
    parameters?: Record<string, string>;
    variants?: CodeVariant[];
    group?: number;
    counters?: string[];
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
        parameters: value.parameters,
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
export function loadCodeFiles(dir: string, excludeNames: string[] = []): RawDictionary {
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
            const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                Object.assign(result, parsed);
            }
        } catch (e) {
            console.warn(`[gcode] Failed to parse dictionary file ${file}:`, e);
        }
    }
    return result;
}

/** Reads a single dictionary file; returns {} when missing or invalid. */
export function loadCodeFile(file: string): RawDictionary {
    try {
        if (!fs.existsSync(file)) {
            return {};
        }
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
        console.warn(`[gcode] Failed to parse dictionary file ${file}:`, e);
        return {};
    }
}

