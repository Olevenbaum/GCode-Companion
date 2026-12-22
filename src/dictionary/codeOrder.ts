/**
 * Natural ordering for G/M/T code words.
 *
 * Used wherever code lists are presented to the user (hover "Cancelled
 * by" lists, dictionary views) so that G69 sorts before G69.1, which
 * sorts before G69.2 and G70.
 */

/**
 * Natural ordering for G/M/T code words: compares the letter prefix, then
 * the integer part numerically, then the decimal fraction — so G69 sorts
 * before G69.1, which sorts before G69.2 and G70. Falls back to plain
 * string comparison for anything that doesn't parse.
 *
 * @param a first code word, e.g. "G69.1"
 * @param b second code word, e.g. "G70"
 * @returns negative when `a` sorts before `b`, positive when after, 0 when equal
 */
export function compareCodes(a: string, b: string): number {
	/** parsed parts of `a`, or undefined when it isn't a letter+number code */
	const pa = parseCode(a);
	/** parsed parts of `b`, or undefined when it isn't a letter+number code */
	const pb = parseCode(b);
	if (!pa || !pb) {
		return a.localeCompare(b);
	}
	if (pa.letter !== pb.letter) {
		return pa.letter.localeCompare(pb.letter);
	}
	if (pa.int !== pb.int) {
		return pa.int - pb.int;
	}
	return pa.frac - pb.frac;
}

/**
 * Splits a code word into letter prefix, integer part and decimal
 * fraction for {@linkcode compareCodes}.
 *
 * @param code code word to parse, e.g. "G69.1"
 * @returns the parts, or undefined when `code` doesn't match `<letters><int>[.<frac>]`
 */
function parseCode(code: string): { letter: string; int: number; frac: number } | undefined {
	const m = /^([A-Za-z]+)(\d+)(?:\.(\d+))?$/.exec(code.trim());
	if (!m) {
		return undefined;
	}
	return {
		letter: m[1].toUpperCase(),
		int: parseInt(m[2], 10),
		frac: m[3] ? parseInt(m[3], 10) / 10 ** m[3].length : 0,
	};
}
