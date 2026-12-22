/**
 * Shared dictionary validation, used by the unit tests (CI) and the
 * "G-Code Companion: Validate Dictionaries" command. Mirrors the JSON
 * schemas in dictionaries/schemas/.
 *
 * Covers code dictionaries ({@linkcode validateCodeData}) — code-word keys,
 * entry objects with description/parameters/variants/counters — and
 * profile meta files ({@linkcode validateMetaData}) — id, format, hiddenStats,
 * source, verified. {@linkcode validateDictionaryRoot} adds structural checks:
 * per-letter file naming, profile folders missing meta files, and machine
 * profiles referencing unknown manufacturers.
 */
import * as fs from "fs";
import * as path from "path";
import { legacyFileStage } from "./deprecation";

/** matches valid code words like G1, M104.2 (letter + number + optional decimal) */
const CODE_KEY = /^[A-Z]\d+(\.\d+)?$/;
/** keys allowed on a code entry object */
const ENTRY_KEYS = new Set(["description", "group", "parameters", "variants", "counters"]);
/** keys allowed on a variant object */
const VARIANT_KEYS = new Set(["label", "parameters", "required", "snippet", "selector", "parameterDocs"]);
/** keys allowed on a parameter spec object */
const PARAM_SPEC_KEYS = new Set(["description", "type", "required", "allowedValues"]);
/** allowed values for a parameter spec's "type" */
const PARAM_TYPES = new Set(["integer", "number", "string"]);
/** keys allowed on a variant selector object */
const SELECTOR_KEYS = new Set(["param", "value"]);
/** keys allowed on a profile meta file */
const META_KEYS = new Set(["id", "label", "manufacturer", "format", "hiddenStats", "source", "verified"]);
/** keys allowed inside a meta file's "format" block */
const FORMAT_KEYS = new Set(["programStart", "programEnd", "allowMultipleMCodes", "lineTerminator"]);
/** keys allowed inside a format.lineTerminator.mixed object */
const TERMINATOR_MIXED_KEYS = new Set(["char", "placement"]);
/** meta file names recognized inside profile folders */
const META_FILE_NAMES = new Set(["manufacturer.json", "machine.json"]);
/** Profile dictionary files must be named <letter>-codes.json (g/m/t). */
const LETTER_CODE_FILE = /^([gmt])\-codes\.json$/i;
/** top-level profile layer directory names under a dictionary root */
const PROFILE_DIR_NAMES = new Set(["general", "manufacturers", "machines"]);

/** Validation outcome for a single file or folder. */
export interface FileIssues {
	/** path of the file or folder the issues belong to */
	file: string;
	/** blocking problems */
	errors: string[];
	/** non-blocking findings */
	warnings: string[];
}

/**
 * Validates a parameters map whose values may be plain doc strings or
 * full {@linkcode ParamSpec} objects.
 *
 * @param v the parameters value to check
 * @param where dotted path used in error messages, e.g. "G1.parameters"
 * @param errors array error strings are appended to
 */
function checkStringMap(v: unknown, where: string, errors: string[]): void {
	if (typeof v !== "object" || v === null || Array.isArray(v)) {
		errors.push(`${where}: must be an object of string -> string`);
		return;
	}
	for (const [k, val] of Object.entries(v)) {
		if (typeof val !== "string") {
			errors.push(`${where}.${k}: value must be a string`);
		}
	}
}

/**
 * Validates a parameters map whose values may be plain doc strings or
 * full {@linkcode ParamSpec} objects.
 *
 * @param v the parameters value to check
 * @param where dotted path used in error messages, e.g. "G1.parameters"
 * @param errors array error strings are appended to
 */
