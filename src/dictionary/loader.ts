import * as fs from 'fs';
import * as path from 'path';

/** Raw code -> description map as found in dictionary JSON files. */
export type RawDictionary = Record<string, string | { description?: string }>;

/**
 * Reads every *.json file in `dir` except files named `excludeNames`,
 * parses each as a RawDictionary and merges them (later files win).
 */
export function loadCodeFiles(dir: string, excludeNames: string[] = []): RawDictionary {
    const result: RawDictionary = {};
    if (!fs.existsSync(dir)) {
        return result;
    }
    const files = fs.readdirSync(dir)
        .filter(f => f.toLowerCase().endsWith('.json') && !excludeNames.includes(f.toLowerCase()))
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

/** Normalizes a raw dictionary value to a plain description string. */
export function describeValue(value: string | { description?: string }): string {
    if (typeof value === 'string') {
        return value;
    }
    return value?.description ?? '';
}
