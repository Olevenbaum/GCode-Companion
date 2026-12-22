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
 * Locates the user data dir for this VS Code fork. Settings live under
 * <AppData>/<AppName>/User/; named Settings Profiles each get their own
 * settings.json under User/profiles/<id>/settings.json.
 */
function userDir(): string {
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
			const candidate = path.join(root, dir, "User");
			if (
				fs.existsSync(path.join(candidate, "settings.json")) ||
				fs.existsSync(path.join(candidate, "globalStorage"))
			) {
				return candidate;
			}
		}
	}
	return path.join(roots[0], knownDirs[0], "User");
}

/**
 * Returns every settings.json that could be active: the default profile's
 * plus one per named Settings Profile. Extensions can't query which
 * profile is currently selected, so we update all of them — the [gcode]
 * block is inert in profiles that never open G-code files.
 */
function userSettingsPaths(): string[] {
	const dir = userDir();
	const paths = [path.join(dir, "settings.json")];
	const profilesDir = path.join(dir, "profiles");
	if (fs.existsSync(profilesDir)) {
		for (const entry of fs.readdirSync(profilesDir, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			// Skip non-profile dirs like "agents" (globalStorage only). Real
			// profile dirs contain settings.json or extensions.json.
			const sub = path.join(profilesDir, entry.name);
			const isProfile =
				fs.existsSync(path.join(sub, "settings.json")) || fs.existsSync(path.join(sub, "extensions.json"));
			if (isProfile) {
				paths.push(path.join(sub, "settings.json"));
			}
		}
	}
	return paths;
}

/**
 * Writes the [gcode] language overrides into the user's settings.json,
 * preserving comments and formatting (jsonc-parser text edits).
 */
export async function disableEditorNoise(): Promise<void> {
	const files = userSettingsPaths();
	try {
		const fmt = { formattingOptions: { insertSpaces: true, tabSize: 2 } };
		for (const file of files) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			let text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}";
			for (const [key, value] of Object.entries(QUIET_SETTINGS)) {
				const edits = modify(text, ["[gcode]", key], value, fmt);
				text = applyEdits(text, edits);
			}
			fs.writeFileSync(file, text, "utf8");
		}
		const choice = await vscode.window.showInformationMessage(
			files.length > 1
				? `G-Code Companion: disabled color picker and word-based suggestions for G-code files in ${files.length} settings profiles. Reload to apply.`
				: `G-Code Companion: disabled color picker and word-based suggestions for G-code files in ${files[0]}. Reload to apply.`,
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