function checkParamSpecs(v: unknown, where: string, errors: string[]): void {
	if (typeof v !== "object" || v === null || Array.isArray(v)) {
		errors.push(`${where}: must be an object of parameter letter -> doc string or spec`);
		return;
	}
	for (const [k, val] of Object.entries(v)) {
		const w = `${where}.${k}`;
		if (typeof val === "string") {
			continue;
		}
		if (typeof val !== "object" || val === null || Array.isArray(val)) {
			errors.push(`${w}: must be a string or a spec object`);
			continue;
		}
		const s = val as Record<string, unknown>;
		for (const key of Object.keys(s)) {
			if (!PARAM_SPEC_KEYS.has(key)) {
				errors.push(`${w}: unknown key "${key}"`);
			}
		}
		if (s.description !== undefined && typeof s.description !== "string") {
			errors.push(`${w}.description must be a string`);
		}
		if (s.type !== undefined && (typeof s.type !== "string" || !PARAM_TYPES.has(s.type))) {
			errors.push(`${w}.type must be "integer", "number" or "string"`);
		}
		if (s.required !== undefined && typeof s.required !== "boolean") {
			errors.push(`${w}.required must be a boolean`);
		}
		if (
			s.allowedValues !== undefined &&
			(!Array.isArray(s.allowedValues) ||
				s.allowedValues.some((x) => typeof x !== "string" && typeof x !== "number"))
		) {
			errors.push(`${w}.allowedValues must be an array of strings or numbers`);
		}
	}
}

/**
 * Validates one code entry (string shorthand or object form) inside a
 * code dictionary.
 *
 * @param key the dictionary key the entry is stored under
 * @param value the entry value to check
 * @param where dotted path used in error messages
 * @param errors array error strings are appended to
 */
function checkEntry(key: string, value: unknown, where: string, errors: string[]): void {
	if (typeof value === "string") {
		return;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		errors.push(`${where}: entry must be a string or object`);
		return;
	}
	const e = value as Record<string, unknown>;
	for (const k of Object.keys(e)) {
		if (!ENTRY_KEYS.has(k)) {
			errors.push(`${where}: unknown key "${k}"`);
		}
	}
	if (typeof e.description !== "string") {
		errors.push(`${where}: "description" is required and must be a string`);
	}
	if (
		e.group !== undefined &&
		(typeof e.group !== "number" || !Number.isInteger(e.group) || e.group < 0 || e.group > 22)
	) {
		errors.push(`${where}: "group" must be an integer 0-22`);
	}
	if (e.parameters !== undefined) {
		checkParamSpecs(e.parameters, `${where}.parameters`, errors);
	}
	if (e.counters !== undefined) {
		if (!Array.isArray(e.counters) || e.counters.some((c) => typeof c !== "string" || !CODE_KEY.test(c))) {
			errors.push(`${where}: "counters" must be an array of code words (e.g. ["G40"])`);
		}
	}
	if (e.variants !== undefined) {
		if (!Array.isArray(e.variants)) {
			errors.push(`${where}: "variants" must be an array`);
		} else {
			e.variants.forEach((v, i) => {
				const vw = `${where}.variants[${i}]`;
				if (typeof v !== "object" || v === null || Array.isArray(v)) {
					errors.push(`${vw}: must be an object`);
					return;
				}
				const ve = v as Record<string, unknown>;
				for (const k of Object.keys(ve)) {
					if (!VARIANT_KEYS.has(k)) {
						errors.push(`${vw}: unknown key "${k}"`);
					}
				}
				if (ve.selector !== undefined) {
					const s = ve.selector as Record<string, unknown>;
					if (typeof s !== "object" || s === null) {
						errors.push(`${vw}.selector: must be an object`);
					} else {
						for (const k of Object.keys(s)) {
							if (!SELECTOR_KEYS.has(k)) {
								errors.push(`${vw}.selector: unknown key "${k}"`);
							}
						}
						if (
							typeof s.param !== "string" ||
							(typeof s.value !== "string" && typeof s.value !== "number")
						) {
							errors.push(`${vw}.selector: requires "param" (string) and "value" (string|number)`);
						}
					}
				}
				if (ve.required !== undefined) {
					if (
						!Array.isArray(ve.required) ||
						ve.required.some((l) => typeof l !== "string" || !/^[A-Za-z]$/.test(l))
					) {
						errors.push(`${vw}.required must be an array of parameter letters`);
					}
				}
				if (ve.parameterDocs !== undefined) {
					checkStringMap(ve.parameterDocs, `${vw}.parameterDocs`, errors);
				}
			});
		}
	}
}

/**
 * Validates a parsed code dictionary object; returns error strings.
 *
 * @param data parsed JSON content of a code dictionary file
 * @returns error strings; empty when valid
 */
