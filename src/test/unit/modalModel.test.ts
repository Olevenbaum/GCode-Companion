import * as assert from "assert";
import { ModalTracker, trackDocument } from "../../semantic/modalModel";
import { maskCommentsAndStrings } from "../../diagnostics/gcodeDiagnostics";

function track(lines: string[]): ModalTracker {
	const t = new ModalTracker();
	for (const l of lines) {
		t.processLine(l);
	}
	return t;
}

describe("ModalTracker", () => {
	it("tracks units, distance mode, plane and WCS", () => {
		const t = track(["G21 G90 G17 G54", "G1 X100 Y50 F500"]);
		const s = t.stateAtLine(1);
		assert.strictEqual(s.units, "mm");
		assert.strictEqual(s.distanceMode, "absolute");
		assert.strictEqual(s.plane, "XY");
		assert.strictEqual(s.wcs, "G54");
		assert.strictEqual(s.motion, "G1");
		assert.strictEqual(s.feedRate, 500);
	});

	it("later codes override earlier modal state", () => {
		const t = track(["G21", "G90", "G91", "G20", "G59.3"]);
		const s = t.stateAtLine(4);
		assert.strictEqual(s.units, "inch");
		assert.strictEqual(s.distanceMode, "incremental");
		assert.strictEqual(s.wcs, "G59.3");
	});

	it("applies multiple codes on one line left to right", () => {
		const t = track(["G90 G0 X0", "G91 G1 X5"]);
		assert.strictEqual(t.stateAtLine(0).distanceMode, "absolute");
		assert.strictEqual(t.stateAtLine(0).motion, "G0");
		assert.strictEqual(t.stateAtLine(1).distanceMode, "incremental");
		assert.strictEqual(t.stateAtLine(1).motion, "G1");
	});

	it("tracks spindle, feed mode and cutter compensation", () => {
		const t = track(["M3 S2500", "G94 G41 D1", "M5"]);
		const mid = t.stateAtLine(1);
		assert.strictEqual(mid.spindle, "CW");
		assert.strictEqual(mid.spindleSpeed, 2500);
		assert.strictEqual(mid.feedMode, "G94");
		assert.strictEqual(mid.cutterComp, "G41");
		assert.strictEqual(t.stateAtLine(2).spindle, "off");
	});

	it("tracks canned cycles and G80 cancel", () => {
		const t = track(["G81 Z-5 R1 F100", "G98", "G80"]);
		assert.strictEqual(t.stateAtLine(0).cannedCycle, "G81");
		assert.strictEqual(t.stateAtLine(1).cannedReturn, "G98");
		const after = t.stateAtLine(2);
		assert.strictEqual(after.cannedCycle, undefined);
		assert.strictEqual(after.cannedReturn, undefined);
	});

	it("tracks tool number from T parameter", () => {
		const t = track(["T3 M6", "G43 H3 Z10"]);
		assert.strictEqual(t.stateAtLine(0).tool, 3);
		assert.strictEqual(t.stateAtLine(1).tool, 3);
	});

	it("ignores tokens inside comments", () => {
		const t = trackDocument("G21 ; G91 comment\n(G90) G1 X1", maskCommentsAndStrings);
		const s = t.stateAtLine(1);
		assert.strictEqual(s.units, "mm");
		assert.strictEqual(s.distanceMode, undefined);
	});

	it("ignores N/O line numbers and GOTO targets", () => {
		const t = track(["O1000", "N10 GOTO N50", "N50 G1 X0"]);
		const s = t.stateAtLine(2);
		assert.strictEqual(s.motion, "G1");
		assert.strictEqual(s.wcs, undefined);
	});

	it("stateBeforeLine returns the inherited state", () => {
		const t = track(["G21 G90", "G91"]);
		assert.strictEqual(t.stateBeforeLine(1).distanceMode, "absolute");
		assert.strictEqual(t.stateBeforeLine(1).units, "mm");
		assert.strictEqual(t.stateAtLine(1).distanceMode, "incremental");
	});

	it("handles fused codes like N10G1 and M30T2", () => {
		const t = track(["N10G21", "M30T2"]);
		assert.strictEqual(t.stateAtLine(0).units, "mm");
		assert.strictEqual(t.stateAtLine(1).tool, 2);
	});
});
