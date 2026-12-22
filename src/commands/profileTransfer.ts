/**
 * Profile import/export commands: copy profile folders to/from user-chosen
 * locations, preserving the `{kind}.json` meta contract.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ProfileRef } from "../dictionary/types";
import { copyDir, readJsonFile } from "../dictionary/store";
import { validateMetaData } from "../dictionary/validate";

/**
 * Exports a user profile folder (manufacturer or machine) to a location
 * the user picks — e.g. to share it or back it up.
 */
export async function exportProfile(dictionary: DictionaryService): Promise<void> {
	const items: { label: string; ref: ProfileRef; dir: string }[] = [];
	for (const m of dictionary.manufacturers()) {
		const dir = dictionary.customProfileDir({ kind: "manufacturer", id: m.id });
		if (dir) {
			items.push({ label: `Manufacturer: ${m.label} (${m.id})`, ref: { kind: "manufacturer", id: m.id }, dir });
		}
	}
	for (const m of dictionary.machines()) {
		const dir = dictionary.customProfileDir({ kind: "machine", id: m.id });
		if (dir) {
			items.push({ label: `Machine: ${m.label} (${m.id})`, ref: { kind: "machine", id: m.id }, dir });
		}
	}
	if (items.length === 0) {
		vscode.window.showInformationMessage(
			"G-Code Companion: No custom profiles to export. Create one with 'New Machine Profile' or 'New Manufacturer Profile'.",
		);
		return;
	}
	const pick = await vscode.window.showQuickPick(items, { placeHolder: "Select a profile to export" });
	if (!pick) {
		return;
	}
	await exportProfileDir(pick.dir);
}

/**
 * Exports a specific profile (bundled or custom) without the picker —
 * used by the profile view's "Export" button. Copies the profile's own
 * dictionary folder to a user-chosen destination.
 */
export async function exportProfileByRef(dictionary: DictionaryService, ref: ProfileRef): Promise<void> {
	const dir = dictionary.profileDir(ref);
	if (!dir || !fs.existsSync(dir)) {
		vscode.window.showInformationMessage("G-Code Companion: profile directory not found.");
		return;
	}
	await exportProfileDir(dir);
}

/**
 * Copies a profile directory to a user-chosen destination, asking before
 * overwriting an existing folder of the same name.
 *
 * @param dir absolute path of the profile folder to export
 */
async function exportProfileDir(dir: string): Promise<void> {
	const dest = await vscode.window.showOpenDialog({
		canSelectFiles: false,
		canSelectFolders: true,
		canSelectMany: false,
		openLabel: "Export Here",
	});
	if (!dest?.length) {
		return;
	}
	const target = path.join(dest[0].fsPath, path.basename(dir));
	if (fs.existsSync(target)) {
		const overwrite = await vscode.window.showWarningMessage(
			`${path.basename(target)} already exists in the destination.`,
			{ modal: true },
			"Overwrite",
		);
		if (overwrite !== "Overwrite") {
			return;
		}
		fs.rmSync(target, { recursive: true, force: true });
	}
	copyDir(dir, target);
	void vscode.window.showInformationMessage(`G-Code Companion: exported profile to ${target}`);
}

/**
 * Imports a profile folder (containing manufacturer.json or machine.json)
 * into the global or workspace profile root.
 */
export async function importProfile(dictionary: DictionaryService): Promise<void> {
	const uris = await vscode.window.showOpenDialog({
		canSelectFiles: false,
		canSelectFolders: true,
		canSelectMany: false,
		openLabel: "Import Profile Folder",
	});
	const src = uris?.[0]?.fsPath;
	if (!src) {
		return;
	}
	const kind = fs.existsSync(path.join(src, "manufacturer.json"))
		? "manufacturers"
		: fs.existsSync(path.join(src, "machine.json"))
			? "machines"
			: undefined;
	if (!kind) {
		vscode.window.showWarningMessage(
			"G-Code Companion: the selected folder has no manufacturer.json or machine.json.",
		);
		return;
	}
	const metaFile = path.join(src, kind === "manufacturers" ? "manufacturer.json" : "machine.json");
	const meta = readJsonFile(metaFile) as { id?: string } | undefined;
	const errors = validateMetaData(meta);
	if (errors.length > 0 || !meta?.id) {
		vscode.window.showWarningMessage(`G-Code Companion: invalid profile meta file — ${errors[0] ?? "missing id"}`);
		return;
	}
	const scope = await vscode.window.showQuickPick(
		[
			{ label: "Global", description: dictionary.globalProfileRoot() },
			...(vscode.workspace.workspaceFolders?.length
				? [{ label: "Workspace", description: dictionary.workspaceProfileRoot() }]
				: []),
		],
		{ placeHolder: "Import into which scope?" },
	);
	if (!scope) {
		return;
	}
	const root = scope.label === "Global" ? dictionary.globalProfileRoot() : dictionary.workspaceProfileRoot();
	const dest = path.join(root, kind, meta.id);
	if (fs.existsSync(dest)) {
		const overwrite = await vscode.window.showWarningMessage(
			`A ${kind === "manufacturers" ? "manufacturer" : "machine"} profile "${meta.id}" already exists.`,
			{ modal: true },
			"Overwrite",
		);
		if (overwrite !== "Overwrite") {
			return;
		}
		fs.rmSync(dest, { recursive: true, force: true });
	}
	copyDir(src, dest);
	dictionary.rescanAll();
	void vscode.window.showInformationMessage(
		`G-Code Companion: imported profile "${meta.id}" (${scope.label.toLowerCase()}).`,
	);
}
