import * as assert from "assert";
import { normalizeCode, parseProfileRef } from "../../dictionary/dictionaryService";
import { parseCodeSpec } from "../../dictionary/loader";
import { parameterIssues, parseParamValues, selectVariant, selectorIssues, selectorLabel, selectorParams } from "../../dictionary/variantSelection";
import { compareCodes } from "../../dictionary/codeOrder";
import { CodeEntry } from "../../dictionary/types";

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
		assert.strictEqual(spec.parameters?.X.description, "X position");
		assert.strictEqual(spec.parameters?.Z.description, "Depth");
		assert.strictEqual(spec.variants?.length, 2);
		assert.strictEqual(spec.variants?.[0].label, "Simple");
		assert.strictEqual(spec.variants?.[1].parameters, "Q");
	});

	it("passes through variant selectors and parameterDocs", () => {
		const spec = parseCodeSpec({
			description: "Mode select",
			parameters: { P: "Mode", X: "X pos" },
			variants: [
				{ label: "Mode A", parameters: "PX", selector: { param: "P", value: 1 } },
				{
					label: "Mode B",
					parameters: "PY",
					selector: { param: "P", value: 2 },
					parameterDocs: { Y: "Y pos (mode B)" },
				},
			],
		});
		assert.deepStrictEqual(spec.variants?.[0].selector, { param: "P", value: 1 });
		assert.strictEqual(spec.variants?.[1].parameterDocs?.Y, "Y pos (mode B)");
	});

	it("passes through the modal group", () => {
		const spec = parseCodeSpec({ description: "Linear move", group: 1 });
		assert.strictEqual(spec.group, 1);
		assert.strictEqual(parseCodeSpec({ description: "No group" }).group, undefined);
	});

	it("passes through counter codes, ignoring non-strings", () => {
		const spec = parseCodeSpec({
			description: "Cutter comp left",
			counters: ["G40", 42 as unknown as string],
		});
		assert.deepStrictEqual(spec.counters, ["G40"]);
		assert.strictEqual(parseCodeSpec({ description: "No counters" }).counters, undefined);
	});

	it("normalizes rich parameter specs and uppercase letters", () => {
		const spec = parseCodeSpec({
			description: "Rich params",
			parameters: {
				p: { description: "Mode", type: "integer", required: true, allowedValues: [0, 1, 2] },
				x: "Plain doc",
			},
			variants: [{ label: "V", parameters: "PX", required: ["X", "Y"] }],
		});
		assert.deepStrictEqual(spec.parameters?.P, {
			description: "Mode",
			type: "integer",
			required: true,
			allowedValues: [0, 1, 2],
		});
		assert.deepStrictEqual(spec.parameters?.X, { description: "Plain doc" });
		assert.deepStrictEqual(spec.variants?.[0].required, ["X", "Y"]);
	});
});

