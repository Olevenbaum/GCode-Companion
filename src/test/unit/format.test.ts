import * as assert from "assert";
import { formatGcode, FormatOptions } from "../../format/gcodeFormatter";

const base: FormatOptions = {
	parameterSpacing: "spaced",
	spaceAfterCode: true,
	uppercase: true,
	alignComments: false,
	commentColumn: 0,
	trimTrailingWhitespace: true,
};
const compact: FormatOptions = { ...base, parameterSpacing: "compact" };
const noCodeSpace: FormatOptions = { ...base, spaceAfterCode: false };

describe("formatGcode", () => {
	it("spaces already-spaced parameters", () => {
		assert.strictEqual(formatGcode("g1   x10   y 20.5   f500", base).trim(), "G1 X10 Y20.5 F500");
	});

	it("compacts spaced parameters", () => {
		assert.strictEqual(formatGcode("G1 X10 Y20.5 F500", compact).trim(), "G1 X10Y20.5F500");
	});

	it("splits fused parameters in spaced mode", () => {
		assert.strictEqual(formatGcode("G1 X10Y20F500", base).trim(), "G1 X10 Y20 F500");
	});

	it("handles fully fused code+parameters", () => {
		assert.strictEqual(formatGcode("G1X10Y20F500", base).trim(), "G1 X10 Y20 F500");
		assert.strictEqual(formatGcode("G1X10Y20F500", compact).trim(), "G1 X10Y20F500");
		assert.strictEqual(
			formatGcode("G1X10Y20F500", { ...compact, spaceAfterCode: false }).trim(),
			"G1X10Y20F500",
		);
	});

	it("keeps N line numbers and code words separated", () => {
		assert.strictEqual(formatGcode("N10 G1 X10 Y20", compact).trim(), "N10 G1 X10Y20");
		assert.strictEqual(formatGcode("G90 G0 X0 Y0", compact).trim(), "G90 G0X0Y0");
	});

	it("respects spaceAfterCode", () => {
		assert.strictEqual(formatGcode("G1 X10 Y20", noCodeSpace).trim(), "G1X10 Y20");
	});

	it("hugs ; comments to the last parameter", () => {
		assert.strictEqual(formatGcode("G1 X10 Y20 ; move", base).trim(), "G1 X10 Y20; move");
		assert.strictEqual(formatGcode("G1 X10 Y20;move", base).trim(), "G1 X10 Y20;move");
	});

	it("always spaces variable assignments", () => {
		assert.strictEqual(formatGcode("#500=1", compact).trim(), "#500=1");
		assert.strictEqual(formatGcode("#500=1", base).trim(), "#500 = 1");
		assert.strictEqual(formatGcode("#500=#1+#2", base).trim(), "#500 = #1 + #2");
		assert.strictEqual(formatGcode("#500=#1+#2", compact).trim(), "#500=#1+#2");
		assert.strictEqual(formatGcode("#1 = #2 * -3", base).trim(), "#1 = #2 * -3");
		assert.strictEqual(formatGcode("#1=#2/-#3", base).trim(), "#1 = #2 / -#3");
		assert.strictEqual(formatGcode("#1 = #2 = 3", compact).trim(), "#1=#2=3");
	});

	it("does not space non-variable '=' in compact mode", () => {
		assert.strictEqual(formatGcode("X10 = 5", compact).trim(), "X10=5");
	});

	it("keeps [...] expressions fused as parameter values", () => {
		assert.strictEqual(formatGcode("G1 X[#1+2*3] Y[10/2]", compact).trim(), "G1 X[#1+2*3]Y[10/2]");
		assert.strictEqual(formatGcode("g1   x [ #500 - 1 ]   f500", base).trim(), "G1 X[ #500 - 1 ] F500");
	});

	it("never separates adjacent brackets in spaced mode", () => {
		assert.strictEqual(formatGcode("G1 X[#1][#2] Y[#3]", base).trim(), "G1 X[#1][#2] Y[#3]");
		assert.strictEqual(formatGcode("#500=[#1][#2]", base).trim(), "#500 = [#1][#2]");
		assert.strictEqual(formatGcode("#500=[[#1]+[#2]]", base).trim(), "#500 = [[#1] + [#2]]");
	});

	it("keeps a space before checksums in compact mode", () => {
		assert.strictEqual(formatGcode("G1 X#500 F#100 *33", compact).trim(), "G1 X#500F#100 *33");
	});

	it("handles #variables as parameter values", () => {
		assert.strictEqual(formatGcode("G1 X#500", compact).trim(), "G1 X#500");
	});

	it("preserves (...) comment tails verbatim", () => {
		assert.strictEqual(formatGcode("G0 X5 (rapid move) ; both", base).trim(), "G0 X5 (rapid move); both");
	});

	it("hugs ';' and aligns comment text into a column per block", () => {
		const out = formatGcode("G1 X10 ; a\nG1 X100 Y20 ; b", { ...base, alignComments: true });
		const lines = out.trim().split("\n");
		// ';' hugs the code on both lines
		assert.ok(lines[0].includes(";"), out);
		assert.strictEqual(lines[0].indexOf(";"), "G1 X10".length, out);
		assert.strictEqual(lines[1].indexOf(";"), "G1 X100 Y20".length, out);
		// comment text starts at the same column
		const textPos = (l: string) => {
			const i = l.indexOf(";");
			return i + 1 + l.slice(i + 1).search(/\S/);
		};
		assert.strictEqual(textPos(lines[0]), textPos(lines[1]), out);
	});

	it("aligns comments with tabs while keeping the visual column", () => {
		const tabs = { ...base, alignComments: true, commentPadding: "tabs" as const, tabSize: 4 };
		const out = formatGcode("G1 X10 ; a\nG1 X100 Y20 ; b\nG0 ; c", tabs);
		const lines = out.trim().split("\n");
		// visual column: expand tabs to tab stops
		const visual = (l: string) => {
			const semi = l.indexOf(";");
			let col = 0;
			for (const ch of l.slice(0, semi + 1)) {
				col = ch === "\t" ? (Math.floor(col / 4) + 1) * 4 : col + 1;
			}
			// comment text column: continue through padding after ';'
			const rest = l.slice(semi + 1);
			const firstNonWs = rest.search(/\S/);
			const padPart = rest.slice(0, firstNonWs);
			for (const ch of padPart) {
				col = ch === "\t" ? (Math.floor(col / 4) + 1) * 4 : col + 1;
			}
			return col;
		};
		assert.strictEqual(visual(lines[0]), visual(lines[1]), out);
		assert.strictEqual(visual(lines[0]), visual(lines[2]), out);
		assert.ok(lines.some((l) => l.includes("\t")), "expected tab padding");
	});

	it("does not touch lines inside block comments", () => {
		const input = "(comment\ng1   x10\n)\nG1 X10";
		const out = formatGcode(input, base);
		assert.ok(out.includes("g1   x10"), "block comment content was modified");
	});

	it("trims trailing whitespace", () => {
		assert.strictEqual(formatGcode("G1 X10   \nG0 X0", base), "G1 X10\nG0 X0\n");
	});

	describe("lineTerminator", () => {
		const semi = { ...base, lineTerminator: ";" };

		it("appends the terminator to code lines", () => {
			assert.strictEqual(formatGcode("G1 X10\nG0 X0", semi).trim(), "G1 X10;\nG0 X0;");
		});

		it("does not duplicate an existing terminator", () => {
			assert.strictEqual(formatGcode("G1 X10;", semi).trim(), "G1 X10;");
		});

		it("leaves % program markers alone", () => {
			assert.strictEqual(formatGcode("%\nG1 X10\n%", semi).trim(), "%\nG1 X10;\n%");
		});

		it("applies the terminator to comment-only lines via the string default", () => {
			assert.strictEqual(formatGcode("(note)\nG1 X10", semi).trim(), "(note);\nG1 X10;");
		});

		it("object form overrides per line kind", () => {
			const opts = {
				...base,
				lineTerminator: { code: ";", comment: "", mixed: { char: ";", placement: "endOfLine" as const } },
			};
			const out = formatGcode("(note)\nG1 X10 (move)\nG0 X0", opts);
			assert.strictEqual(out.trim(), "(note)\nG1 X10 (move);\nG0 X0;");
		});

		it("mixed beforeComment inserts between code and paren comment", () => {
			const opts = { ...base, lineTerminator: { code: ";", mixed: ";" } };
			assert.strictEqual(formatGcode("G1 X10 (move)", opts).trim(), "G1 X10; (move)");
		});

		it("mixed beforeComment does not double a ';' comment marker", () => {
			const opts = { ...base, alignComments: false, lineTerminator: ";" };
			assert.strictEqual(formatGcode("G1 X10 ; note", opts).trim(), "G1 X10; note");
		});

		it("skips lines inside block comments", () => {
			const opts = { ...base, lineTerminator: ";" };
			const out = formatGcode("(start\ninner line\n)\nG1 X10", opts);
			assert.ok(out.includes("inner line\n"), out);
			assert.ok(out.trimEnd().endsWith("G1 X10;"), out);
		});

		it("handles CRLF input without leaving \\r before the terminator", () => {
			const opts = { ...base, lineTerminator: ";" };
			const out = formatGcode("(note);\r\nG1 X10\r\n", opts);
			assert.strictEqual(out, "(note);\r\nG1 X10;\r\n");
			// idempotent: a second pass must not grow or corrupt further
			assert.strictEqual(formatGcode(out, opts), out);
		});
	});
});
