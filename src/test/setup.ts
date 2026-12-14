/**
 * Stubs the 'vscode' module so pure-logic modules can be unit-tested under
 * plain mocha/node (no VS Code instance needed). Loaded via
 * `mocha --require ./out/test/setup.js` before any test file.
 */
import Module = require("module");

/** Diagnostics captured by the stubbed diagnostic collection, for assertions. */
export const capturedDiagnostics: { uri: unknown; diagnostics: unknown[] }[] = [];

const stub: Record<string, unknown> = {
	Range: class {
		constructor(
			public start: unknown,
			public end: unknown,
		) {}
	},
	Position: class {
		constructor(
			public line: number,
			public character: number,
		) {}
	},
	Diagnostic: class {
		constructor(
			public range: unknown,
			public message: string,
			public severity?: unknown,
		) {}
	},
	DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
	WorkspaceEdit: class {
		replaces: { uri: unknown; range: unknown; text: string }[] = [];
		replace(uri: unknown, range: unknown, text: string) {
			this.replaces.push({ uri, range, text });
		}
	},
	languages: {
		createDiagnosticCollection: () => ({
			set: (uri: unknown, diagnostics: unknown[]) =>
				capturedDiagnostics.push({ uri, diagnostics }),
			delete: () => {},
			clear: () => {},
			dispose: () => {},
		}),
	},
	workspace: {
		getConfiguration: () => ({
			get: (_key: string, def: unknown) => def,
			update: async () => {},
		}),
		onDidOpenTextDocument: () => ({ dispose() {} }),
		onDidChangeTextDocument: () => ({ dispose() {} }),
		onDidCloseTextDocument: () => ({ dispose() {} }),
		onDidChangeConfiguration: () => ({ dispose() {} }),
		textDocuments: [],
	},
	window: {},
	commands: {
		executeCommand: async () => undefined,
		registerCommand: () => ({ dispose() {} }),
	},
	EventEmitter: class {
		event = () => ({ dispose() {} });
		fire() {}
		dispose() {}
	},
};

const originalLoad = (Module as unknown as { _load: Function })._load;
(Module as unknown as { _load: Function })._load = function (
	request: string,
	...rest: unknown[]
) {
	if (request === "vscode") {
		return stub;
	}
	return originalLoad.call(this, request, ...rest);
};
