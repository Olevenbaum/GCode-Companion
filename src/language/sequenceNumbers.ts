/**
 * Sequence-number (N) and program-number (O) analysis for G-code files.
 * Pure helpers shared by the completion provider: they scan masked document
 * text for line-leading numbers and derive the next suggested value from
 * the detected increment between existing numbers.
 */

/** Collected numbers for one letter plus formatting info for suggestions. */
export interface SequenceSeries {
	/** sorted unique numeric values found in the document */
	values: number[];
	/** widest literal digit count seen, used to zero-pad suggestions */
	width: number;
}

/** Suggested next number and the increment it was derived from. */
export interface SequenceSuggestion {
	/** next number to insert */
	value: number;
	/** detected step between existing numbers (1 when unknown) */
	step: number;
}

/**
 * Collects line-leading `N`/`O` numbers from document text. Only tokens at
 * the start of a line (after optional whitespace) count — `N`/`O` used as
 * parameter letters mid-line are ignored. Multi-line comments and strings
 * must be masked by the caller ({@linkcode maskCommentsAndStrings}) so
 * numbers inside them are not picked up.
 *
 * @param maskedText document text with comments/strings already masked
 * @param letter which letter to collect: "N" (sequence) or "O" (program)
 * @returns sorted unique values and the widest literal width
 */
export function collectSequenceNumbers(maskedText: string, letter: "N" | "O"): SequenceSeries {
	const pattern = new RegExp(`^[ \\t]*${letter}[ \\t]*(\\d+)`, "gim");
	const values = new Set<number>();
	let width = 0;
	let m: RegExpExecArray | null;
	while ((m = pattern.exec(maskedText)) !== null) {
		values.add(parseInt(m[1], 10));
		width = Math.max(width, m[1].length);
	}
	return { values: [...values].sort((a, b) => a - b), width };
}

/** Greatest common divisor of two non-negative integers. */
function gcd(a: number, b: number): number {
	while (b) {
		[a, b] = [b, a % b];
	}
	return a;
}

/**
 * Computes the next number in a sequence. The step is the greatest common
 * divisor of all gaps between sorted unique values, so `N10 N20 N30`
 * suggests `N40` (step 10) rather than `N31`. With fewer than two distinct
 * numbers no step can be inferred and 1 is used.
 *
 * @param values collected sequence numbers (any order, duplicates allowed)
 * @returns suggested value and the step used
 */
export function nextSequenceNumber(values: number[]): SequenceSuggestion {
	const uniq = [...new Set(values)].sort((a, b) => a - b);
	if (uniq.length === 0) {
		return { value: 1, step: 1 };
	}
	let step = 0;
	for (let i = 1; i < uniq.length; i++) {
		step = gcd(step, uniq[i] - uniq[i - 1]);
	}
	if (step <= 0) {
		step = 1;
	}
	return { value: uniq[uniq.length - 1] + step, step };
}
