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

let cachedVersion: string | undefined;

function ownVersion(): string {
	if (cachedVersion === undefined) {
		try {
			const pkg = JSON.parse(
				fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"),
			) as { version?: string };
			cachedVersion = pkg.version ?? "0.0.0";
		} catch {
			cachedVersion = "0.0.0";
		}
	}
	return cachedVersion;
}

/**
 * Resolves the deprecation stage for a version string (defaults to the
 * running extension's own version). See {@link LegacyFileStage}.
 */
export function legacyFileStage(version?: string): LegacyFileStage {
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
