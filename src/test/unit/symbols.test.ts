import * as assert from "assert";
import { collectGcodeSymbols } from "../../language/gcodeDocumentSymbolProvider";

function names(text: string): string[] {
	return collectGcodeSymbols(text).map((s) => s.name);
}

describe("collectGcodeSymbols", () => {
	it("finds the program number, variables and program end", () => {
		const syms = collectGcodeSymbols("O1001\n#500 = 0\n#501 = #500 + 1\nM30\n");
		assert.deepStrictEqual(
			syms.map((s) => [s.name, s.kind, s.line]),
			[
				["Program O1001", "module", 0],
				["#500", "variable", 1],
				["#501", "variable", 2],
				["Program end", "event", 3],
			],
		);
	});

	it("includes variable assignment details", () => {
		const syms = collectGcodeSymbols("#503 = 100\n");
		assert.strictEqual(syms[0].detail, "= 100");
	});

	it("only lists N labels that are GOTO targets", () => {
		const syms = collectGcodeSymbols("N10 G1 X0\nN20 GOTO N10\nGOTO 20\nN30 G1 X5\n");
		const nSyms = syms.filter((s) => s.kind === "number");
		assert.deepStrictEqual(
			nSyms.map((s) => s.name),
			["N10", "N20"],
		);
	});

	it("does not treat a GOTO target as a definition", () => {
		const syms = collectGcodeSymbols("N10 GOTO N20\n");
		assert.strictEqual(syms.filter((s) => s.name === "N20").length, 0);
	});

	it("finds tool changes, subprogram calls and macro calls", () => {
		const syms = collectGcodeSymbols("T3 M06\nM98 P2000\nG65 P100 A1\nM30\n");
		assert.deepStrictEqual(
			syms.map((s) => [s.name, s.detail]),
			[
				["Tool change", "T3"],
				["Subprogram call", "P2000"],
				["Macro call", undefined],
				["Program end", undefined],
			],
		);
	});

	it("ignores everything inside comments", () => {
		const syms = collectGcodeSymbols("(O999 #1 = 2 M06 M98 P1)\n; G65 P1\nG1 X1\n");
		assert.strictEqual(syms.length, 0);
	});
});
