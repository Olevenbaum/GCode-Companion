import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { applyEdits, modify } from "jsonc-parser";

/** Language-scoped editor settings this extension recommends turning off. */
const QUIET_SETTINGS: Record<string, boolean> = {
	"editor.colorDecorators": false, // "#500" looks like a hex color -> color picker
	"editor.suggest.showWords": false, // word-based suggestions echo the document
};

/**
 * Locates the user's settings.json. VS Code forks keep it under
 * <AppData>/<AppName>/User/settings.json; we check known app dirs and
 * prefer the one that already exists.
 */
function userSettingsPath(): string {
	const appName = vscode.env.appName;
	// "Visual Studio Code" -> "Code", "Visual Studio Code - Insiders" -> "Code - Insiders"
	const appDir = appName.replace(/^Visual Studio\s+/i, "");
	const knownDirs = [
		appDir,
		"Code",
		"Code - Insiders",
		"VSCodium",
		"VSCodium - Insiders",
		"Windsurf",
		"Cursor",
		"Devin",
	];
	const roots =
		process.platform === "win32"
			? [process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming")]
			: process.platform === "darwin"
				? [path.join(os.homedir(), "Library", "Application Support")]
				: [path.join(os.homedir(), ".config")];
	for (const root of roots) {
		for (const dir of knownDirs) {
			const candidate = path.join(root, dir, "User", "settings.json");
			if (fs.existsSync(candidate)) {
				return candidate;
			}
		}
	}
	return path.join(roots[0], knownDirs[0], "User", "settings.json");
}

/**
 * Writes the [gcode] language overrides into the user's settings.json,
 * preserving comments and formatting (jsonc-parser text edits).
 */
export async function disableEditorNoise(): Promise<void> {
	const file = userSettingsPath();
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}";
		const fmt = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
		for (const [key, value] of Object.entries(QUIET_SETTINGS)) {
			const edits = modify(text, ["[gcode]", key], value, fmt);
			text = applyEdits(text, edits);
		}
		fs.writeFileSync(file, text, "utf8");
		const choice = await vscode.window.showInformationMessage(
			`G-Code Companion: disabled color picker and word-based suggestions for G-code files in ${file}. Reload to apply.`,
			"Reload Window",
		);
		if (choice === "Reload Window") {
			await vscode.commands.executeCommand("workbench.action.reloadWindow");
		}
	} catch (e) {
		vscode.window.showErrorMessage(
			`G-Code Companion: could not update settings.json: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}