describe("variantSelection", () => {
	const entry: CodeEntry = {
		code: "G1",
		description: "test",
		source: "general",
		origin: "test",
		parameters: {
			P: { description: "Mode" },
			X: { description: "X pos" },
			Y: { description: "Y pos" },
		},
		variants: [
			{ label: "First", parameters: "PX", selector: { param: "P", value: 1 } },
			{ label: "Second", parameters: "PY", selector: { param: "P", value: 2 } },
		],
	};

	it("parseParamValues reads letter/value pairs", () => {
		const p = parseParamValues("P2 X-10.5 Y#3");
		assert.strictEqual(p.get("P"), "2");
		assert.strictEqual(p.get("X"), "-10.5");
		assert.strictEqual(p.get("Y"), "#3");
	});

	it("selects the variant matching the selector value", () => {
		assert.strictEqual(selectVariant(entry, parseParamValues("P2 Y5"))?.index, 1);
		assert.strictEqual(selectVariant(entry, parseParamValues("P1 X5"))?.index, 0);
	});

	it("matches selector values numerically", () => {
		assert.strictEqual(selectVariant(entry, parseParamValues("P2.0"))?.index, 1);
		assert.strictEqual(selectVariant(entry, parseParamValues("P02"))?.index, 1);
	});

	it("defaults to the first variant without a selector param", () => {
		const s = selectVariant(entry, parseParamValues("X5"));
		assert.strictEqual(s?.index, 0);
		assert.strictEqual(s?.matched, false);
	});

	it("defaults to first variant on unmatched selector value", () => {
		const s = selectVariant(entry, parseParamValues("P9"));
		assert.strictEqual(s?.index, 0);
		assert.strictEqual(s?.matched, false);
	});

	it("collects selector params and labels", () => {
		assert.deepStrictEqual([...selectorParams(entry)], ["P"]);
		assert.strictEqual(selectorLabel({ param: "p", value: 2 }), "P2");
	});

	it("selectorIssues flags decimals, leading zeros and negatives", () => {
		assert.strictEqual(selectorIssues("G1 P2 X5", entry).length, 0);
		assert.strictEqual(selectorIssues("G1 P2.0", entry).length, 1);
		assert.strictEqual(selectorIssues("G1 P02", entry).length, 1);
		assert.strictEqual(selectorIssues("G1 P-1", entry).length, 1);
		assert.strictEqual(selectorIssues("N10 G1 P2 ; comment", entry).length, 0);
	});

	it("selectorIssues skips variables and non-selector params", () => {
		assert.strictEqual(selectorIssues("G1 P#2", entry).length, 0);
		assert.strictEqual(selectorIssues("G1 P+2", entry).length, 0);
		// X is not a selector param — decimals fine
		assert.strictEqual(selectorIssues("G1 X2.5", entry).length, 0);
		// entry without selectors -> nothing
		const plain: CodeEntry = { ...entry, variants: [{ label: "v", parameters: "X" }] };
		assert.strictEqual(selectorIssues("G1 P2.5", plain).length, 0);
	});

	it("parameterIssues flags undocumented letters and unmatched selectors", () => {
		// entry documents P, X, Y + variants PX / PY
		assert.strictEqual(parameterIssues("G1 P2 Y5", entry).length, 0);
		assert.strictEqual(parameterIssues("G1 P9 X5", entry).length, 1); // P9 matches nothing
		assert.strictEqual(parameterIssues("G1 Q5", entry).length, 1); // Q undocumented
		assert.strictEqual(parameterIssues("G90 G1 X5", entry).length, 0); // params after last code
		assert.strictEqual(parameterIssues("G1 X[#1 GT 5]", entry).length, 0); // brackets ignored
		assert.strictEqual(parameterIssues("G1 P#2", entry).length, 0); // variable value ok
	});

	it("parameterIssues flags letters outside the matched variant's set", () => {
		// P2 selects the "PY" variant — X is documented but not valid there
		assert.strictEqual(parameterIssues("G1 P2 Y5 X1", entry).length, 1);
		assert.strictEqual(parameterIssues("G1 P2 Y5", entry).length, 0);
		// unmatched selector -> no strict check
		assert.strictEqual(parameterIssues("G1 P9 Y5 X1", entry).length, 1); // only P9 issue
		// variant without its own parameters string -> no strict check
		const loose: CodeEntry = {
			...entry,
			variants: [{ label: "v", selector: { param: "P", value: 2 } }],
		};
		assert.strictEqual(parameterIssues("G1 P2 Y5 X1", loose).length, 0);
	});

	it("parameterIssues skips entries with no documented params", () => {
		const bare: CodeEntry = { code: "G4", description: "dwell", source: "general", origin: "t" };
		assert.strictEqual(parameterIssues("G4 P0.5 S2", bare).length, 0);
	});

	it("parameterIssues flags missing required parameters", () => {
		const req: CodeEntry = {
			code: "G1",
			description: "test",
			source: "general",
			origin: "test",
			parameters: {
				F: { description: "Feed", required: true },
				X: { description: "X pos" },
			},
		};
		assert.strictEqual(parameterIssues("G1 X5", req).length, 1); // F missing
		assert.strictEqual(parameterIssues("G1 X5 F100", req).length, 0);
		// required letter not documented anywhere -> no noise
		const odd: CodeEntry = {
			...req,
			parameters: { X: { description: "X", required: true } },
			variants: [{ label: "v", parameters: "X", required: ["Q"] }],
		};
		assert.strictEqual(parameterIssues("G1 X5", odd).length, 0);
	});

	it("variant required lists override entry-level flags when matched", () => {
		const v: CodeEntry = {
			code: "G7",
			description: "test",
			source: "general",
			origin: "test",
			parameters: {
				P: { description: "Mode" },
				X: { description: "X", required: true },
				Y: { description: "Y" },
			},
			variants: [
				{ label: "A", parameters: "PXY", selector: { param: "P", value: 1 }, required: ["Y"] },
			],
		};
		// P1 selects the variant: only Y required (X flag overridden)
		assert.strictEqual(parameterIssues("G7 P1", v).length, 1); // Y missing
		assert.strictEqual(parameterIssues("G7 P1 Y2", v).length, 0);
		// no selector match -> entry-level flags apply (X required)
		assert.strictEqual(parameterIssues("G7 X1", v).length, 0);
		assert.strictEqual(parameterIssues("G7", v).length, 1); // X missing
	});
});

describe("compareCodes", () => {
	it("sorts numerically within a letter, decimals after the base code", () => {
		const sorted = ["G70", "G69.2", "G69", "G69.1", "G68", "M2", "G9"].sort(compareCodes);
		assert.deepStrictEqual(sorted, ["G9", "G68", "G69", "G69.1", "G69.2", "G70", "M2"]);
	});

	it("orders G-codes before M-codes before T-codes", () => {
		assert.ok(compareCodes("T1", "M2") > 0);
		assert.ok(compareCodes("G1", "M1") < 0);
	});
});
