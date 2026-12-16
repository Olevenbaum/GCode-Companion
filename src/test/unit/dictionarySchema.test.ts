import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

const DICT_DIR = path.join(__dirname, "..", "..", "..", "dictionaries");
const META_FILES = new Set(["manufacturer.json", "machine.json"]);
const CODE_KEY = /^[A-Z]\d+(\.\d+)?$/;
const ENTRY_KEYS = new Set(["description", "group", "parameters", "variants"]);
const VARIANT_KEYS = new Set(["label", "parameters", "snippet", "selector", "parameterDocs"]);
const SELECTOR_KEYS = new Set(["param", "value"]);
const META_KEYS = new Set(["id", "label", "manufacturer", "format"]);
const FORMAT_KEYS = new Set(["programStart", "programEnd", "allowMultipleMCodes", "lineTerminator"]);
const TERMINATOR_MIXED_KEYS = new Set(["char", "placement"]);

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
	if (e.group !== undefined && (typeof e.group !== "number" || !Number.isInteger(e.group) || e.group < 0 || e.group > 22)) {
		errors.push(`${where}: "group" must be an integer 0-22`);
	}
	if (e.parameters !== undefined) {
		checkStringMap(e.parameters, `${where}.parameters`, errors);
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
						if (typeof s.param !== "string" || (typeof s.value !== "string" && typeof s.value !== "number")) {
							errors.push(`${vw}.selector: requires "param" (string) and "value" (string|number)`);
						}
					}
				}
				if (ve.parameterDocs !== undefined) {
					checkStringMap(ve.parameterDocs, `${vw}.parameterDocs`, errors);
				}
			});
		}
	}
}

describe("dictionary schema validation", () => {
	const files = [...jsonFiles(DICT_DIR)];

	it("finds dictionary files", () => {
		assert.ok(files.length > 10, `expected dictionary files, found ${files.length}`);
	});

	for (const file of files) {
		const rel = path.relative(DICT_DIR, file);
		it(`validates ${rel}`, () => {
			const data = JSON.parse(fs.readFileSync(file, "utf8"));
			const errors: string[] = [];
			assert.strictEqual(typeof data, "object");
			assert.ok(data !== null && !Array.isArray(data), "top level must be an object");

			if (META_FILES.has(path.basename(file))) {
				for (const k of Object.keys(data)) {
					if (!META_KEYS.has(k)) {
						errors.push(`unknown key "${k}"`);
					}
				}
				if (typeof data.id !== "string" || data.id === "") {
					errors.push(`"id" is required and must be a non-empty string`);
				}
				if (data.format !== undefined) {
					const f = data.format as Record<string, unknown>;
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
											if (placement !== undefined && !["beforeComment", "endOfLine"].includes(placement as string)) {
												errors.push(`format.lineTerminator.mixed.placement must be "beforeComment" or "endOfLine"`);
											}
										}
									}
								}
							}
						}
					}
				}
			} else {
				for (const [key, value] of Object.entries(data)) {
					if (!CODE_KEY.test(key)) {
						errors.push(`"${key}": not a valid code word (expected letter + number, e.g. G1, M104.2)`);
					}
					checkEntry(key, value, key, errors);
				}
			}
			assert.deepStrictEqual(errors, [], errors.join("\n"));
		});
	}
});
