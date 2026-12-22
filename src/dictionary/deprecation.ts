/**
 * Version-gated deprecation schedule for the legacy profile-dictionary
 * file layout (`codes.json`-style files instead of `<letter>-codes.json`).
 *
 * The stage is derived from the running extension's version so every
 * release advances it automatically — no manual step required. See
 * {@linkcode LegacyFileStage} for the stage semantics.
 */
import * as fs from "fs";
import * as path from "path";

/**
 * Stages of the profile-dictionary file-split deprecation. The stage is
 * derived from the extension version so every release advances it
 * automatically — no manual step required:
 *
 *  - stage 1 (>= 1.7.0): non-<letter>-codes.json profile files produce
 *    warnings (activation notice + Validate Dictionaries + editor squiggles)
 *  - stage 2 (>= 1.8.0): the same findings are reported as errors
 *  - stage 3 (>= 1.9.0): the loader ignores legacy files entirely
 *
 * Bump the minor thresholds here if the schedule needs to change.
 */
export type LegacyFileStage = 1 | 2 | 3;

/** memoized own-version string read from package.json */
let cachedVersion: string | undefined;

/**
 * Reads the extension's own version from package.json (cached after the
 * first call); falls back to "0.0.0" when unreadable.
 *
 * @returns the version string, e.g. "1.8.3"
 */
function ownVersion(): string {
	if (cachedVersion === undefined) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as {
				version?: string;
			};
			cachedVersion = pkg.version ?? "0.0.0";
		} catch {
			cachedVersion = "0.0.0";
		}
	}
	return cachedVersion;
}

/**
 * Resolves the deprecation stage for a version string (defaults to the
 * running extension's own version). See {@linkcode LegacyFileStage}.
 *
 * @param version version string like "1.8.3"; undefined uses the extension's own version
 * @returns the active {@linkcode LegacyFileStage} for that version
 */
export function legacyFileStage(version?: string): LegacyFileStage {
	/** version under inspection, defaulting to the running extension's version */
	const v = version ?? ownVersion();
	const [major = 0, minor = 0] = v.split(".").map((n) => parseInt(n, 10) || 0);
	if (major >= 2 || minor >= 9) {
		return 3;
	}
	if (major >= 2 || minor >= 8) {
		return 2;
	}
	return 1;
}
