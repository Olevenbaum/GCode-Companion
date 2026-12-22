/**
 * Best-effort modal-state interpreter for G-code.
 *
 * Walks a document line by line and tracks the modal state a control would
 * hold after each line: units, distance mode, plane, work offset, motion
 * mode, feed mode/rate, spindle, cutter compensation, canned cycle and tool.
 *
 * Limitations (documented for users): subprogram calls (M98/G65) are not
 * followed, macro expressions are not evaluated, and controller-specific
 * extensions may behave differently. This is a programming aid, not a
 * machine simulation.
 */

/** Snapshot of the modal state a controller would hold at a point in the program. */
export interface ModalState {
	/** G20/G21 */
	units?: "mm" | "inch";
	/** G90/G91 */
	distanceMode?: "absolute" | "incremental";
	/** G17/G18/G19 */
	plane?: "XY" | "XZ" | "YZ";
	/** G54–G59.3 */
	wcs?: string;
	/** last motion mode: G0–G3, G80 (cancel) */
	motion?: string;
	/** G93/G94/G95 */
	feedMode?: string;
	/** last F value seen */
	feedRate?: number;
	/** M3/M4/M5 */
	spindle?: "CW" | "CCW" | "off";
	/** last S value seen */
	spindleSpeed?: number;
	/** G40/G41/G42/G41.1/G42.1 */
	cutterComp?: string;
	/** G68/G68.x coordinate rotation, cleared by G69/G69.x */
	coordinateRotation?: string;
	/** active canned cycle G73–G89, undefined when cancelled (G80) */
	cannedCycle?: string;
	/** G98/G99 canned-cycle return level */
	cannedReturn?: string;
	/** last T value seen */
	tool?: number;
	/**
	 * Codes currently holding a modal effect, sorted for display — e.g.
	 * `G0 · G21 · G90 · G54 · G94 · M3`. A code leaves this set when a
	 * same-group code replaces it or when a code listed in its dictionary
	 * `counters` attribute executes.
	 */
	activeCodes?: string[];
}

/**
 * Modal bookkeeping for one dictionary code, supplied by the dictionary
 * service: its modal `group` (same group replaces) and `counters` — codes
 * that cancel this code's modal effect.
 */
export interface ModalCodeInfo {
	group?: number;
	counters?: readonly string[];
}

/** Matches G/M/T code words (e.g. G1, M104.2) outside words. */
const CODE_WORD = /(?<![A-Za-z])[GMT]\d+(?:\.\d+)?/g;
/** Matches letter+number parameter words (e.g. X10, F500). */
const PARAM_WORD = /(?<![A-Za-z])([A-Za-z])\s*([+-]?\d+(?:\.\d+)?)/g;

/**
 * Normalizes a code/parameter word: uppercase letter, integer part
 * without leading zeros, optional decimal part preserved.
 *
 * @param raw raw word text
 * @returns normalized word like "G1" or "M104.2"
 */
function normalizeWord(raw: string): string {
	const m = /^([A-Za-z])(\d+(?:\.\d+)?)$/.exec(raw.trim());
	if (!m) {
		return raw.trim().toUpperCase();
	}
	const [, letter, num] = m;
	const [intPart, decPart] = num.split(".");
	return `${letter.toUpperCase()}${parseInt(intPart, 10)}${decPart !== undefined ? `.${decPart}` : ""}`;
}

/**
 * Incrementally tracks modal state while scanning a document. Feed it one
 * masked line at a time via {@linkcode processLine}; afterwards query
 * {@linkcode stateAtLine}/{@linkcode stateBeforeLine} for the state at any line.
 */
export class ModalTracker {
	private state: ModalState = {};
	/** Snapshot of the state after each processed line (0-based). */
	private readonly states: ModalState[] = [];
	/** Codes currently holding a modal effect, in first-seen order. */
	private readonly activeCodes = new Map<string, ModalCodeInfo>();

	/**
	 * @param codeInfo optional dictionary lookup returning a code's modal
	 * group and counter codes; without it `activeCodes` stays empty.
	 */
	constructor(private readonly codeInfo?: (code: string) => ModalCodeInfo | undefined) {}

	/** Number of lines processed so far. */
	get lineCount(): number {
		return this.states.length;
	}

	/**
	 * Processes one masked line (comments/strings already blanked). Modal
	 * codes and F/S/T parameters are applied left to right.
	 */
	processLine(line: string): void {
		const tokens: { index: number; code?: string; param?: string; value?: number }[] = [];
		for (const m of line.matchAll(CODE_WORD)) {
			const word = normalizeWord(m[0]);
			if (/^[GMT]/.test(word) && !word.startsWith("T")) {
				tokens.push({ index: m.index!, code: word });
			}
		}
		for (const m of line.matchAll(PARAM_WORD)) {
			const letter = m[1].toUpperCase();
			if (letter === "G" || letter === "M" || letter === "O" || letter === "N") {
				continue;
			}
			tokens.push({ index: m.index!, param: letter, value: parseFloat(m[2]) });
		}
		tokens.sort((a, b) => a.index - b.index);

		for (const t of tokens) {
			if (t.code) {
				this.applyCode(t.code);
			} else if (t.param) {
				this.applyParam(t.param, t.value!);
			}
		}
		this.states.push({ ...this.state, activeCodes: this.snapshotActiveCodes() });
	}

