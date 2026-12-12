import * as assert from "assert";
import * as vscode from "vscode";

suite("G-Code Companion", () => {
	test("extension activates", async () => {
		const ext = vscode.extensions.getExtension("Olevenbaum.gcode-companion");
		assert.ok(ext, "extension not found");
		await ext.activate();
		assert.ok(ext.isActive, "extension did not activate");
	});

	test("completion suggests G1 for prefix 'G'", async () => {
		const doc = await vscode.workspace.openTextDocument({ content: "G", language: "gcode" });
		await vscode.window.showTextDocument(doc);
		const res = (await vscode.commands.executeCommand(
			"vscode.executeCompletionItemProvider",
			doc.uri,
			new vscode.Position(0, 1),
			undefined,
		)) as vscode.CompletionList | undefined;
		assert.ok(res, "no completion list returned");
		assert.ok(
			res.items.some((i) => i.label === "G1"),
			`expected G1, got: ${res.items.map((i) => i.label).join(", ")}`,
		);
	});

	test("warns on undeclared variable use", async () => {
		const doc = await vscode.workspace.openTextDocument({
			content: "G1 X#500",
			language: "gcode",
		});
		await vscode.window.showTextDocument(doc);
		await new Promise((r) => setTimeout(r, 500));
		const diags = vscode.languages.getDiagnostics(doc.uri);
		assert.ok(
			diags.some((d) => d.message.includes("#500")),
			`expected variable warning, got: ${diags.map((d) => d.message).join(" | ")}`,
		);
	});

	test("applies % program markers for the Fanuc profile", async () => {
		await vscode.workspace
			.getConfiguration("gcode")
			.update("machineProfile", "manufacturer:fanuc", vscode.ConfigurationTarget.Global);
		const doc = await vscode.workspace.openTextDocument({
			content: "G1 X10\nG0 X0",
			language: "gcode",
		});
		await vscode.window.showTextDocument(doc);
		await vscode.commands.executeCommand("gcode.applyProgramMarkers");
		const text = doc.getText();
		assert.ok(text.startsWith("%\n"), `missing start marker:\n${text}`);
		assert.ok(text.trimEnd().endsWith("\n%"), `missing end marker:\n${text}`);
	});
});
