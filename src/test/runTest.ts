import * as path from "path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
	// IDE-hosted shells (Electron apps) leak ELECTRON_RUN_AS_NODE=1, which
	// makes the test VS Code instance run as plain Node and reject all args.
	delete process.env.ELECTRON_RUN_AS_NODE;
	const extensionDevelopmentPath = path.resolve(__dirname, "..", "..");
	const extensionTestsPath = path.resolve(__dirname, "suite", "index");
	await runTests({
		extensionDevelopmentPath,
		extensionTestsPath,
		// VS Code stable by default; set TEST_VERSION=insiders to use Insiders
		version: process.env.TEST_VERSION,
	});
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
