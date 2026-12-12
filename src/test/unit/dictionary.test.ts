import * as assert from "assert";
import { normalizeCode, parseProfileRef } from "../../dictionary/dictionaryService";
import { parseCodeSpec } from "../../dictionary/loader";

describe("normalizeCode", () => {
	it("uppercases and strips leading zeros", () => {
		assert.strictEqual(normalizeCode("g01"), "G1");
		assert.strictEqual(normalizeCode("G00"), "G0");
		assert.strictEqual(normalizeCode("m03"), "M3");
		assert.strictEqual(normalizeCode(" G10 "), "G10");
	});

	it("preserves decimals", () => {
		assert.strictEqual(normalizeCode("g68.2"), "G68.2");
		assert.strictEqual(normalizeCode("G05.1"), "G5.1");
	});
});

describe("parseProfileRef", () => {
	it("parses kind:id strings", () => {
		assert.deepStrictEqual(parseProfileRef("manufacturer:fanuc"), { kind: "manufacturer", id: "fanuc" });
		assert.deepStrictEqual(parseProfileRef("machine:prusa-mini"), { kind: "machine", id: "prusa-mini" });
	});

	it("falls back to none", () => {
		assert.deepStrictEqual(parseProfileRef("none"), { kind: "none" });
		assert.deepStrictEqual(parseProfileRef(undefined), { kind: "none" });
		assert.deepStrictEqual(parseProfileRef("bogus"), { kind: "none" });
	});
});

describe("parseCodeSpec", () => {
	it("handles plain string entries", () => {
		assert.deepStrictEqual(parseCodeSpec("Linear move"), { description: "Linear move" });
	});

	it("handles object entries with parameters and variants", () => {
		const spec = parseCodeSpec({
			description: "Drill cycle",
			parameters: { X: "X position", Z: "Depth" },
			variants: ["Simple", { label: "Peck drill", parameters: "Q" }],
		});
		assert.strictEqual(spec.description, "Drill cycle");
		assert.strictEqual(spec.parameters?.X, "X position");
		assert.strictEqual(spec.variants?.length, 2);
		assert.strictEqual(spec.variants?.[0].label, "Simple");
		assert.strictEqual(spec.variants?.[1].parameters, "Q");
	});
});