export function validateCodeData(data: unknown): string[] {
	const errors: string[] = [];
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		return ["top level must be an object"];
	}
	for (const [key, value] of Object.entries(data)) {
		if (!CODE_KEY.test(key)) {
			errors.push(`"${key}": not a valid code word (expected letter + number, e.g. G1, M104.2)`);
		}
		checkEntry(key, value, key, errors);
	}
	return errors;
}

/**
 * Validates a parsed profile meta object (manufacturer.json / machine.json).
 *
 * @param data parsed JSON content of a meta file
 * @returns error strings; empty when valid
 */
export function validateMetaData(data: unknown): string[] {
	const errors: string[] = [];
	if (typeof data !== "object" || data === null || Array.isArray(data)) {
		return ["top level must be an object"];
	}
	const meta = data as Record<string, unknown>;
	for (const k of Object.keys(meta)) {
		if (!META_KEYS.has(k)) {
			errors.push(`unknown key "${k}"`);
		}
	}
	if (typeof meta.id !== "string" || meta.id === "") {
		errors.push(`"id" is required and must be a non-empty string`);
	}
	if (meta.format !== undefined) {
		const f = meta.format as Record<string, unknown>;
		if (typeof f !== "object" || f === null) {
			errors.push(`"format" must be an object`);
		} else {
			for (const k of Object.keys(f)) {
				if (!FORMAT_KEYS.has(k)) {
					errors.push(`format: unknown key "${k}"`);
				}
			}
			if (f.allowMultipleMCodes !== undefined && typeof f.allowMultipleMCodes !== "boolean") {
				errors.push(`format.allowMultipleMCodes must be a boolean`);
			}
			if (f.lineTerminator !== undefined) {
				const lt = f.lineTerminator;
				if (typeof lt !== "string") {
					if (typeof lt !== "object" || lt === null || Array.isArray(lt)) {
						errors.push(`format.lineTerminator must be a string or an object`);
					} else {
						for (const k of Object.keys(lt)) {
							if (!["code", "comment", "mixed"].includes(k)) {
								errors.push(`format.lineTerminator: unknown key "${k}"`);
							}
						}
						const mixed = (lt as Record<string, unknown>).mixed;
						if (mixed !== undefined && typeof mixed !== "string") {
							if (typeof mixed !== "object" || mixed === null || Array.isArray(mixed)) {
								errors.push(`format.lineTerminator.mixed must be a string or an object`);
							} else {
								for (const k of Object.keys(mixed)) {
									if (!TERMINATOR_MIXED_KEYS.has(k)) {
										errors.push(`format.lineTerminator.mixed: unknown key "${k}"`);
									}
								}
								const placement = (mixed as Record<string, unknown>).placement;
								if (
									placement !== undefined &&
									!["beforeComment", "endOfLine"].includes(placement as string)
								) {
									errors.push(
										`format.lineTerminator.mixed.placement must be "beforeComment" or "endOfLine"`,
									);
								}
							}
						}
					}
				}
			}
		}
	}
	if (meta.hiddenStats !== undefined) {
		if (!Array.isArray(meta.hiddenStats) || meta.hiddenStats.some((s) => typeof s !== "string" || s === "")) {
			errors.push(`"hiddenStats" must be an array of non-empty stat id strings`);
		}
	}
	if (meta.source !== undefined) {
		const sources = Array.isArray(meta.source) ? meta.source : [meta.source];
		if (sources.some((s) => typeof s !== "string" || s.trim() === "")) {
			errors.push(
				`"source" must be a non-empty string or an array of non-empty strings (documentation URLs or references)`,
			);
		}
	}
	if (meta.verified !== undefined && typeof meta.verified !== "boolean") {
		errors.push(`"verified" must be a boolean`);
	}
	return errors;
}

/**
 * Validates one JSON file on disk; meta files are detected by name.
 *
 * @param file absolute path of the JSON file
 * @returns error strings; empty when valid
 */
export function validateJsonFile(file: string): string[] {
	let data: unknown;
	try {
		data = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (e) {
		return [`invalid JSON: ${e instanceof Error ? e.message : String(e)}`];
	}
	return META_FILE_NAMES.has(path.basename(file).toLowerCase()) ? validateMetaData(data) : validateCodeData(data);
}

/**
 * Recursively yields every *.json file under `dir`, skipping schemas/.
 *
 * @param dir directory to scan
 * @returns generator of absolute file paths
 */
function* jsonFiles(dir: string): Generator<string> {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name !== "schemas") {
				yield* jsonFiles(p);
			}
		} else if (e.name.endsWith(".json")) {
			yield p;
		}
	}
}

