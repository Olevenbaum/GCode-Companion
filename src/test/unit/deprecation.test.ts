import * as assert from "assert";
import { legacyFileStage } from "../../dictionary/deprecation";

describe("legacyFileStage", () => {
	it("stage 1 for 1.7.x", () => {
		assert.strictEqual(legacyFileStage("1.7.0"), 1);
		assert.strictEqual(legacyFileStage("1.7.12"), 1);
	});
	it("stage 2 for 1.8.x", () => {
		assert.strictEqual(legacyFileStage("1.8.0"), 2);
		assert.strictEqual(legacyFileStage("1.8.3"), 2);
	});
	it("stage 3 for 1.9.x and later", () => {
		assert.strictEqual(legacyFileStage("1.9.0"), 3);
		assert.strictEqual(legacyFileStage("2.0.0"), 3);
	});
	it("defaults to stage 1 for unknown versions", () => {
		assert.strictEqual(legacyFileStage("0.0.0"), 1);
		assert.strictEqual(legacyFileStage("garbage"), 1);
	});
});
