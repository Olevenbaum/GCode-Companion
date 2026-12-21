/**
 * Natural ordering for G/M/T code words: compares the letter prefix, then
 * the integer part numerically, then the decimal fraction — so G69 sorts
 * before G69.1, which sorts before G69.2 and G70. Falls back to plain
 * string comparison for anything that doesn't parse.
 */
export function compareCodes(a: string, b: string): number {
	const pa = parseCode(a);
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
