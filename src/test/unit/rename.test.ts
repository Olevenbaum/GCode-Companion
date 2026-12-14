import * as assert from "assert";
import { GcodeRenameProvider } from "../../language/gcodeRenameProvider";

/** Minimal TextDocument stub: only what the rename provider uses. */
function fakeDoc(text: string): any {
	const lineStarts: number[] = [];
	let off = 0;
	for (const l of text.split("\n")) {
		lineStarts.push(off);
		off += l.length + 1;
	}
	return {
		uri: "file:///test.gcode",
		getText: () => text,
		offsetAt: (p: { line: number; character: number }) => lineStarts[p.line] + p.character,
		positionAt: (o: number) => {
			let line = 0;
			while (line + 1 < lineStarts.length && lineStarts[line + 1] <= o) {
				line++;
			}
			return { line, character: o - lineStarts[line] };
		},
	};
}

function renameAt(text: string, needle: string, newName: string): { range: string; text: string }[] {
	const doc = fakeDoc(text);
	const provider = new GcodeRenameProvider();
	const idx = text.indexOf(needle);
	assert.ok(idx >= 0, `needle ${needle} not found`);
	const pos = doc.positionAt(idx);
	const edit: any = provider.provideRenameEdits(doc, pos as any, newName);
	assert.ok(edit, "no edit returned");
	return edit.replaces.map((r: any) => ({
		range: `${r.range.start.line}:${r.range.start.character}-${r.range.end.line}:${r.range.end.character}`,
		text: r.text,
	}));
}

describe("GcodeRenameProvider", () => {
	it("renames a variable everywhere", () => {
		const text = "#500 = 100\nG1 X#500 Y#501\n#500 = #500 + 1";
		const edits = renameAt(text, "#500", "#600");
		assert.strictEqual(edits.length, 4); // decl, use, decl2, use-in-expr
		assert.ok(edits.every((e) => e.text === "#600"));
	});

	it("does not touch similarly-prefixed variables", () => {
		const text = "#50 = 1\n#500 = 2\nG1 X#500";
		const edits = renameAt(text, "#500", "#600");
		assert.strictEqual(edits.length, 2);
	});

	it("renames a sequence number label and all GOTO forms", () => {
		const text = "N100 G1 X0\nGOTO N100\nGOTO 100\nGOTO100\nN200 G0";
		const edits = renameAt(text, "N100", "N300");
		const texts = edits.map((e) => e.text);
		// N100 label -> N300; GOTO N100 -> N300 inside; bare/fused -> digits only
		assert.ok(texts.filter((t) => t === "N300").length === 2);
		assert.ok(texts.filter((t) => t === "300").length === 2);
	});

	it("accepts a bare number as the new sequence name", () => {
		const edits = renameAt("N10 G1\nGOTO N10", "N10", "50");
		assert.ok(edits.every((e) => e.text === "N50" || e.text === "50"));
	});

	it("prepareRename returns a range and placeholder", () => {
		const doc = fakeDoc("#500 = 1\nG1 X#500");
		const provider = new GcodeRenameProvider();
		const prep: any = provider.prepareRename(doc, { line: 1, character: 8 } as any);
		assert.strictEqual(prep.placeholder, "#500");
	});
});
