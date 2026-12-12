import * as fs from "fs";
import * as path from "path";
import Mocha from "mocha";

/** Collects *.test.js files under a directory, recursively. */
function collectTests(dir: string): string[] {
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.flatMap((e) =>
			e.isDirectory()
				? collectTests(path.join(dir, e.name))
				: e.name.endsWith(".test.js")
					? [path.join(dir, e.name)]
					: [],
		);
}

export function run(): Promise<void> {
	const mocha = new Mocha({ ui: "tdd", timeout: 20000, color: true });
	const testsRoot = __dirname;
	for (const file of collectTests(testsRoot)) {
		mocha.addFile(file);
	}
	return new Promise((resolve, reject) => {
		mocha.run((failures: number) =>
			failures ? reject(new Error(`${failures} test(s) failed`)) : resolve(),
		);
	});
}
