import * as vscode from "vscode";
import * as path from "path";
import { DictionaryService } from "../dictionary/dictionaryService";
import { manufacturerIdsIn, validateDictionaryRoot, validateJsonFile } from "../dictionary/validate";

let channel: vscode.OutputChannel | undefined;

/**
 * Validates all dictionaries the extension knows about: the bundled set,
 * the user's global dictionary + profiles, and the workspace dictionary +
 * profiles. Results go to the "G-Code Companion" output channel.
 */
export async function validateDictionaries(
	context: vscode.ExtensionContext,
	dictionary: DictionaryService,
): Promise<void> {
	channel ??= vscode.window.createOutputChannel("G-Code Companion");
	channel.clear();
	channel.show(true);

	const bundledRoot = path.join(context.extensionPath, "dictionaries");
	const globalRoot = dictionary.globalProfileRoot();
	const wsProfileRoot = dictionary.workspaceProfileRoot();
	const wsDictFile = dictionary.workspaceDictionaryPath();

	// Collect every manufacturer id across roots so machine -> manufacturer
	// links resolve even when defined in a different layer.
	const knownManufacturers = new Set<string>();
	for (const root of [bundledRoot, globalRoot, wsProfileRoot]) {
		for (const id of manufacturerIdsIn(root)) {
			knownManufacturers.add(id);
		}
	}

	let fileCount = 0;
	let errorCount = 0;
	let warningCount = 0;
	const targets: { label: string; root?: string; file?: string }[] = [
		{ label: "Bundled dictionaries", root: bundledRoot },
		{ label: "User dictionaries & profiles (global)", root: globalRoot },
	];
	// Without a workspace the workspace roots collapse onto the global ones
	if (path.resolve(wsProfileRoot) !== path.resolve(globalRoot)) {
		targets.push({ label: "Workspace profiles", root: wsProfileRoot });
	}
	// The workspace dictionary file may live outside the profile root
	if (path.dirname(wsDictFile) !== wsProfileRoot) {
		targets.push({ label: "Workspace dictionary file", file: wsDictFile });
	}

	channel.appendLine("G-Code Companion dictionary validation\n");
	for (const t of targets) {
		if (t.file) {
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
			for (const issue of flagged) {
				errorCount += issue.errors.length;
				warningCount += issue.warnings.length;
				channel.appendLine(`  ${issue.file}`);
				for (const e of issue.errors) {
					channel.appendLine(`    ERROR: ${e}`);
				}
				for (const w of issue.warnings) {
					channel.appendLine(`    warning: ${w}`);
				}
			}
		}
	}

	channel.appendLine(
		`\nChecked ${fileCount} file(s): ${errorCount === 0 ? "no errors" : `${errorCount} error(s)`}, ${warningCount} warning(s).`,
	);
	if (errorCount === 0 && warningCount === 0) {
		void vscode.window.showInformationMessage(
			`G-Code Companion: all ${fileCount} dictionary files are valid.`,
		);
	} else if (errorCount === 0) {
		void vscode.window.showWarningMessage(
			`G-Code Companion: ${warningCount} dictionary warning(s) in ${fileCount} file(s) — see the output panel.`,
			"Show Output",
		).then((choice) => {
			if (choice === "Show Output") {
				channel?.show(true);
			}
		});
	} else {
		void vscode.window.showWarningMessage(
			`G-Code Companion: ${errorCount} error(s) and ${warningCount} warning(s) across ${fileCount} file(s) — see the output panel.`,
			"Show Output",
		).then((choice) => {
			if (choice === "Show Output") {
				channel?.show(true);
			}
		});
	}
}
