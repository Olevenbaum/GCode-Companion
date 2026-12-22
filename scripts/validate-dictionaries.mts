#!/usr/bin/env node
/**
 * Validates every dictionary JSON file under dictionaries/ against the
 * JSON Schemas in dictionaries/schemas/ — the same schemata VS Code uses
 * for editor squiggles via package.json jsonValidation. Runs standalone
 * (no extension compile needed) so CI can gate on it.
 *
 * Usage: node scripts/validate-dictionaries.mts [dir]
 * Requires Node.js >= 22.18 (native TypeScript type stripping) or Bun.
 * Exit code 0 = all files valid, 1 = schema violations found.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, basename, relative, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import type { ValidateFunction } from "ajv";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "dictionaries");
const targetDir = process.argv[2] ? resolve(process.argv[2]) : root;
const schemaDir = join(root, "schemas");

const ajv = new Ajv({ allErrors: true, strict: false });

/** Maps a dictionary filename to its schema file (null = skip). */
function schemaFor(name: string): string | null {
	const lower = name.toLowerCase();
	if (lower === "manufacturer.json" || lower === "machine.json") {
		return "profile.schema.json";
	}
	const letter = /^(g|m|t)-codes\.json$/.exec(lower)?.[1];
	if (letter && existsSync(join(schemaDir, `${letter}-codes.schema.json`))) {
		return `${letter}-codes.schema.json`;
	}
	if (lower.endsWith("-codes.json") || lower === "codes.json" || lower === "dictionary.json") {
		return "codes.schema.json";
	}
	return null;
}

function* jsonFiles(dir: string): Generator<string> {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) {
			if (e.name !== "schemas" && e.name !== "node_modules") {
				yield* jsonFiles(p);
			}
		} else if (e.name.endsWith(".json")) {
			yield p;
		}
	}
}

const validators = new Map<string, ValidateFunction>();
function validatorFor(schemaFile: string): ValidateFunction {
	let v = validators.get(schemaFile);
	if (!v) {
		const schema = JSON.parse(readFileSync(join(schemaDir, schemaFile), "utf8"));
		v = ajv.compile(schema);
		validators.set(schemaFile, v);
	}
	return v;
}

let checked = 0;
let failed = 0;
const failures: string[] = [];

for (const file of jsonFiles(targetDir)) {
	const schemaFile = schemaFor(basename(file));
	if (!schemaFile) {
		continue;
	}
	let data: unknown;
	try {
		data = JSON.parse(readFileSync(file, "utf8"));
	} catch (e) {
		failed++;
		failures.push(`${relative(process.cwd(), file)}: invalid JSON — ${e instanceof Error ? e.message : String(e)}`);
		continue;
	}
	const validate = validatorFor(schemaFile);
	checked++;
	if (!validate(data)) {
		failed++;
		for (const err of validate.errors ?? []) {
			const where = err.instancePath || "/";
			failures.push(`${relative(process.cwd(), file)}${where}: ${err.message}`);
		}
	}
}

if (failed > 0) {
	console.error(`Dictionary schema validation FAILED (${failed} file(s) with errors):`);
	for (const f of failures) {
		console.error(`  ${f}`);
	}
	process.exit(1);
}
console.log(`Dictionary schema validation OK — ${checked} file(s) checked against dictionaries/schemas/`);
