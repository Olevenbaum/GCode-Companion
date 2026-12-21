import * as assert from "assert";
import {
	findVariableDeclarations,
	findVariableInit,
	variableAt,
} from "../../language/gcodeVariableActions";
import { escapeMarkdown } from "../../markdown";

/** Minimal TextDocument stand-in: lines, offset<->position, word ranges. */
class FakeDocument {
	readonly languageId = "gcode";
	readonly uri = { fsPath: "test.nc", scheme: "file" };
	private readonly lines: string[];
	constructor(text: string) {
		this.lines = text.split("\n");
	}
	get lineCount(): number {
		return this.lines.length;
	}
	lineAt(i: number): { text: string } {
		return { text: this.lines[i] };
	}
	getText(range?: { start: { line: number; character: number }; end: { line: number; character: number } }): string {
		if (!range) {
			return this.lines.join("\n");
		}
		if (range.start.line === range.end.line) {
			return this.lines[range.start.line].slice(range.start.character, range.end.character);
		}
		const parts = [this.lines[range.start.line].slice(range.start.character)];
		for (let i = range.start.line + 1; i < range.end.line; i++) {
			parts.push(this.lines[i]);
		}
		parts.push(this.lines[range.end.line].slice(0, range.end.character));
		return parts.join("\n");
	}
	offsetAt(pos: { line: number; character: number }): number {
		let off = 0;
		for (let i = 0; i < pos.line; i++) {
			off += this.lines[i].length + 1;
		}
		return off + pos.character;
	}
	positionAt(offset: number): { line: number; character: number } {
		let rest = offset;
		for (let i = 0; i < this.lines.length; i++) {
			if (rest <= this.lines[i].length) {
				return { line: i, character: rest };
			}
			rest -= this.lines[i].length + 1;
		}
		return { line: this.lines.length - 1, character: this.lines[this.lines.length - 1].length };
	}
	getWordRangeAtPosition(
		pos: { line: number; character: number },
		re: RegExp,
	): { start: unknown; end: unknown } | undefined {
		const text = this.lines[pos.line];
		re.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = re.exec(text)) !== null) {
			const start = m.index;
			const end = start + m[0].length;
			if (pos.character >= start && pos.character <= end) {
				return {
					start: this.positionAt(this.offsetAt({ line: pos.line, character: start })),
					end: this.positionAt(this.offsetAt({ line: pos.line, character: end })),
				};
			}
			if (m[0].length === 0) {
				re.lastIndex++;
			}
		}
		return undefined;
	}
}

describe("findVariableDeclarations", () => {
	it("finds assignments in document order", () => {
		const doc = new FakeDocument("#500 = 0\nG1 X#500\n#501 = #500 + 1\n");
		const decls = findVariableDeclarations(doc as never, "#500");
		assert.strictEqual(decls.length, 1);
		assert.strictEqual(decls[0].expr, "0");
		assert.strictEqual(decls[0].line, 0);
	});

	it("skips uses, comparisons and comment text", () => {
		const doc = new FakeDocument("#500 = 1\nIF [#500 = 2] GOTO N10\n; #500 = 99\n(#501 = 5)\n");
		assert.strictEqual(findVariableDeclarations(doc as never, "#500").length, 1);
		assert.strictEqual(findVariableDeclarations(doc as never, "#501").length, 0);
	});

	it("supports decimal variable names", () => {
		const doc = new FakeDocument("#1.5 = 2.5\n");
		const decls = findVariableDeclarations(doc as never, "#1.5");
		assert.strictEqual(decls.length, 1);
		assert.strictEqual(decls[0].expr, "2.5");
	});
});

describe("findVariableInit", () => {
	it("returns the assignment nearest before the use", () => {
		const doc = new FakeDocument("#500 = 1\n#500 = 2\nG1 X#500\n");
		const useOffset = doc.offsetAt({ line: 2, character: 5 });
		const decl = findVariableInit(doc as never, "#500", useOffset);
		assert.ok(decl);
		assert.strictEqual(decl.line, 1);
		assert.strictEqual(decl.expr, "2");
	});

	it("falls back to the first assignment when use precedes all", () => {
		const doc = new FakeDocument("G1 X#500\n#500 = 7\n");
		const useOffset = doc.offsetAt({ line: 0, character: 5 });
		const decl = findVariableInit(doc as never, "#500", useOffset);
		assert.strictEqual(decl?.expr, "7");
	});

	it("returns undefined when the variable is never assigned", () => {
		const doc = new FakeDocument("G1 X#999\n");
		assert.strictEqual(findVariableInit(doc as never, "#999", 10), undefined);
	});
});

describe("variableAt", () => {
	it("finds the variable token at the cursor", () => {
		const doc = new FakeDocument("G1 X#123 F500\n");
		const hit = variableAt(doc as never, { line: 0, character: 6 } as never);
		assert.strictEqual(hit?.name, "#123");
	});

	it("returns undefined on non-variable text", () => {
		const doc = new FakeDocument("G1 X10 F500\n");
		assert.strictEqual(variableAt(doc as never, { line: 0, character: 4 } as never), undefined);
	});
});

describe("escapeMarkdown", () => {
	it("escapes markdown metacharacters", () => {
		assert.strictEqual(escapeMarkdown("a_b*c[d]#x"), "a\\_b\\*c\\[d\\]\\#x");
		assert.strictEqual(escapeMarkdown("x (y) - z"), "x \\(y\\) \\- z");
	});

	it("escapes hyphens and other punctuation", () => {
		assert.strictEqual(escapeMarkdown("Fanuc 0i-MF"), "Fanuc 0i\\-MF");
	});
});
