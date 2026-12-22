/**
 * Extension entry point: builds the dictionary service, registers all
 * providers/commands/status-bar items, and pushes everything onto
 * `context.subscriptions` for teardown.
 *
 * Layout: service + views first, then language providers, then commands.
 * The legacy-layout deprecation warning runs after services exist but
 * before providers are registered.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "./dictionary/dictionaryService";
import { DictionaryView, DictionaryAction } from "./webview/dictionaryView";
import { DictionaryEditorView } from "./webview/dictionaryEditor";
import { exportProfile, exportProfileByRef, importProfile } from "./commands/profileTransfer";
import { UserDataSync } from "./dictionary/userDataSync";
import { collectLegacyFiles } from "./dictionary/validate";
import { legacyFileStage } from "./dictionary/deprecation";
import { showProfilePicker, showProfileScopePicker } from "./statusBar/profilePicker";
import { ProfileStatusBarItem } from "./statusBar/profileStatusBar";
import { GcodeCompletionProvider, TRIGGER_CHARACTERS } from "./completion/gcodeCompletionProvider";
import { GcodeHoverProvider } from "./hover/gcodeHoverProvider";
import { GcodeVariableHoverProvider } from "./hover/gcodeVariableHoverProvider";
import { GcodeRenameProvider } from "./language/gcodeRenameProvider";
import { GcodeDocumentSymbolProvider } from "./language/gcodeDocumentSymbolProvider";
import { registerVariableActions } from "./language/gcodeVariableActions";
import { createMachineProfile, createManufacturerProfile } from "./profileFactory";
import { pickCustomProfileAndSubmit, submitProfileRef } from "./github/prSubmit";
import { GcodeDiagnostics } from "./diagnostics/gcodeDiagnostics";
import { GcodeFormattingProvider } from "./format/gcodeFormatter";
import { ModalStatusBarItem, programStateFilters, visibleStateStats } from "./semantic/modalStatusBar";
import { ModalTrackerCache } from "./semantic/modalTrackers";
import { ProgramStateViewProvider } from "./webview/programStateView";
import { ProfileView, pickProfileToView, ProfileAction } from "./webview/profileView";
import { ProfileRef } from "./dictionary/types";
import { disableEditorNoise } from "./commands/quietEditor";
import { addLineNumbers, removeLineNumbers } from "./commands/lineNumbers";
import { applyProgramMarkers } from "./commands/programMarkers";
import { recalculateChecksums } from "./commands/checksums";
import { validateDictionaries, validateProfile } from "./commands/validateDictionaries";
import { getOutputChannel } from "./outputChannel";

/**
 * Extension entry point: builds the dictionary service, registers all
 * providers/commands/status-bar items, and pushes everything onto
 * `context.subscriptions` for teardown.
 */
