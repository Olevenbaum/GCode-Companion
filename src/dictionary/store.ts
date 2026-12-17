import * as fs from "fs";
import * as path from "path";
import { RawDictionary } from "./loader";

/** Reads and parses a JSON file; returns undefined on missing/invalid. */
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

/** Reads a dictionary JSON file as a raw code map; {} when missing/invalid. */
export function readDictionaryFile(file: string): RawDictionary {
	const data = readJsonFile(file);
	return data && typeof data === "object" && !Array.isArray(data) ? (data as RawDictionary) : {};
}

/**
 * Writes JSON with the 4-space indent used by the bundled dictionaries.
 * Creates parent directories as needed.
 */
export function writeJsonFile(file: string, data: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(data, null, "    ") + "\n", "utf8");
}

/** Writes a dictionary file, preserving key order of the existing object. */
export function writeDictionaryFile(file: string, data: RawDictionary): void {
	writeJsonFile(file, data);
}

/** Sets or deletes one entry in a dictionary file. */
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

/** Recursively copies a directory. */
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

/** Lists *.json files directly inside dir (non-recursive), sorted. */
export function listJsonFiles(dir: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}
	return fs
		.readdirSync(dir)
		.filter((f) => f.toLowerCase().endsWith(".json"))
		.sort();
}
