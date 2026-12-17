import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { validateJsonFile } from "../../dictionary/validate";

const DICT_DIR = path.join(__dirname, "..", "..", "..", "dictionaries");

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

describe("dictionary schema validation", () => {
	const files = [...jsonFiles(DICT_DIR)];

	it("finds dictionary files", () => {
		assert.ok(files.length > 10, `expected dictionary files, found ${files.length}`);
	});

	for (const file of files) {
		const rel = path.relative(DICT_DIR, file);
		it(`validates ${rel}`, () => {
			const errors = validateJsonFile(file);
			assert.deepStrictEqual(errors, [], errors.join("\n"));
		});
	}
});