export function activate(context: vscode.ExtensionContext): void {
	const dictionary = new DictionaryService(context);
	context.subscriptions.push(dictionary);

	const dictionaryView = new DictionaryView(dictionary, (action) => void handleDictionaryAction(action));
	const dictionaryEditor = new DictionaryEditorView(dictionary);
	const profileView = new ProfileView(dictionary, (action, ref) => void handleProfileAction(action, ref));
	/** Routes profile-view toolbar actions to their commands/helpers. */
	const handleProfileAction = async (action: ProfileAction, ref: ProfileRef): Promise<void> => {
		const label = dictionary.profileLabel(ref);
		try {
			switch (action) {
				case "submit":
					profileView.postStatus(`Preparing submission for "${label}"…`);
					await submitProfileRef(dictionary, ref);
					break;
				case "edit":
					profileView.postStatus(`Opening files for "${label}"…`);
					await openProfileFiles(dictionary, ref);
					break;
				case "export":
					profileView.postStatus(`Exporting "${label}"…`);
					await exportProfileByRef(dictionary, ref);
					break;
				case "openDir": {
					const dir = dictionary.profileDir(ref);
					if (dir) {
						profileView.postStatus(`Opening folder for "${label}"…`);
						void vscode.env.openExternal(vscode.Uri.file(dir));
					}
					break;
				}
				case "reload":
					profileView.postStatus("Reloading dictionaries…");
					dictionary.rescanAll();
					profileView.refresh();
					profileView.postStatus(
						`Dictionaries reloaded — ${dictionary.profileEntries(ref).length} codes in "${label}".`,
					);
					break;
				case "validate":
					profileView.postStatus(`Validating "${label}"…`);
					await validateProfile(context, dictionary, ref);
					break;
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			profileView.postStatus(`Action failed: ${msg}`, true);
			void vscode.window.showErrorMessage(`G-Code Companion: ${action} failed — ${msg}`);
		}
	};
	/** Routes dictionary-view toolbar actions to their commands/helpers. */
	const handleDictionaryAction = async (action: DictionaryAction): Promise<void> => {
		try {
			switch (action) {
				case "reload":
					dictionary.rescanAll();
					dictionaryView.show();
					break;
				case "validate":
					await validateDictionaries(context, dictionary);
					break;
				case "edit":
					dictionaryEditor.show();
					break;
				case "profile": {
					const { ref } = dictionary.activeProfile();
					const target = ref.kind !== "none" ? ref : await pickProfileToView(dictionary);
					if (target && target.kind !== "none") {
						profileView.show(target);
					}
					break;
				}
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(`G-Code Companion: ${action} failed — ${msg}`);
		}
	};
	const statusBar = new ProfileStatusBarItem(dictionary);
	const diagnostics = new GcodeDiagnostics(dictionary);
	const trackerCache = new ModalTrackerCache((code, doc) => dictionary.modalCodeInfo(code, doc));
	const modalStatusBar = new ModalStatusBarItem(trackerCache);
	const programStateView = new ProgramStateViewProvider(dictionary, trackerCache, (code) =>
		dictionaryView.revealCode(code),
	);
	const userDataSync = new UserDataSync(context, dictionary);
	context.subscriptions.push(
		trackerCache,
		statusBar,
		diagnostics,
		modalStatusBar,
		programStateView,
		userDataSync,
		vscode.window.registerWebviewViewProvider("gcode.programState", programStateView),
	);

	const legacyFiles = new Set(collectLegacyFiles(dictionary.globalProfileRoot()));
	if (dictionary.workspaceProfileRoot() !== dictionary.globalProfileRoot()) {
		for (const f of collectLegacyFiles(dictionary.workspaceProfileRoot())) {
			legacyFiles.add(f);
		}
	}
	if (legacyFiles.size > 0) {
		const stage = legacyFileStage();
		const detail =
			stage >= 3
				? "these files are no longer loaded — rename them to g-codes.json / m-codes.json / t-codes.json"
				: stage >= 2
					? "these files now fail dictionary validation — please split them into g-codes.json / m-codes.json / t-codes.json"
					: 'please split them into g-codes.json / m-codes.json / t-codes.json — run "Validate Dictionaries" for details';
		void vscode.window.showWarningMessage(
			`G-Code Companion: ${legacyFiles.size} dictionary file(s) use the deprecated single-file layout (e.g. codes.json); ${detail}.`,
		);
	}

	context.subscriptions.push(
		vscode.languages.registerCompletionItemProvider(
			{ language: "gcode" },
			new GcodeCompletionProvider(dictionary),
			...TRIGGER_CHARACTERS,
		),
		vscode.languages.registerHoverProvider({ language: "gcode" }, new GcodeHoverProvider(dictionary)),
		vscode.languages.registerHoverProvider(
			{ language: "gcode" },
			new GcodeVariableHoverProvider(dictionary, trackerCache),
		),
		vscode.languages.registerRenameProvider({ language: "gcode" }, new GcodeRenameProvider()),
		vscode.languages.registerDocumentSymbolProvider({ language: "gcode" }, new GcodeDocumentSymbolProvider()),
		vscode.languages.registerDocumentFormattingEditProvider(
			{ language: "gcode" },
			new GcodeFormattingProvider(dictionary),
		),
	);

	registerVariableActions(context);

	context.subscriptions.push(
		vscode.commands.registerCommand("gcode.selectProfileScope", () => showProfileScopePicker(dictionary)),
		vscode.commands.registerCommand("gcode.selectProfile", () => showProfilePicker(dictionary, "workspace")),
		vscode.commands.registerCommand("gcode.selectDefaultProfile", () => showProfilePicker(dictionary, "global")),
		vscode.commands.registerCommand("gcode.showDictionary", () => dictionaryView.show()),
		vscode.commands.registerCommand("gcode.showProfileDictionary", async (ref?: { kind?: string; id?: string }) => {
			if (ref?.kind === "manufacturer" || ref?.kind === "machine") {
				if (ref.id) {
					profileView.show({ kind: ref.kind, id: ref.id });
				}
				return;
			}
			const doc = vscode.window.activeTextEditor?.document;
			const active = dictionary.activeProfile(doc?.languageId === "gcode" ? doc : undefined);
			if (active.ref.kind !== "none") {
				profileView.show(active.ref);
				return;
			}
			const target = await pickProfileToView(dictionary);
			if (target && target.kind !== "none") {
				profileView.show(target);
			}
		}),
		vscode.commands.registerCommand("gcode.editDictionary", () => dictionaryEditor.show()),
		vscode.commands.registerCommand("gcode.exportProfile", () => exportProfile(dictionary)),
		vscode.commands.registerCommand("gcode.importProfile", () => importProfile(dictionary)),
		vscode.commands.registerCommand("gcode.refreshDictionaries", () => dictionary.rescanAll()),
		vscode.commands.registerCommand("gcode.validateDictionaries", () => validateDictionaries(context, dictionary)),
		vscode.commands.registerCommand("gcode.openUserDictionary", async () => {
			const file = dictionary.globalDictionaryPath();
			await openDictionaryFile(file, "{}");
		}),
		vscode.commands.registerCommand("gcode.openWorkspaceDictionary", async () => {
			const ws = vscode.workspace.workspaceFolders?.[0];
			if (!ws) {
				vscode.window.showWarningMessage("G-Code Companion: No workspace folder open.");
				return;
			}
			const file = dictionary.workspaceDictionaryPath();
			await openDictionaryFile(file, "{}");
		}),
		vscode.commands.registerCommand("gcode.selectFileProfile", () => showProfilePicker(dictionary, "file")),
		vscode.commands.registerCommand("gcode.newManufacturerProfile", () => createManufacturerProfile(dictionary)),
		vscode.commands.registerCommand("gcode.newMachineProfile", () => createMachineProfile(dictionary)),
		vscode.commands.registerCommand("gcode.submitProfilePR", () => pickCustomProfileAndSubmit(dictionary)),
		vscode.commands.registerCommand("gcode.formatDocument", () =>
			vscode.commands.executeCommand("editor.action.formatDocument"),
		),
		vscode.commands.registerCommand("gcode.quietEditor", () => disableEditorNoise()),
		vscode.commands.registerCommand("gcode.addLineNumbers", () => addLineNumbers()),
		vscode.commands.registerCommand("gcode.removeLineNumbers", () => removeLineNumbers()),
		vscode.commands.registerCommand("gcode.applyProgramMarkers", () => applyProgramMarkers(dictionary)),
		vscode.commands.registerCommand("gcode.recalculateChecksums", () => recalculateChecksums()),
		vscode.commands.registerCommand(
			"gcode.openDictionaryLocation",
			async (args: { file?: string; line?: number } | { file?: string; line?: number }[]) => {
				const loc = Array.isArray(args) ? args[0] : args;
				if (!loc?.file || !fs.existsSync(loc.file)) {
					return;
				}
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(loc.file));
				const editor = await vscode.window.showTextDocument(doc);
				if (typeof loc.line === "number" && loc.line > 0) {
					const pos = new vscode.Position(loc.line - 1, 0);
					editor.selection = new vscode.Selection(pos, pos);
					editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
				}
			},
		),
		vscode.commands.registerCommand("gcode.showProgramState", () => {
			const at = modalStatusBar.activeState();
			if (!at) {
				vscode.window.showInformationMessage(
					"G-Code Companion: Open a G-code file to see the program state at the cursor.",
				);
				return;
			}
			const channel = getOutputChannel();
			channel.clear();
			channel.appendLine(`G-code program state — line ${at.line + 1}`);
			channel.appendLine(
				"Best-effort interpretation — subprograms are not followed and macro expressions are not evaluated.",
			);
			const doc = vscode.window.activeTextEditor?.document;
			const filters = programStateFilters(dictionary, doc);
			channel.appendLine("");
			for (const row of visibleStateStats(at.state, filters)) {
				channel.appendLine(`${row.label}: ${row.text}`);
			}
			channel.show(true);
		}),
		vscode.commands.registerCommand("gcode.openUserProfilesFolder", () =>
			revealFolder(dictionary.globalProfileRoot()),
		),
		vscode.commands.registerCommand("gcode.openWorkspaceProfilesFolder", () => {
			if (!vscode.workspace.workspaceFolders?.[0]) {
				vscode.window.showWarningMessage("G-Code Companion: No workspace folder open.");
				return;
			}
			return revealFolder(dictionary.workspaceProfileRoot());
		}),
	);
}

/** Extension teardown — all disposables are already on `context.subscriptions`. */
export function deactivate(): void {}

/**
 * Creates a missing dictionary file with `defaultContent`, then opens it.
 *
 * @param file absolute file path
 * @param defaultContent content written when the file doesn't exist
 */
async function openDictionaryFile(file: string, defaultContent: string): Promise<void> {
	if (!fs.existsSync(file)) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, defaultContent + "\n", "utf8");
	}
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
	await vscode.window.showTextDocument(doc);
}

