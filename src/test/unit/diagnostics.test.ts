import * as assert from "assert";
import { GcodeDiagnostics, maskCommentsAndStrings } from "../../diagnostics/gcodeDiagnostics";

function collect(text: string): string[] {
	const stubDictionary = {
		lookup: () => undefined,
		onDidChange: () => ({ dispose() {} }),
	};
	const diag = new GcodeDiagnostics(stubDictionary as any);
	const masked = maskCommentsAndStrings(text);
	const messages: string[] = [];
	const warn = (_s: number, _e: number, message: string) => messages.push(message);
	(diag as any).checkSyntax(masked, warn);
	(diag as any).checkChecksums({ getText: () => text } as any, masked, warn);
	(diag as any).checkVariables(masked, warn);
	return messages;
}

describe("maskCommentsAndStrings", () => {
	it("blanks ; comments but keeps newlines", () => {
		const out = maskCommentsAndStrings("G1 X10 ; #500 = 1\nG0");
		assert.ok(!out.includes("#500"));
		assert.strictEqual(out.split("\n").length, 2);
	});

	it("blanks (...) comments across lines", () => {
		const out = maskCommentsAndStrings("(start #1 = 2\nmiddle\nend) G1");
		assert.ok(!out.includes("#1"));
		assert.ok(out.includes("G1"));
	});
});

describe("checkSyntax", () => {
	it("warns on non-integer / non-positive N numbers", () => {
		const msgs = collect("N-5 G0\nN10.5 G1\nN0 G1\nN G1");
		assert.strictEqual(msgs.filter((m) => m.includes("Sequence number")).length, 4);
	});

	it("accepts valid N numbers", () => {
		const msgs = collect("N10 G1 X10\nN20.5 is weird but N30 fine");
		// N20.5 warns (decimal), N30 does not
		assert.strictEqual(msgs.filter((m) => m.includes("Sequence number")).length, 1);
	});

	it("warns on G/M/T codes missing their number", () => {
		const msgs = collect("G X5\nM S100\nT");
		assert.strictEqual(msgs.filter((m) => m.includes("missing its number")).length, 3);
	});

	it("does not warn on words starting with G/M/T", () => {
		const msgs = collect("TOOL5 GOTO 10\nMOD(#1) TAN(0.5)\nG1 X10 M30 T3");
		assert.strictEqual(msgs.filter((m) => m.includes("missing its number")).length, 0);
	});

	it("warns on '#' without digits but not on variables", () => {
		const msgs = collect("#500 = 1\nG1 X#\n#bad");
		assert.strictEqual(msgs.filter((m) => m.includes("'#'")).length, 2);
	});

	it("ignores syntax inside comments", () => {
		const msgs = collect("; N-5 G X5 #bad\n(N99 bad) G1 X10");
		assert.strictEqual(msgs.length, 0);
	});

	it("warns when GOTO is not followed by a sequence number", () => {
		const msgs = collect("N10 G1 X0\nGOTO\nGOTO X5");
		assert.strictEqual(msgs.filter((m) => m.includes("GOTO must be followed")).length, 2);
	});

	it("warns when the GOTO target is not defined", () => {
		const msgs = collect("N10 G1 X0\nGOTO N20\nGOTO 30");
		assert.strictEqual(msgs.filter((m) => m.includes("not defined")).length, 2);
	});

	it("accepts GOTO to a defined N number", () => {
		const msgs = collect("N10 G1 X0\nGOTO N10\nN20 GOTO 10");
		assert.strictEqual(msgs.filter((m) => m.includes("GOTO")).length, 0);
	});

	it("does not count a GOTO target as a definition", () => {
		const msgs = collect("GOTO N10\nGOTO N10");
		assert.strictEqual(msgs.filter((m) => m.includes("not defined")).length, 2);
	});
});

describe("checkChecksums", () => {
	it("accepts a correct per-line XOR checksum", () => {
		// XOR of "G1 X5 " is 27 -> *27 is correct
		const msgs = collect("G1 X5 *27");
		assert.strictEqual(msgs.filter((m) => m.includes("Checksum")).length, 0);
	});

	it("warns on a wrong checksum", () => {
		const msgs = collect("G1 X5 *33");
		assert.strictEqual(msgs.filter((m) => m.includes("Checksum")).length, 1);
	});

	it("ignores '*' inside comments", () => {
		const msgs = collect("G1 X5 ; note *33\n(comment *1) G0");
		assert.strictEqual(msgs.filter((m) => m.includes("Checksum")).length, 0);
	});
});

describe("checkVariables", () => {
	it("warns on use before assignment", () => {
		const msgs = collect("G1 X#500\n#500 = 100");
		assert.strictEqual(msgs.filter((m) => m.includes("used before")).length, 1);
	});

	it("accepts declare-then-use", () => {
		const msgs = collect("#500 = 100\nG1 X#500");
		assert.strictEqual(msgs.filter((m) => m.includes("used before")).length, 0);
	});
});
