import * as assert from "assert";
import { collectSequenceNumbers, nextSequenceNumber } from "../../language/sequenceNumbers";

describe("nextSequenceNumber", () => {
	it("suggests 1 for an empty file", () => {
		assert.deepStrictEqual(nextSequenceNumber([]), { value: 1, step: 1 });
	});

	it("suggests max+1 when only one distinct number exists", () => {
		assert.deepStrictEqual(nextSequenceNumber([10]), { value: 11, step: 1 });
	});

	it("continues a constant step series", () => {
		assert.deepStrictEqual(nextSequenceNumber([10, 20, 30]), { value: 40, step: 10 });
	});

	it("uses the gcd of gaps for irregular series", () => {
		assert.deepStrictEqual(nextSequenceNumber([5, 10, 20, 40]), { value: 45, step: 5 });
		assert.deepStrictEqual(nextSequenceNumber([1, 2, 3, 100]), { value: 101, step: 1 });
	});

	it("handles unsorted input with duplicates", () => {
		assert.deepStrictEqual(nextSequenceNumber([30, 10, 20, 20]), { value: 40, step: 10 });
	});

	it("steps by 1 when all numbers are identical", () => {
		assert.deepStrictEqual(nextSequenceNumber([7, 7, 7]), { value: 8, step: 1 });
	});
});

describe("collectSequenceNumbers", () => {
	it("collects line-leading tokens per letter only", () => {
		const text = ["N10 G1 X1", "  n20 G1 X2", "G1 N99 X3", "O0001", "M30"].join("\n");
		const n = collectSequenceNumbers(text, "N");
		assert.deepStrictEqual(n.values, [10, 20]);
		assert.strictEqual(n.width, 2);
		const o = collectSequenceNumbers(text, "O");
		assert.deepStrictEqual(o.values, [1]);
		assert.strictEqual(o.width, 4);
	});

	it("ignores numbers that are not at line start", () => {
		const text = ["G1 X1 N50", "; N60", "(N70)", "  N80 G1"].join("\n");
		const n = collectSequenceNumbers(text, "N");
		assert.deepStrictEqual(n.values, [80]);
	});
});
