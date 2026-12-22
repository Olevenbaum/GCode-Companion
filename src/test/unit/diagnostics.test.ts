import * as assert from "assert";
import { GcodeDiagnostics, maskCommentsAndStrings } from "../../diagnostics/gcodeDiagnostics";
import { checkModalState } from "../../diagnostics/modalChecks";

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

	it("warns on duplicate sequence numbers", () => {
		const msgs = collect("N10 G1 X0\nN20 G1 X5\nN10 G1 X10\nN10 G1 X15");
		assert.strictEqual(msgs.filter((m) => m.includes("defined more than once")).length, 2);
	});

	it("does not warn on unique sequence numbers", () => {
		const msgs = collect("N10 G1 X0\nN20 G1 X5\nN30 G1 X10");
		assert.strictEqual(msgs.filter((m) => m.includes("defined more than once")).length, 0);
	});
});

describe("checkLineStructure", () => {
	const entries: Record<string, { code: string; group?: number }> = {
		G0: { code: "G0", group: 1 },
		G1: { code: "G1", group: 1 },
		G90: { code: "G90", group: 3 },
		G91: { code: "G91", group: 3 },
		G20: { code: "G20", group: 6 },
		G21: { code: "G21", group: 6 },
		G4: { code: "G4", group: 0 },
		G28: { code: "G28" }, // no group -> never conflicts
	};
	const dict = { lookup: (c: string) => entries[c] };

	function collect2(text: string, allowMultipleMCodes = false): string[] {
		const diag = new GcodeDiagnostics({ lookup: () => undefined, onDidChange: () => ({ dispose() {} }) } as any);
		(diag as any).dictionary = dict;
		const messages: string[] = [];
		(diag as any).checkLineStructure(
			maskCommentsAndStrings(text),
			(_s: number, _e: number, m: string) => messages.push(m),
			allowMultipleMCodes,
		);
		return messages;
	}

	it("warns on multiple M codes per line by default", () => {
		const msgs = collect2("M104 S200 M109 S200");
		assert.strictEqual(msgs.filter((m) => m.includes("Multiple M codes")).length, 1);
	});

	it("allows multiple M codes when the profile opts in", () => {
		const msgs = collect2("M104 S200 M109 S200", true);
		assert.strictEqual(msgs.filter((m) => m.includes("Multiple M codes")).length, 0);
	});

	it("warns on G codes sharing a modal group", () => {
		const msgs = collect2("G90 G91 G0 X10");
		assert.strictEqual(msgs.filter((m) => m.includes("modal group")).length, 1);
		assert.ok(msgs[0].includes("G91") && msgs[0].includes("G90"), msgs[0]);
	});

	it("accepts G codes from different modal groups", () => {
		const msgs = collect2("G90 G21 G1 X10 F500");
		assert.strictEqual(msgs.filter((m) => m.includes("modal group")).length, 0);
	});

	it("skips codes without a documented group and ignores comments", () => {
		const msgs = collect2("G28 G28 G0 ; G90 G91\n(G20 G21) G1 X1");
		assert.strictEqual(msgs.filter((m) => m.includes("modal group")).length, 0);
	});

	it("handles fused compact forms", () => {
		const msgs = collect2("N10G90G91X5");
		assert.strictEqual(msgs.filter((m) => m.includes("modal group")).length, 1);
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

describe("checkModalState", () => {
	function collectModal(text: string): string[] {
		const messages: string[] = [];
		checkModalState(maskCommentsAndStrings(text), (_s, _e, m) => messages.push(m));
		return messages;
	}

	it("warns on a canned cycle still active at program end", () => {
		const msgs = collectModal("G90 G21 M3 S1000\nG81 X10 Z-5 R1 F50\nG1 X20\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("Canned cycle G81")).length, 1);
		assert.ok(msgs[0].includes("G80"), msgs[0]);
	});

	it("does not warn when the cycle is cancelled with G80", () => {
		const msgs = collectModal("G81 X10 Z-5 R1 F50\nG80\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("Canned cycle")).length, 0);
	});

	it("warns at EOF when there is no program end", () => {
		const msgs = collectModal("G81 X10 Z-5 R1 F50\nG1 X20");
		assert.strictEqual(msgs.filter((m) => m.includes("Canned cycle G81")).length, 1);
	});

	it("warns per uncancelled cycle code across program ends", () => {
		const msgs = collectModal("G81 X1 Z-1 R1 F50\nM30\nG82 X2 Z-2 R1 F50\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("Canned cycle")).length, 2);
		// Re-asserting the same still-active code does not warn twice
		const again = collectModal("G81 X1 Z-1 R1 F50\nM30\nG81 X2 Z-2 R1 F50\nM30");
		assert.strictEqual(again.filter((m) => m.includes("Canned cycle")).length, 1);
	});

	it("warns on cutter compensation without G40", () => {
		const msgs = collectModal("G41 D5\nG1 X10 F100\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("Cutter compensation G41")).length, 1);
	});

	it("does not warn on comp cancelled by G40 or same-group G42", () => {
		assert.strictEqual(collectModal("G41 D5\nG40\nM30").length, 0);
		assert.strictEqual(collectModal("G41 D5\nG42 D5\nG40\nM30").length, 0);
	});

	it("warns on coordinate rotation without G69", () => {
		const msgs = collectModal("G68.2 P1 I0 J90 K0\nG1 X10 F100\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("Coordinate rotation G68.2")).length, 1);
		assert.strictEqual(collectModal("G68.2 P1 I0 J90 K0\nG69\nM30").length, 0);
		// Control-specific cancel variants (e.g. Mitsubishi G69.1) count too
		assert.strictEqual(collectModal("G68.2 P1 I0 J90 K0\nG69.1\nM30").length, 0);
	});

	it("warns once on motion without any feed rate", () => {
		const msgs = collectModal("G1 X10\nG1 X20\nG1 X30");
		assert.strictEqual(msgs.filter((m) => m.includes("feed rate")).length, 1);
	});

	it("does not warn on motion once F is set, or on the F line itself", () => {
		assert.strictEqual(collectModal("G1 X10 F100\nG1 X20").filter((m) => m.includes("feed rate")).length, 0);
		assert.strictEqual(collectModal("G1 X10\nF100\nG1 X20").filter((m) => m.includes("feed rate")).length, 1);
	});

	it("does not warn on rapid moves or inherited G0", () => {
		const msgs = collectModal("G0 X10\nG0 Y10\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("feed rate")).length, 0);
	});

	it("warns on cutting moves while the spindle is off", () => {
		const msgs = collectModal("G1 X10 F100\nG1 Y20");
		assert.strictEqual(msgs.filter((m) => m.includes("spindle is off")).length, 1);
	});

	it("does not warn when M3/M4 ran earlier or on the same line", () => {
		assert.strictEqual(collectModal("M3 S1000\nG1 X10 F100").filter((m) => m.includes("spindle")).length, 0);
		assert.strictEqual(collectModal("G1 X10 F100 M3 S1000").filter((m) => m.includes("spindle")).length, 0);
	});

	it("warns again after the spindle is stopped and cutting resumes", () => {
		const msgs = collectModal("M3 S1000\nG1 X10 F100\nM5\nG1 X20");
		assert.strictEqual(msgs.filter((m) => m.includes("spindle is off")).length, 1);
	});

	it("exempts non-modal positioning and probing moves", () => {
		const msgs = collectModal("M3 S1000\nG1 X0 F100\nG28 X10 Y10\nG53 G0 X5\nM30");
		assert.strictEqual(msgs.filter((m) => m.includes("spindle is off")).length, 0);
	});

	it("ignores modal codes inside comments", () => {
		const msgs = collectModal("(G81 X1 Z-1 R1 F50)\n; G41 D5\nM30");
		assert.strictEqual(msgs.length, 0);
	});
});