/**
 * Creates `dir` if needed and opens it in the OS file explorer.
 *
 * @param dir directory to reveal
 */
function revealFolder(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
	void vscode.env.openExternal(vscode.Uri.file(dir));
}

/**
 * Lets the user pick which of a profile's JSON files to open in the
 * editor (multi-select). Files open as permanent tabs — preview mode
 * would replace each previously opened file.
 */
async function openProfileFiles(dictionary: DictionaryService, ref: ProfileRef): Promise<void> {
	const dir = dictionary.profileDir(ref);
	if (!dir) {
		vscode.window.showInformationMessage("G-Code Companion: profile directory not found.");
		return;
	}
	const files = fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".json"))
		.sort();
	if (files.length === 0) {
		vscode.window.showInformationMessage("G-Code Companion: no JSON files in this profile folder.");
		return;
	}
	let selected = files;
	if (files.length > 1) {
		interface Item {
			label: string;
		}
		const pick = vscode.window.createQuickPick<Item>();
		pick.items = files.map((f) => ({ label: f }));
		pick.canSelectMany = true;
		pick.placeholder = "Select the profile files to edit";
		pick.title = "Edit profile files";
		const picked = await new Promise<Item[]>((resolve) => {
			pick.onDidAccept(() => resolve([...pick.selectedItems]));
			pick.onDidHide(() => resolve([]));
			pick.show();
		});
		pick.dispose();
		if (picked.length === 0) {
			return;
		}
		selected = picked.map((p) => p.label);
	}
	for (const f of selected) {
		const doc = await vscode.workspace.openTextDocument(path.join(dir, f));
		await vscode.window.showTextDocument(doc, { preview: false });
	}
}
