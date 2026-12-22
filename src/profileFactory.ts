/**
 * Interactive "New profile" flows: scaffold a manufacturer or machine
 * profile folder (meta + starter code files) in the chosen scope, then
 * offer to submit it upstream as a pull request.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "./dictionary/dictionaryService";
import { ProfileToSubmit, submitProfileAsPR } from "./github/prSubmit";

/** Starter content for a new profile's g-codes.json / m-codes.json. */
const G_CODES_TEMPLATE = `{
	"G0": "Rapid positioning"
}
`;

/** Starter content for a new profile's m-codes.json. */
const M_CODES_TEMPLATE = `{
	"M3": "Spindle start, clockwise"
}
`;

/** Profile kinds the factory can scaffold. */
type ProfileKind = "manufacturer" | "machine";

/** A scope choice in the "where should the profile live" picker. */
interface ScopeChoice {
	/** display label */
	label: string;
	/** description (usually the target directory) */
	description: string;
	/** resolves the profile root directory for this scope */
	root: () => string;
}

/** Turns a display name into a folder id: "My CNC 3000" -> "my-cnc-3000". */
function slugify(name: string): string {
	return name
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/**
 * Quick-picks where a new profile lives: global user root or the current
 * workspace root.
 *
 * @param service dictionary service for root paths
 * @returns chosen scope, or undefined when cancelled
 */
async function pickScope(service: DictionaryService): Promise<ScopeChoice | undefined> {
	const choices: ScopeChoice[] = [
		{
			label: "$(globe) Global",
			description: service.globalProfileRoot(),
			root: () => service.globalProfileRoot(),
		},
	];
	if (vscode.workspace.workspaceFolders?.length) {
		choices.push({
			label: "$(repo) This workspace",
			description: service.workspaceProfileRoot(),
			root: () => service.workspaceProfileRoot(),
		});
	}
	const pick = vscode.window.createQuickPick<ScopeChoice>();
	pick.items = choices;
	pick.placeholder = "Where should the profile live?";
	const chosen = await new Promise<ScopeChoice | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();
	return chosen;
}

/**
 * Prompts for a non-empty profile name.
 *
 * @param title input box title
 * @param prompt input box prompt
 * @returns trimmed name, or undefined when cancelled
 */
async function askName(title: string, prompt: string): Promise<string | undefined> {
	return vscode.window.showInputBox({
		title,
		prompt,
		ignoreFocusOut: true,
		validateInput: (v) => (v.trim().length === 0 ? "Name must not be empty" : undefined),
	});
}

/**
 * Creates the profile folder with meta + starter files, then offers
 * follow-up actions (submit as PR, edit g-codes.json).
 *
 * @param service dictionary service (unused beyond signature symmetry)
 * @param kind profile kind
 * @param name display name (also used to derive the folder id)
 * @param manufacturerId linked manufacturer id for machine profiles
 * @param scope chosen storage scope
 * @returns the created {@linkcode ProfileToSubmit}, or undefined on failure/cancel
 */
async function scaffold(
	service: DictionaryService,
	kind: ProfileKind,
	name: string,
	manufacturerId: string | undefined,
	scope: ScopeChoice,
): Promise<ProfileToSubmit | undefined> {
	const id = slugify(name);
	if (!id) {
		vscode.window.showWarningMessage(`G-Code Companion: "${name}" does not produce a valid id.`);
		return undefined;
	}
	const kindDir = kind === "manufacturer" ? "manufacturers" : "machines";
	const dir = path.join(scope.root(), kindDir, id);
	if (fs.existsSync(dir)) {
		vscode.window.showWarningMessage(`G-Code Companion: profile "${id}" already exists at ${dir}`);
		return undefined;
	}
	fs.mkdirSync(dir, { recursive: true });

	const meta: Record<string, string> = { id, label: name };
	if (kind === "machine" && manufacturerId) {
		meta.manufacturer = manufacturerId;
	}
	const metaName = kind === "manufacturer" ? "manufacturer.json" : "machine.json";
	fs.writeFileSync(path.join(dir, metaName), JSON.stringify(meta, null, "\t") + "\n", "utf8");
	fs.writeFileSync(path.join(dir, "g-codes.json"), G_CODES_TEMPLATE, "utf8");
	fs.writeFileSync(path.join(dir, "m-codes.json"), M_CODES_TEMPLATE, "utf8");

	const submit: ProfileToSubmit = { kind, id, label: name, dir };
	const choice = await vscode.window.showInformationMessage(
		`G-Code Companion: created ${kind} profile "${name}" (${id}).`,
		"Edit g-codes.json",
		"Submit as pull request",
	);
	void vscode.env.openExternal(vscode.Uri.file(dir));
	if (choice === "Submit as pull request") {
		await submitProfileAsPR(submit);
	} else if (choice === "Edit g-codes.json") {
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(dir, "g-codes.json")));
		await vscode.window.showTextDocument(doc);
	}
	return submit;
}

/** Interactive flow to create a new manufacturer profile (user or workspace root). */
export async function createManufacturerProfile(service: DictionaryService): Promise<void> {
	const name = await askName(
		"G-Code Companion: New manufacturer profile",
		'Name of the manufacturer / firmware family (e.g. "Acme Controls", "LinuxCNC")',
	);
	if (!name) {
		return;
	}
	const scope = await pickScope(service);
	if (!scope) {
		return;
	}
	await scaffold(service, "manufacturer", name, undefined, scope);
}

/** Interactive flow to create a new machine profile, optionally under a manufacturer. */
export async function createMachineProfile(service: DictionaryService): Promise<void> {
	const manufacturers = service.manufacturers();
	interface Item extends vscode.QuickPickItem {
		id?: string;
		sentinel?: boolean;
	}
	const items: Item[] = manufacturers.map((m) => ({
		label: `$(organization) ${m.label}`,
		description: service.profileIsCustom({ kind: "manufacturer", id: m.id }) ? "custom" : "bundled",
		id: m.id,
	}));
	items.push({
		label: "$(circle-slash) No manufacturer",
		description: "standalone machine profile",
		sentinel: true,
	});
	const pick = vscode.window.createQuickPick<Item>();
	pick.items = items;
	pick.placeholder = "Which manufacturer / family does this machine belong to?";
	const chosen = await new Promise<Item | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();
	if (!chosen) {
		return;
	}
	const manufacturerId = chosen.sentinel ? undefined : chosen.id;

	const name = await askName(
		"G-Code Companion: New machine profile",
		'Name of the machine (e.g. "Acme Mill 2000", "Prusa MINI")',
	);
	if (!name) {
		return;
	}
	const scope = await pickScope(service);
	if (!scope) {
		return;
	}
	await scaffold(service, "machine", name, manufacturerId, scope);
}