	/**
	 * Sorted copy of the currently active modal codes, or undefined when
	 * none are tracked.
	 *
	 * @returns sorted code list for the state snapshot
	 */
	private snapshotActiveCodes(): string[] | undefined {
		if (this.activeCodes.size === 0) {
			return undefined;
		}
		return [...this.activeCodes.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
	}

	/**
	 * State in effect *after* the given 0-based line was processed — i.e.
	 * what the line establishes. For line 0 this includes that line's own
	 * modal codes; use `stateBeforeLine` for the state a line inherits.
	 */
	stateAtLine(line: number): ModalState {
		if (line < 0) {
			return {};
		}
		return this.states[Math.min(line, this.states.length - 1)] ?? {};
	}

	/** State inherited by the given 0-based line (after all previous lines). */
	stateBeforeLine(line: number): ModalState {
		return line <= 0 ? {} : this.stateAtLine(line - 1);
	}

	/**
	 * Applies one code word to the modal state and updates the active-code
	 * set via {@linkcode updateActiveCodes}.
	 *
	 * @param code normalized code word
	 */
	private applyCode(code: string): void {
		switch (code) {
			case "G20":
				this.state.units = "inch";
				break;
			case "G21":
				this.state.units = "mm";
				break;
			case "G90":
				this.state.distanceMode = "absolute";
				break;
			case "G91":
				this.state.distanceMode = "incremental";
				break;
			case "G17":
				this.state.plane = "XY";
				break;
			case "G18":
				this.state.plane = "XZ";
				break;
			case "G19":
				this.state.plane = "YZ";
				break;
			case "G0":
			case "G1":
			case "G2":
			case "G3":
				this.state.motion = code;
				break;
			case "G80":
				this.state.motion = undefined;
				this.state.cannedCycle = undefined;
				this.state.cannedReturn = undefined;
				break;
			case "G93":
			case "G94":
			case "G95":
				this.state.feedMode = code;
				break;
			case "G40":
			case "G41":
			case "G42":
			case "G41.1":
			case "G42.1":
				this.state.cutterComp = code;
				break;
			case "G98":
			case "G99":
				this.state.cannedReturn = code;
				break;
			case "M3":
				this.state.spindle = "CW";
				break;
			case "M4":
				this.state.spindle = "CCW";
				break;
			case "M5":
				this.state.spindle = "off";
				break;
			default:
				if (/^G5[4-9](\.\d)?$/.test(code)) {
					this.state.wcs = code;
				} else if (/^G(7[3-9]|8[1-9])$/.test(code)) {
					this.state.cannedCycle = code;
				} else if (/^G68(\.\d+)?$/.test(code)) {
					this.state.coordinateRotation = code;
				} else if (/^G69(\.\d+)?$/.test(code)) {
					this.state.coordinateRotation = undefined;
				}
				break;
		}
		this.updateActiveCodes(code);
	}

	/**
	 * Maintains the set of codes holding a modal effect: executing a code
	 * removes every active code that lists it in `counters` (e.g. M5 stops
	 * the spindle started by M3), then — if the executed code is itself
	 * modal — replaces any active code in the same group.
	 */
	private updateActiveCodes(code: string): void {
		const info = this.codeInfo?.(code);
		for (const [active, ai] of this.activeCodes) {
			if (ai.counters?.includes(code)) {
				this.activeCodes.delete(active);
			}
		}
		const group = info?.group ?? 0;
		if (group <= 0 && !info?.counters?.length) {
			return;
		}
		if (group > 0) {
			for (const [active, ai] of this.activeCodes) {
				if ((ai.group ?? 0) === group) {
					this.activeCodes.delete(active);
				}
			}
		}
		this.activeCodes.delete(code);
		this.activeCodes.set(code, info ?? {});
	}

	/**
	 * Applies one parameter word (F/S/T) to the modal state.
	 *
	 * @param letter parameter letter
	 * @param value parsed numeric value
	 */
	private applyParam(letter: string, value: number): void {
		switch (letter) {
			case "F":
				this.state.feedRate = value;
				break;
			case "S":
				this.state.spindleSpeed = value;
				break;
			case "T":
				this.state.tool = Math.trunc(value);
				break;
		}
	}
}

/**
 * Builds a tracker for a whole document text. Lines are masked for
 * comments/strings first so tokens inside them are ignored.
 *
 * @param text full document text
 * @param mask function blanking comments/strings (e.g. {@linkcode maskCommentsAndStrings})
 * @param codeInfo optional dictionary lookup for modal group/counters
 * @returns fully processed tracker
 */
export function trackDocument(
	text: string,
	mask: (t: string) => string,
	codeInfo?: (code: string) => ModalCodeInfo | undefined,
): ModalTracker {
	const tracker = new ModalTracker(codeInfo);
	for (const line of mask(text).split("\n")) {
		tracker.processLine(line);
	}
	return tracker;
}
