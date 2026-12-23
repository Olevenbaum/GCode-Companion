import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "../dictionary/dictionaryService";
import {
	FileIssues,
	manufacturerIdsIn,
	validateDictionaryRoot,
	validateJsonFile,
	validateProfileDir,
} from "../dictionary/validate";
import { ProfileRef } from "../dictionary/types";
import { getOutputChannel } from "../outputChannel";

/**
 * Validates all dictionaries the extension knows about: the bundled set,
 * the user's global dictionary + profiles, and the workspace dictionary +
 * profiles. Results go to the "G-Code Companion" output channel.
 */
export async function validateDictionaries(
	context: vscode.ExtensionContext,
	dictionary: DictionaryService,
): Promise<void> {
	const channel = getOutputChannel();
	channel.clear();
	channel.show(true);

	const bundledRoot = path.join(context.extensionPath, "dictionaries");
	const globalRoot = dictionary.globalProfileRoot();
	const wsProfileRoot = dictionary.workspaceProfileRoot();
	const wsDictFile = dictionary.workspaceDictionaryPath();
	const knownManufacturers = collectKnownManufacturers(bundledRoot, dictionary);

	let fileCount = 0;
	let errorCount = 0;
	let warningCount = 0;
	const targets: { label: string; root?: string; file?: string }[] = [
		{ label: "Bundled dictionaries", root: bundledRoot },
		{ label: "User dictionaries & profiles (global)", root: globalRoot },
	];
	if (path.resolve(wsProfileRoot) !== path.resolve(globalRoot)) {
		targets.push({ label: "Workspace profiles", root: wsProfileRoot });
	}
	if (path.dirname(wsDictFile) !== wsProfileRoot) {
		targets.push({ label: "Workspace dictionary file", file: wsDictFile });
	}

	channel.appendLine("G-Code Companion dictionary validation\n");
	for (const t of targets) {
		if (t.file) {
			if (!fs.existsSync(t.file)) {
				continue;
			}
			fileCount++;
			const errors = validateJsonFile(t.file);
			if (errors.length > 0) {
				errorCount += errors.length;
				channel.appendLine(`${t.label}: ${t.file}`);
				for (const e of errors) {
					channel.appendLine(`  - ${e}`);
				}
			}
			continue;
		}
		const { issues, fileCount: n } = validateDictionaryRoot(t.root!, knownManufacturers);
		fileCount += n;
		const flagged = issues.filter((i) => i.errors.length > 0 || i.warnings.length > 0);
		if (flagged.length > 0) {
			channel.appendLine(`${t.label}:`);
			const counts = printIssues(channel, flagged);
			errorCount += counts.errors;
			warningCount += counts.warnings;
		}
	}

	finishValidation(channel, fileCount, errorCount, warningCount);
}

/**
 * Validates only the dictionary files of a single profile — every layer
 * directory the profile has (bundled + user overrides). Results go to
 * the "G-Code Companion" output channel.
 *
 * @param context extension context (for the bundled root)
 * @param dictionary dictionary service to resolve the profile's dirs
 * @param ref profile to validate
 */
export async function validateProfile(
	context: vscode.ExtensionContext,
	dictionary: DictionaryService,
	ref: ProfileRef,
): Promise<void> {
	const channel = getOutputChannel();
	channel.clear();
	channel.show(true);

	const dirs = dictionary.profileDirs(ref);
	const label = dictionary.profileLabel(ref);
	channel.appendLine(`G-Code Companion profile validation — ${label}\n`);
	if (dirs.length === 0) {
		channel.appendLine("No dictionary directory found for this profile.");
		return;
	}

	const knownManufacturers = collectKnownManufacturers(path.join(context.extensionPath, "dictionaries"), dictionary);

	const metaName = ref.kind === "manufacturer" ? "manufacturer.json" : "machine.json";
	let fileCount = 0;
	let errorCount = 0;
	let warningCount = 0;
	for (const dir of dirs) {
		const { issues, fileCount: n } = validateProfileDir(dir, metaName, knownManufacturers);
		fileCount += n;
		const flagged = issues.filter((i) => i.errors.length > 0 || i.warnings.length > 0);
		if (flagged.length > 0) {
			channel.appendLine(`${dir}:`);
			const counts = printIssues(channel, flagged);
			errorCount += counts.errors;
			warningCount += counts.warnings;
		}
	}

	finishValidation(channel, fileCount, errorCount, warningCount);
}

/**
 * Union of manufacturer ids declared under manufacturers/<id>/ in the
 * bundled, user-global and user-workspace roots — the valid set for
 * machine.json "manufacturer" cross-checks.
 */
function collectKnownManufacturers(bundledRoot: string, dictionary: DictionaryService): Set<string> {
	const ids = new Set<string>();
	for (const root of [bundledRoot, dictionary.globalProfileRoot(), dictionary.workspaceProfileRoot()]) {
		for (const id of manufacturerIdsIn(root)) {
			ids.add(id);
		}
	}
	return ids;
}

/**
 * Prints flagged issues to the channel and returns the error/warning
 * counts they contained.
 */
function printIssues(channel: vscode.OutputChannel, issues: FileIssues[]): { errors: number; warnings: number } {
	let errors = 0;
	let warnings = 0;
	for (const issue of issues) {
		errors += issue.errors.length;
		warnings += issue.warnings.length;
		channel.appendLine(`  ${issue.file}`);
		for (const e of issue.errors) {
			channel.appendLine(`    ERROR: ${e}`);
		}
		for (const w of issue.warnings) {
			channel.appendLine(`    warning: ${w}`);
		}
	}
	return { errors, warnings };
}

/**
 * Appends the "Checked N file(s)" summary and shows the result
 * notification shared by both validation entry points.
 */
function finishValidation(
	channel: vscode.OutputChannel,
	fileCount: number,
	errorCount: number,
	warningCount: number,
): void {
	channel.appendLine(
		`\nChecked ${fileCount} file(s): ${errorCount === 0 ? "no errors" : `${errorCount} error(s)`}, ${warningCount} warning(s).`,
	);
	if (errorCount === 0 && warningCount === 0) {
		void vscode.window.showInformationMessage(`G-Code Companion: all ${fileCount} dictionary files are valid.`);
	} else if (errorCount === 0) {
		void vscode.window
			.showWarningMessage(
				`G-Code Companion: ${warningCount} dictionary warning(s) in ${fileCount} file(s) — see the output panel.`,
				"Show Output",
			)
			.then((choice) => {
				if (choice === "Show Output") {
					channel?.show(true);
				}
			});
	} else {
		void vscode.window
			.showWarningMessage(
				`G-Code Companion: ${errorCount} error(s) and ${warningCount} warning(s) across ${fileCount} file(s) — see the output panel.`,
				"Show Output",
			)
			.then((choice) => {
				if (choice === "Show Output") {
					channel?.show(true);
				}
			});
	}
}
