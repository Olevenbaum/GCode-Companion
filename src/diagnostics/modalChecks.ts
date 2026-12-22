/**
 * Semantic modal-state checks run by {@linkcode GcodeDiagnostics}: missing
 * feed rates, cutting with the spindle off, and modal settings left
 * active at program end. See {@linkcode checkModalState} for details.
 */
import { ModalCodeInfo, ModalState, ModalTracker } from "../semantic/modalModel";
import { normalizeCode } from "../dictionary/dictionaryService";

/** Matches G/M/T code words outside words. */
const CODE_WORD = /(?<![A-Za-z])[GMT]\d+(?:\.\d+)?/g;
/** Parameter letter followed (after optional spaces) by a value-ish char. */
const PARAM_LETTER = /(?<![A-Za-z])([A-Za-z])\s*(?=[#\[\d+\-.])/g;
/** Motion codes that cut material. */
const CUT_MOTION = new Set(["G1", "G2", "G3"]);
/** Axis parameter letters that indicate a motion move. */
const AXIS_PARAMS = new Set(["X", "Y", "Z", "A", "B", "C", "U", "V", "W"]);
/** Parameter letters that are codes/line numbers, not motion parameters. */
const SKIP_PARAM_LETTERS = new Set(["G", "M", "T", "O", "N"]);
/** Program-end codes that trigger pending-modal warnings. */
const PROGRAM_END = new Set(["M2", "M30"]);
/** Non-modal positioning/probing — their axis words are not cutting moves. */
const EXEMPT_CODE = /^G(28|30|38|53|92)(\.|$)/;

/** Code words and parameter summary extracted from one masked line. */
interface LineTokens {
	/** code words found on the line, with document offsets */
	codes: { word: string; norm: string; index: number }[];
	/** offset of the first axis parameter, if any */
	axisIndex?: number;
	/** line contains an F parameter */
	hasFeed: boolean;
	/** line contains a non-modal positioning/probing code */
	exempt: boolean;
	/** line contains M2 or M30 */
	isProgramEnd: boolean;
}

/**
 * Extracts code words and key parameter facts from one masked line.
 *
 * @param line single masked line
 * @returns token summary used by the checks
 */
function extractTokens(line: string): LineTokens {
	const tokens: LineTokens = { codes: [], hasFeed: false, exempt: false, isProgramEnd: false };
	for (const m of line.matchAll(CODE_WORD)) {
		const norm = normalizeCode(m[0]);
		tokens.codes.push({ word: m[0], norm, index: m.index! });
		if (PROGRAM_END.has(norm)) {
			tokens.isProgramEnd = true;
		}
		if (EXEMPT_CODE.test(norm)) {
			tokens.exempt = true;
		}
	}
	for (const m of line.matchAll(PARAM_LETTER)) {
		const letter = m[1].toUpperCase();
		if (SKIP_PARAM_LETTERS.has(letter)) {
			continue;
		}
		if (letter === "F") {
			tokens.hasFeed = true;
		} else if (AXIS_PARAMS.has(letter) && tokens.axisIndex === undefined) {
			tokens.axisIndex = m.index;
		}
	}
	return tokens;
}

/** Modal settings that must be cancelled before program end. */
type PendingKind = "cycle" | "comp" | "rotation";

/** A modal setting currently active and awaiting cancellation. */
interface PendingModal {
	kind: PendingKind;
	/** display name of the active modal setting, e.g. "G81" */
	code: string;
	/** document offset range of the code word that activated it */
	start: number;
	end: number;
	message: string;
}

/**
 * Rules deriving {@linkcode PendingKind}s from a {@linkcode ModalState} snapshot,
 * with the code that cancels each.
 */
const PENDING_RULES: {
	kind: PendingKind;
	what: string;
	cancel: string;
	pick: (s: ModalState) => string | undefined;
}[] = [
	{
		kind: "cycle",
		what: "Canned cycle",
		cancel: "G80",
		pick: (s) => s.cannedCycle,
	},
	{
		kind: "comp",
		what: "Cutter compensation",
		cancel: "G40",
		pick: (s) => (s.cutterComp && s.cutterComp !== "G40" ? s.cutterComp : undefined),
	},
	{
		kind: "rotation",
		what: "Coordinate rotation",
		cancel: "G69",
		pick: (s) => s.coordinateRotation,
	},
];

/**
 * Semantic checks on top of the modal-state interpreter. Runs over already
 * masked text (comments/strings blanked, offsets preserved) and reports:
 *
 * - motion moves (G1/G2/G3 with axis words) while no feed rate was ever set
 * - cutting moves while the spindle is off
 * - canned cycles, cutter compensation and coordinate rotation still active
 *   when the program ends (M2/M30) or the file ends
 *
 * Feed/spindle findings are reported once per "episode" — the feed warning
 * stays quiet forever after the first F value (feed rate is sticky), the
 * spindle warning re-arms after the spindle is stopped and restarted.
 */
export function checkModalState(
	masked: string,
	warn: (start: number, end: number, message: string) => void,
	codeInfo?: (code: string) => ModalCodeInfo | undefined,
): void {
	const tracker = new ModalTracker(codeInfo);
	const lines = masked.split("\n");
	/** modal settings currently active, reported at program end */
	const pending: PendingModal[] = [];
	/** Modal codes already reported at a program end — re-arms on transition. */
	const consumed = new Map<PendingKind, string>();
	/** feed warning shown once until an F value appears */
	let feedWarned = false;
	/** spindle warning shown once until the spindle restarts */
	let spindleWarned = false;
	/** document offset of the current line start */
	let offset = 0;

	/** Reports all pending modals and marks them consumed. */
	const flushPending = () => {
		for (const p of pending.splice(0)) {
			consumed.set(p.kind, p.code);
			warn(p.start, p.end, p.message);
		}
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const lineStart = offset;
		const tokens = extractTokens(line);
		const before: ModalState = i === 0 ? {} : tracker.stateAtLine(i - 1);
		tracker.processLine(line);
		const after = tracker.stateAtLine(i);
		offset += line.length + 1;

		const cutting =
			!tokens.exempt &&
			tokens.axisIndex !== undefined &&
			after.motion !== undefined &&
			CUT_MOTION.has(after.motion);
		if (cutting) {
			if (!tokens.hasFeed && before.feedRate === undefined && !feedWarned) {
				feedWarned = true;
				warn(
					lineStart + tokens.axisIndex!,
					lineStart + tokens.axisIndex! + 1,
					"Motion move without a feed rate — no F value has been set yet",
				);
			}
			if (after.spindle !== "CW" && after.spindle !== "CCW" && !spindleWarned) {
				spindleWarned = true;
				warn(
					lineStart + tokens.axisIndex!,
					lineStart + tokens.axisIndex! + 1,
					"Cutting move while the spindle is off — start it with M3 or M4 first",
				);
			}
		}
		if (before.feedRate !== undefined) {
			feedWarned = false;
		}
		if (after.spindle === "CW" || after.spindle === "CCW") {
			spindleWarned = false;
		}

		for (const rule of PENDING_RULES) {
			const active = rule.pick(after);
			const idx = pending.findIndex((p) => p.kind === rule.kind);
			if (!active) {
				consumed.delete(rule.kind);
				if (idx >= 0) {
					pending.splice(idx, 1);
				}
				continue;
			}
			if (consumed.get(rule.kind) === active) {
				continue;
			}
			consumed.delete(rule.kind);
			if (pending[idx]?.code === active) {
				continue;
			}
			const hit = tokens.codes.find((c) => c.norm === active);
			const entry: PendingModal = {
				kind: rule.kind,
				code: active,
				start: hit ? lineStart + hit.index : lineStart,
				end: hit ? lineStart + hit.index + hit.word.length : lineStart,
				message: `${rule.what} ${active} is still active — cancel it with ${rule.cancel} before the program ends`,
			};
			if (idx >= 0) {
				pending[idx] = entry;
			} else {
				pending.push(entry);
			}
		}

		if (tokens.isProgramEnd) {
			flushPending();
		}
	}
	flushPending();
}
