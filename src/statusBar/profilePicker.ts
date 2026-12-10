import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ProfileRef } from "../dictionary/types";

type PickerTarget = "workspace" | "global";

interface PickItem extends vscode.QuickPickItem {
	ref?: ProfileRef;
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

	if (target === "workspace" && service.workspaceProfile() !== undefined) {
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
			description: service.profileIsCustom(ref) ? "Custom manufacturer profile (yours)" : "Manufacturer profile",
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
				description: service.profileIsCustom(ref) ? "Custom machine profile (yours)" : "Machine profile",
				detail: m.manufacturer
					? `Loads general + ${mfrLabel(m.manufacturer)} + machine-specific codes`
					: "Loads general + machine-specific codes",
				ref,
			});
		}
	}
	items.push({ label: "", kind: vscode.QuickPickItemKind.Separator } as PickItem);
	items.push({
		label: target === "workspace" ? "$(info) About profiles" : "$(info) Set as global default",
		description:
			target === "workspace"
				? "Workspace choice overrides the global default"
				: "Applies to all workspaces without an override",
	});

	const pick = vscode.window.createQuickPick<PickItem>();
	pick.items = items;
	pick.placeholder =
		target === "workspace"
			? "Choose the machine profile for this workspace"
			: "Choose the default machine profile for all workspaces";
	pick.title = target === "workspace" ? "G-Code Companion: workspace profile" : "G-Code Companion: global default profile";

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
		service.clearWorkspaceProfile();
		return;
	}
	if (!chosen.ref) {
		vscode.window.showInformationMessage(
			"G-Code Companion profiles are hierarchical: a machine profile loads the general codes, " +
				"the codes of its manufacturer/family, and its own machine-specific codes. " +
				"The workspace choice overrides the global default (gcode.machineProfile).",
		);
		return;
	}
	if (target === "workspace") {
		service.setWorkspaceProfile(chosen.ref);
	} else {
		await service.setGlobalProfile(chosen.ref);
	}
}