/**
 * Collects manufacturer ids defined under manufacturers/<id>/manufacturer.json in a root.
 *
 * @param root dictionary root to scan
 * @returns set of manufacturer ids (meta "id" or folder name)
 */
export function manufacturerIdsIn(root: string): Set<string> {
	const ids = new Set<string>();
	const mfrDir = path.join(root, "manufacturers");
	if (!fs.existsSync(mfrDir)) {
		return ids;
	}
	for (const folder of fs.readdirSync(mfrDir)) {
		const meta = path.join(mfrDir, folder, "manufacturer.json");
		if (fs.existsSync(meta)) {
			try {
				const data = JSON.parse(fs.readFileSync(meta, "utf8")) as { id?: string };
				ids.add(data.id ?? folder);
			} catch {}
		}
	}
	return ids;
}

/**
 * Validates a dictionary root: every *.json under it (skipping schemas/).
 * Also reports structural problems: profile folders without a meta file,
 * and machine profiles whose "manufacturer" isn't among `knownManufacturers`
 * (pass the union of manufacturer ids across all roots to enable the check).
 *
 * @param root dictionary root directory to validate
 * @param knownManufacturers optional set of valid manufacturer ids for cross-checks
 * @returns {@linkcode FileIssues} per offending file plus the number of files checked
 */
export function validateDictionaryRoot(
	root: string,
	knownManufacturers?: Set<string>,
): { issues: FileIssues[]; fileCount: number } {
	/** issues collected across all files and folders */
	const issues: FileIssues[] = [];
	/** number of JSON files examined */
	let fileCount = 0;
	if (!fs.existsSync(root)) {
		return { issues, fileCount };
	}

	/** manufacturer ids valid for machine.json cross-checks in this root */
	const allManufacturers = knownManufacturers
		? new Set([...knownManufacturers, ...manufacturerIdsIn(root)])
		: manufacturerIdsIn(root);

	for (const file of jsonFiles(root)) {
		fileCount++;
		const rel = path.relative(root, file);
		const errors = validateJsonFile(file);
		const warnings: string[] = [];

		const isProfileFile =
			rel.split(path.sep).length > 1 &&
			PROFILE_DIR_NAMES.has(rel.split(path.sep)[0].toLowerCase()) &&
			!META_FILE_NAMES.has(path.basename(file).toLowerCase());
		if (isProfileFile) {
			checkLetterFileName(file, path.basename(file), errors, warnings);
		}

		if (errors.length > 0 || warnings.length > 0) {
			issues.push({ file, errors, warnings });
		}
		const mfrErrors = manufacturerRefErrors(file, allManufacturers);
		if (mfrErrors.length > 0) {
			issues.push({ file, errors: mfrErrors, warnings: [] });
		}
	}

	for (const kind of ["manufacturers", "machines"]) {
		const dir = path.join(root, kind);
		if (!fs.existsSync(dir)) {
			continue;
		}
		const metaName = kind === "manufacturers" ? "manufacturer.json" : "machine.json";
		for (const folder of fs.readdirSync(dir)) {
			const profileDir = path.join(dir, folder);
			if (!fs.statSync(profileDir).isDirectory()) {
				continue;
			}
			if (!fs.existsSync(path.join(profileDir, metaName))) {
				issues.push({
					file: profileDir,
					errors: [`missing ${metaName} — profile folders need a meta file to be recognized`],
					warnings: [],
				});
			}
		}
	}
	return { issues, fileCount };
}

/**
 * Applies the `<letter>-codes.json` naming rule and the wrong-letter
 * warning to a single profile code file, appending to `errors`/`warnings`.
 *
 * @param file absolute path of the JSON file
 * @param base file name used in messages
 * @param errors error strings to append to
 * @param warnings warning strings to append to
 */
