/**
 * Profile selection quick-picks: first the application scope (file /
 * workspace / global), then the profile itself.
 */
import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ProfileRef } from "../dictionary/types";

/** Where a chosen profile applies. */
type PickerTarget = "workspace" | "global" | "file";

/** Scope-picker item carrying its target. */
interface ScopeItem extends vscode.QuickPickItem {
	/** scope this item selects */
	target: PickerTarget;
}

/**
 * First step of profile selection: lets the user choose whether the profile
 * applies to the active file, the whole workspace, or as the global default.
 */
export async function showProfileScopePicker(service: DictionaryService): Promise<void> {
	const doc = vscode.window.activeTextEditor?.document;
	const gcodeDoc = doc?.languageId === "gcode" ? doc : undefined;
	const canFile = !!gcodeDoc && !!vscode.workspace.workspaceFolders?.length;

	const items: ScopeItem[] = [];
	if (canFile) {
		items.push({
			label: "$(file) This file only",
			description: "Overrides the workspace and global profiles for the active G-code file",
			target: "file",
		});
	}
	items.push(
		{
			label: "$(folder) This workspace",
			description: "Applies to all G-code files in this workspace (stored in .vscode/gcode.json)",
			target: "workspace",
		},
		{
			label: "$(globe) Global default",
			description: "Applies to all workspaces without their own override",
			target: "global",
		},
	);

	const pick = vscode.window.createQuickPick<ScopeItem>();
	pick.items = items;
	pick.placeholder = "Choose where this profile should apply";
	pick.title = "G-Code Companion: profile scope";

	const chosen = await new Promise<ScopeItem | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();

	if (chosen) {
		await showProfilePicker(service, chosen.target);
	}
}

/** Profile-picker item: either a concrete {@linkcode ProfileRef} or an "inherit" action. */
interface PickItem extends vscode.QuickPickItem {
	/** profile this item selects, when applicable */
	ref?: ProfileRef;
	/** pseudo-action: clear the override and inherit the parent scope */
	action?: "inherit" | "pick";
}

/** Shows the machine/family picker and stores the choice for the given target. */
export async function showProfilePicker(service: DictionaryService, target: PickerTarget): Promise<void> {
	const items: PickItem[] = [];

	const noneItem: PickItem = {
		label: "$(circle-slash) General codes only",
		description: "No machine or manufacturer specific codes",
		ref: { kind: "none" },
	};

	const doc = vscode.window.activeTextEditor?.document;
	const gcodeDoc = doc?.languageId === "gcode" ? doc : undefined;

	if (target === "file") {
		if (!gcodeDoc || !vscode.workspace.workspaceFolders?.length) {
			vscode.window.showWarningMessage(
				"G-Code Companion: Open a G-code file inside a workspace to set a per-file profile.",
			);
			return;
		}
		const fileRef = service.fileProfileFor(gcodeDoc);
		const wsLabel = service.profileLabel(service.workspaceProfile() ?? service.globalProfile());
		items.push({
			label: "$(arrow-up) Use workspace default",
			description: fileRef ? `Clear override, inherit "${wsLabel}"` : `Currently inherits "${wsLabel}"`,
			action: "inherit",
		});
		items.push({ label: "", kind: vscode.QuickPickItemKind.Separator } as PickItem);
	} else if (target === "workspace" && service.workspaceProfile() !== undefined) {
		const globalLabel = service.profileLabel(service.globalProfile());
		items.push({
			label: "$(arrow-up) Use global default",
			description: `Inherit "${globalLabel}"`,
			action: "inherit",
		});
		items.push({ label: "", kind: vscode.QuickPickItemKind.Separator } as PickItem);
	}

	items.push(noneItem);
	items.push({ label: "Manufacturers", kind: vscode.QuickPickItemKind.Separator } as PickItem);
	for (const m of service.manufacturers()) {
		const ref = { kind: "manufacturer" as const, id: m.id };
		items.push({
			label: `$(organization) ${m.label}`,
			description: service.profileIsCustom(ref)
				? "Manufacturer — custom profile (yours)"
				: "Manufacturer — bundled profile",
			detail: `Loads general codes plus all codes defined for ${m.label}`,
			ref,
		});
	}
	if (service.machines().length > 0) {
		items.push({ label: "Machines", kind: vscode.QuickPickItemKind.Separator } as PickItem);
		const mfrLabel = (id?: string) => service.manufacturers().find((m) => m.id === id)?.label ?? id ?? "";
		for (const m of service.machines()) {
			const ref = { kind: "machine" as const, id: m.id };
			items.push({
				label: `$(device-desktop) ${m.label}`,
				description: service.profileIsCustom(ref)
					? "Machine — custom profile (yours)"
					: "Machine — bundled profile",
				detail: m.manufacturer
					? `Loads general + ${mfrLabel(m.manufacturer)} + machine-specific codes`
					: "Loads general + machine-specific codes",
				ref,
			});
		}
	}
	items.push({ label: "", kind: vscode.QuickPickItemKind.Separator } as PickItem);
	items.push({
		label:
			target === "file"
				? "$(info) About per-file profiles"
				: target === "workspace"
					? "$(info) About profiles"
					: "$(info) Set as global default",
		description:
			target === "file"
				? "Stored in .vscode/gcode.json, follows the file on rename"
				: target === "workspace"
					? "Workspace choice overrides the global default"
					: "Applies to all workspaces without an override",
	});

	const pick = vscode.window.createQuickPick<PickItem>();
	pick.items = items;
	pick.placeholder =
		target === "file"
			? "Choose the machine profile for this file only"
			: target === "workspace"
				? "Choose the machine profile for this workspace"
				: "Choose the default machine profile for all workspaces";
	pick.title =
		target === "file"
			? "G-Code Companion: file profile"
			: target === "workspace"
				? "G-Code Companion: workspace profile"
				: "G-Code Companion: global default profile";

	const chosen = await new Promise<PickItem | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();

	if (!chosen) {
		return;
	}
	if (chosen.action === "inherit") {
		if (target === "file") {
			service.setFileProfile(gcodeDoc!, null);
		} else if (target === "workspace") {
			service.clearWorkspaceProfile();
		}
		return;
	}
	if (!chosen.ref) {
		vscode.window.showInformationMessage(
			"G-Code Companion profiles are hierarchical: a machine profile loads the general codes, " +
				"the codes of its manufacturer/family, and its own machine-specific codes. " +
				(target === "file"
					? "A file profile overrides the workspace and global defaults for that file only."
					: "The workspace choice overrides the global default (gcode.machineProfile)."),
		);
		return;
	}
	if (target === "workspace") {
		service.setWorkspaceProfile(chosen.ref);
	} else if (target === "file") {
		service.setFileProfile(gcodeDoc!, chosen.ref);
	} else {
		await service.setGlobalProfile(chosen.ref);
	}
}
