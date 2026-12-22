/**
 * Low-level dictionary file loading and entry normalization.
 *
 * Reads `*.json` code-definition files from disk into {@linkcode RawDictionary}
 * maps, records source locations for clickable "Source" links, and parses
 * raw JSON values into the normalized {@linkcode ParsedCode} / {@linkcode CodeSpec}
 * shapes consumed by {@linkcode CodeEntry} construction in dictionaryService.
 */
import * as fs from "fs";
import * as path from "path";
import { CodeVariant, ParamSpec } from "./types";
import { legacyFileStage } from "./deprecation";

/** Object form of a dictionary entry as written in profile JSON files. */
export interface CodeSpec {
	/** short description, may contain Markdown */
	description?: string;
	/** parameter letter -> documentation, or a full {@linkcode ParamSpec} object */
	parameters?: Record<string, string | ParamSpec>;
	/** alternative usages of the code — see {@linkcode CodeVariant} */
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
 *
 * @param text raw file contents to scan
 * @param file absolute path recorded into each {@linkcode CodeLocation}
 * @param keys top-level dictionary keys to locate
 * @param locations map filled with key -> {@linkcode CodeLocation}
 */
function recordLocations(text: string, file: string, keys: string[], locations: Map<string, CodeLocation>): void {
	for (const key of keys) {
		/** character offset of the key's opening quote, or -1 when absent */
		const idx = text.indexOf(`"${key}"`);
		if (idx < 0) {
			continue;
		}
		locations.set(key, { file, line: text.slice(0, idx).split("\n").length });
	}
}

/** Normalized view of a {@linkcode RawDictionary} value after parsing. */
export interface ParsedCode {
	/** short description, may contain Markdown */
	description: string;
	/** parameter letter -> {@linkcode ParamSpec} */
	parameters?: Record<string, ParamSpec>;
	/** alternative usages — see {@linkcode CodeVariant} */
	variants?: CodeVariant[];
	/** modal group number, e.g. 1 = motion */
	group?: number;
	/** codes that cancel this code's modal effect */
	counters?: string[];
}

/**
 * Normalizes a raw parameters map: plain-string values become
 * `{description: value}` {@linkcode ParamSpec} objects and letters are
 * upper-cased.
 *
 * @param raw parameters map from a {@linkcode CodeSpec}, or undefined
 * @returns normalized letter -> {@linkcode ParamSpec} map, or undefined when `raw` is absent
 */
function parseParams(raw: Record<string, string | ParamSpec> | undefined): Record<string, ParamSpec> | undefined {
	if (!raw) {
		return undefined;
	}
	/** normalized output map being built */
	const out: Record<string, ParamSpec> = {};
	for (const [letter, v] of Object.entries(raw)) {
		out[letter.toUpperCase()] =
			typeof v === "string" ? { description: v } : { ...v, description: v.description ?? "" };
	}
	return out;
}

/**
 * Parses a raw dictionary value into description + parameter docs + variants.
 * Accepts the shorthand string form (description only) as well as the
 * object form described by {@linkcode CodeSpec}.
 *
 * @param value raw dictionary value from a {@linkcode RawDictionary}
 * @returns normalized {@linkcode ParsedCode}
 */
export function parseCodeSpec(value: string | CodeSpec | undefined): ParsedCode {
	if (typeof value === "string" || value === undefined) {
		return { description: value ?? "" };
	}
	/** normalized variant list; string variants become `{label}` objects */
	const variants = Array.isArray(value.variants)
		? value.variants.map((v): CodeVariant =>
				typeof v === "string"
					? { label: v }
					: {
							label: v.label,
							parameters: v.parameters,
							required: v.required,
							snippet: v.snippet,
							selector: v.selector,
							parameterDocs: v.parameterDocs,
						},
			)
		: undefined;
	/** counter codes filtered down to plain strings */
	const counters = Array.isArray(value.counters)
		? value.counters.filter((c): c is string => typeof c === "string")
		: undefined;
	return {
		description: value.description ?? "",
		parameters: parseParams(value.parameters),
		variants: variants?.length ? variants : undefined,
		...(typeof value.group === "number" ? { group: value.group } : {}),
		...(counters?.length ? { counters } : {}),
	};
}

/**
 * Reads every *.json file in `dir` except files named `excludeNames`,
 * parses each as a RawDictionary and merges them (later files win).
 * Since deprecation stage 3 (extension >= 1.9.0) only <letter>-codes.json
 * files are loaded — legacy names like codes.json are ignored.
 *
 * @param dir directory to scan for dictionary JSON files
 * @param excludeNames file names to skip (e.g. meta files), matched case-insensitively
 * @param locations optional map filled with key -> {@linkcode CodeLocation} for source links
 * @returns merged {@linkcode RawDictionary}; empty when `dir` is missing or unreadable
 */
export function loadCodeFiles(
	dir: string,
	excludeNames: string[] = [],
	locations?: Map<string, CodeLocation>,
): RawDictionary {
	/** merged dictionary accumulated across files (later files win) */
	const result: RawDictionary = {};
	if (!fs.existsSync(dir)) {
		return result;
	}
	/** when true (deprecation stage 3), only <letter>-codes.json files count */
	const strictNames = legacyFileStage() >= 3;
	/** sorted JSON file names that pass the name/exclusion filters */
	const files = fs
		.readdirSync(dir)
		.filter((f) => f.toLowerCase().endsWith(".json") && !excludeNames.includes(f.toLowerCase()))
		.filter((f) => !strictNames || /^[gmt]\-codes\.json$/i.test(f))
		.sort();
	for (const file of files) {
		try {
			const filePath = path.join(dir, file);
			const text = fs.readFileSync(filePath, "utf8");
			const parsed = JSON.parse(text);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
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

/**
 * Reads a single dictionary file; returns {} when missing or invalid.
 *
 * @param file absolute path of the JSON file
 * @param locations optional map filled with key -> {@linkcode CodeLocation} for source links
 * @returns the parsed {@linkcode RawDictionary}, or {} on any failure
 */
export function loadCodeFile(file: string, locations?: Map<string, CodeLocation>): RawDictionary {
	try {
		if (!fs.existsSync(file)) {
			return {};
		}
		const text = fs.readFileSync(file, "utf8");
		const parsed = JSON.parse(text);
		if (!(parsed && typeof parsed === "object" && !Array.isArray(parsed))) {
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