function checkLetterFileName(file: string, base: string, errors: string[], warnings: string[]): void {
	const letterMatch = LETTER_CODE_FILE.exec(base);
	if (!letterMatch) {
		const msg = `"${base}" — profile dictionaries must be split per letter: use g-codes.json, m-codes.json and/or t-codes.json (codes.json and other names are deprecated)`;
		if (legacyFileStage() >= 2) {
			errors.push(msg);
		} else {
			warnings.push(msg);
		}
		return;
	}
	const letter = letterMatch[1].toUpperCase();
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
		const wrong = Object.keys(data).filter((k) => !k.toUpperCase().startsWith(letter));
		if (wrong.length > 0) {
			warnings.push(
				`${wrong.length} entr${wrong.length === 1 ? "y does" : "ies do"} not start with ${letter} (${wrong.slice(0, 5).join(", ")}${wrong.length > 5 ? ", …" : ""}) — move them to the matching *-codes.json file`,
			);
		}
	} catch {}
}

/**
 * Returns the "manufacturer does not match any known id" error for a
 * machine.json file, or an empty array when the reference is fine.
 *
 * @param file absolute path of the JSON file
 * @param allManufacturers set of valid manufacturer ids
 * @returns error strings; empty when not applicable or valid
 */
function manufacturerRefErrors(file: string, allManufacturers: Set<string>): string[] {
	if (path.basename(file).toLowerCase() !== "machine.json" || allManufacturers.size === 0) {
		return [];
	}
	try {
		const data = JSON.parse(fs.readFileSync(file, "utf8")) as { manufacturer?: string };
		if (data.manufacturer && !allManufacturers.has(data.manufacturer)) {
			return [`"manufacturer": "${data.manufacturer}" does not match any known manufacturer id`];
		}
	} catch {}
	return [];
}

/**
 * Validates a single profile folder ({kind}s/{id}/) rather than a whole
 * dictionary root: every *.json inside is checked, non-meta files must
 * follow the `<letter>-codes.json` naming rule, and machine.json's
 * "manufacturer" is cross-checked against `knownManufacturers`.
 *
 * @param dir absolute path of the profile directory
 * @param metaName expected meta file name ("manufacturer.json" or "machine.json")
 * @param knownManufacturers optional set of valid manufacturer ids for cross-checks
 * @returns {@linkcode FileIssues} per offending file plus the number of files checked
 */
export function validateProfileDir(
	dir: string,
	metaName: string,
	knownManufacturers?: Set<string>,
): { issues: FileIssues[]; fileCount: number } {
	const issues: FileIssues[] = [];
	let fileCount = 0;
	if (!fs.existsSync(dir)) {
		return { issues, fileCount };
	}
	if (!fs.existsSync(path.join(dir, metaName))) {
		issues.push({
			file: dir,
			errors: [`missing ${metaName} — profile folders need a meta file to be recognized`],
			warnings: [],
		});
	}
	const allManufacturers = knownManufacturers ?? manufacturerIdsIn(path.dirname(path.dirname(dir)));
	for (const file of jsonFiles(dir)) {
		fileCount++;
		const base = path.basename(file);
		const errors = validateJsonFile(file);
		const warnings: string[] = [];
		if (!META_FILE_NAMES.has(base.toLowerCase())) {
			checkLetterFileName(file, base, errors, warnings);
		}
		if (errors.length > 0 || warnings.length > 0) {
			issues.push({ file, errors, warnings });
		}
		const mfrErrors = manufacturerRefErrors(file, allManufacturers);
		if (mfrErrors.length > 0) {
			issues.push({ file, errors: mfrErrors, warnings: [] });
		}
	}
	return { issues, fileCount };
}

/**
 * Lists profile dictionary files whose names don't follow the
 * <letter>-codes.json convention (codes.json and friends). Used for the
 * deprecation warning shown to users with legacy profiles.
 *
 * @param root dictionary root to scan
 * @returns root-relative paths of legacy-named dictionary files
 */
export function collectLegacyFiles(root: string): string[] {
	const legacy: string[] = [];
	if (!fs.existsSync(root)) {
		return legacy;
	}
	for (const file of jsonFiles(root)) {
		const rel = path.relative(root, file);
		const parts = rel.split(path.sep);
		if (parts.length <= 1 || !PROFILE_DIR_NAMES.has(parts[0].toLowerCase())) {
			continue;
		}
		const base = path.basename(file);
		if (META_FILE_NAMES.has(base.toLowerCase()) || LETTER_CODE_FILE.test(base)) {
			continue;
		}
		legacy.push(rel);
	}
	return legacy;
}
