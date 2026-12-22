/**
 * Small filesystem helpers shared by the dictionary loaders, the
 * dictionary editor and profile import/export: tolerant JSON reads,
 * dictionary-file writes in the bundled 4-space style, single-entry
 * upserts, merges, directory copies and JSON file listing.
 */
import * as fs from "fs";
import * as path from "path";
import { RawDictionary } from "./loader";

/**
 * Reads and parses a JSON file; returns undefined on missing/invalid.
 *
 * @param file absolute path of the JSON file
 * @returns the parsed value, or undefined
 */
export function readJsonFile(file: string): unknown | undefined {
	try {
		if (!fs.existsSync(file)) {
			return undefined;
		}
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

/**
 * Reads a dictionary JSON file as a raw code map; {} when missing/invalid.
 *
 * @param file absolute path of the dictionary JSON file
 * @returns the parsed {@linkcode RawDictionary}, or {}
 */
export function readDictionaryFile(file: string): RawDictionary {
	const data = readJsonFile(file);
	return data && typeof data === "object" && !Array.isArray(data) ? (data as RawDictionary) : {};
}

/**
 * Writes JSON with the 4-space indent used by the bundled dictionaries.
 * Creates parent directories as needed.
 *
 * @param file absolute path to write
 * @param data value to serialize
 */
export function writeJsonFile(file: string, data: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data, null, "    ") + "\n", "utf8");
}

/**
 * Writes a dictionary file, preserving key order of the existing object.
 *
 * @param file absolute path of the dictionary JSON file
 * @param data {@linkcode RawDictionary} to serialize
 */
export function writeDictionaryFile(file: string, data: RawDictionary): void {
	writeJsonFile(file, data);
}

/**
 * Sets or deletes one entry in a dictionary file.
 *
 * @param file absolute path of the dictionary JSON file
 * @param code dictionary key to set or remove
 * @param value new entry value, or null to delete the key
 */
export function upsertDictionaryEntry(file: string, code: string, value: unknown | null): void {
	const data = readDictionaryFile(file);
	if (value === null) {
		delete data[code];
	} else {
		data[code] = value as RawDictionary[string];
	}
	writeDictionaryFile(file, data);
}

/**
 * Merges `source` entries into the dictionary at `file`.
 * Returns the number of keys written (imported keys win).
 *
 * @param file absolute path of the target dictionary JSON file
 * @param source entries to merge in
 * @returns number of keys written
 */
export function mergeDictionaryFile(file: string, source: RawDictionary): number {
	const data = readDictionaryFile(file);
	let count = 0;
	for (const [k, v] of Object.entries(source)) {
		data[k] = v;
		count++;
	}
	writeDictionaryFile(file, data);
	return count;
}

/**
 * Recursively copies a directory (used by profile export/import).
 *
 * @param src source directory
 * @param dest destination directory, created if missing
 */
export function copyDir(src: string, dest: string): void {
	fs.mkdirSync(dest, { recursive: true });
	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		const s = path.join(src, entry.name);
		const d = path.join(dest, entry.name);
		if (entry.isDirectory()) {
			copyDir(s, d);
		} else {
			fs.copyFileSync(s, d);
		}
	}
}

/**
 * Lists *.json files directly inside dir (non-recursive), sorted.
 *
 * @param dir directory to scan
 * @returns sorted file names, or [] when `dir` is missing
 */
export function listJsonFiles(dir: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}
	return fs
		.readdirSync(dir)
		.filter((f) => f.toLowerCase().endsWith(".json"))
		.sort();
}
