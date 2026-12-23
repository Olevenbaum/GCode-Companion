/**
 * User-override layer helpers: scope picking shared with the profile
 * factory, and materializing a user-writable copy of a bundled profile so
 * edits land in an override layer (submittable upstream, surviving
 * extension updates) instead of the read-only-ish extension install.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "./dictionary/dictionaryService";
import { ProfileRef } from "./dictionary/types";

/** A scope choice in the "where should the profile live" picker. */
export interface ScopeChoice {
	/** display label */
	label: string;
	/** description (usually the target directory) */
	description: string;
	/** resolves the profile root directory for this scope */
	root: () => string;
}

/**
 * Quick-picks where profile files live: global user root or the current
 * workspace root.
 *
 * @param service dictionary service for root paths
 * @returns chosen scope, or undefined when cancelled
 */
export async function pickScope(service: DictionaryService): Promise<ScopeChoice | undefined> {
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
 * Ensures the profile has a user-writable directory for its override
 * layer: returns the existing custom dir when present, or — for bundled
 * profiles without overrides — copies the bundled folder into the chosen
 * user scope so subsequent edits and PR submissions diff against the
 * shipped definitions.
 *
 * @param service dictionary service
 * @param ref profile reference
 * @returns the user profile directory, or undefined when cancelled/unknown
 */
export async function ensureCustomProfileDir(service: DictionaryService, ref: ProfileRef): Promise<string | undefined> {
	const existing = service.customProfileDir(ref);
	if (existing || ref.kind === "none" || !ref.id) {
		return existing;
	}
	const bundled = service.bundledProfileDir(ref);
	if (!bundled) {
		return undefined;
	}
	const scope = await pickScope(service);
	if (!scope) {
		return undefined;
	}
	const kindDir = ref.kind === "manufacturer" ? "manufacturers" : "machines";
	const dir = path.join(scope.root(), kindDir, ref.id);
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		fs.cpSync(bundled, dir, { recursive: true });
	}
	service.rescanAll();
	return dir;
}
