/**
 * GitHub pull-request submission for custom profiles: authenticates via
 * VS Code's GitHub provider, forks/branches/uploads through the REST API
 * and opens the PR. See {@linkcode submitProfileRef} for the UI flow.
 */
import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ProfileRef } from "../dictionary/types";

/** Upstream repository profiles are submitted to. */
const OWNER = "Olevenbaum";
const REPO = "GCode-Companion";
/** GitHub REST API base URL. */
const API = "https://api.github.com";
/** ProfileRef kind -> dictionaries/ subdirectory name. */
const KIND_DIRS = { manufacturer: "manufacturers", machine: "machines" } as const;

/** A custom profile folder that can be submitted upstream as a pull request. */
export interface ProfileToSubmit {
	kind: "manufacturer" | "machine";
	id: string;
	label: string;
	/** official display name for the PR; also written into the meta file's "label" when set */
	displayName?: string;
	/** documentation sources declared by the profile, included in the PR body */
	sources?: string[];
	/** local directory containing the profile files */
	dir: string;
}

/** Minimal shape of a GitHub repository needed by the submission flow. */
interface GhRepo {
	/** "owner/name" */
	full_name: string;
	/** default branch PRs target */
	default_branch: string;
	/** caller's permission level on the repo */
	permissions?: { push?: boolean };
}

/** Minimal shape of the authenticated GitHub user. */
interface GhUser {
	/** user login */
	login: string;
}

/**
 * Calls the GitHub REST API with the user's token.
 *
 * @param token OAuth access token
 * @param method HTTP method
 * @param apiPath path appended to {@linkcode API}
 * @param body optional JSON request body
 * @returns parsed JSON response; undefined on 404
 */
async function api<T>(token: string, method: string, apiPath: string, body?: unknown): Promise<T> {
	const res = await fetch(`${API}${apiPath}`, {
		method,
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			"User-Agent": "gcode-companion",
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (res.status === 404) {
		return undefined as T;
	}
	if (!res.ok) {
		const text = await res.text();
		throw new Error(`GitHub API ${method} ${apiPath} failed (${res.status}): ${text.slice(0, 300)}`);
	}
	return (await res.json()) as T;
}

/**
 * Recursively lists files under `dir` as `/`-separated relative paths.
 *
 * @param dir directory to scan
 * @param base root the relative paths are computed against
 * @returns relative file paths
 */
function listFiles(dir: string, base: string = dir): string[] {
	const out: string[] = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...listFiles(full, base));
		} else if (entry.isFile()) {
			out.push(path.relative(base, full).split(path.sep).join("/"));
		}
	}
	return out;
}

/** Waits until the user's fork of the repo exists and is pushable. */
async function ensureFork(token: string, login: string): Promise<GhRepo> {
	const existing = await api<GhRepo>(token, "GET", `/repos/${login}/${REPO}`);
	if (existing) {
		return existing;
	}
	await api(token, "POST", `/repos/${OWNER}/${REPO}/forks`);
	for (let i = 0; i < 20; i++) {
		await new Promise((r) => setTimeout(r, 3000));
		const fork = await api<GhRepo>(token, "GET", `/repos/${login}/${REPO}`);
		if (fork) {
			return fork;
		}
	}
	throw new Error(`Timed out waiting for your fork of ${OWNER}/${REPO} to be created.`);
}

/**
 * Creates `branch` on `repo` from `baseBranch`; reuses an existing branch.
 *
 * @param token OAuth access token
 * @param repo "owner/name" of the target repo
 * @param baseBranch branch to fork from
 * @param branch new branch name
 */
async function createBranch(token: string, repo: string, baseBranch: string, branch: string): Promise<void> {
	const ref = await api<{ object: { sha: string } }>(token, "GET", `/repos/${repo}/git/ref/heads/${baseBranch}`);
	try {
		await api(token, "POST", `/repos/${repo}/git/refs`, {
			ref: `refs/heads/${branch}`,
			sha: ref.object.sha,
		});
	} catch {}
}

/**
 * Uploads the profile directory to a branch on the user's fork (or the
 * upstream repo when the user has push access) and opens a pull request.
 */
export async function submitProfileAsPR(profile: ProfileToSubmit): Promise<void> {
	const displayName = profile.displayName?.trim() || profile.label;
	try {
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `G-Code Companion: submitting "${displayName}" as pull request…`,
				cancellable: false,
			},
			async (progress) => {
				progress.report({ message: "Requesting GitHub access…" });
				const session = await vscode.authentication.getSession("github", ["repo"], {
					createIfNone: true,
				});
				if (!session) {
					throw new Error("GitHub sign-in was cancelled.");
				}
				const token = session.accessToken;

				progress.report({ message: "Loading repository info…" });
				const me = await api<GhUser>(token, "GET", "/user");
				const upstream = await api<GhRepo>(token, "GET", `/repos/${OWNER}/${REPO}`);
				if (!upstream) {
					throw new Error(`Repository ${OWNER}/${REPO} not found or not accessible.`);
				}
				const baseBranch = upstream.default_branch;

				let targetRepo: string;
				let head: string;
				let forkLogin: string | undefined;
				if (upstream.permissions?.push) {
					targetRepo = `${OWNER}/${REPO}`;
					head = "";
				} else {
					progress.report({ message: `Checking fork for ${me.login}…` });
					const fork = await ensureFork(token, me.login);
					targetRepo = fork.full_name;
					forkLogin = me.login;
				}

				const branch = `add-profile-${profile.id}-${Date.now().toString(36)}`;
				progress.report({ message: "Creating branch…" });
				await createBranch(token, targetRepo, baseBranch, branch);
				head = forkLogin ? `${forkLogin}:${branch}` : branch;

				const files = listFiles(profile.dir);
				const kindDir = KIND_DIRS[profile.kind];
				const folderName = path.basename(profile.dir);
				const metaName = `${profile.kind === "machine" ? "machine" : "manufacturer"}.json`;
				const rename =
					profile.displayName?.trim() && profile.displayName.trim() !== profile.label
						? profile.displayName.trim()
						: undefined;
				const message = `Add ${profile.kind} profile "${displayName}"`;
				for (let i = 0; i < files.length; i++) {
					const rel = files[i];
					progress.report({
						message: `Uploading ${rel} (${i + 1}/${files.length})…`,
					});
					const repoPath = `dictionaries/${kindDir}/${folderName}/${rel}`;
					let content = fs.readFileSync(path.join(profile.dir, rel));
					if (rename && rel === metaName) {
						try {
							const meta = JSON.parse(content.toString("utf8")) as Record<string, unknown>;
							meta.label = rename;
							content = Buffer.from(JSON.stringify(meta, null, "    ") + "\n", "utf8");
						} catch {}
					}
					await api(token, "PUT", `/repos/${targetRepo}/contents/${repoPath}`, {
						message,
						content: content.toString("base64"),
						branch,
					});
				}

				progress.report({ message: "Opening pull request…" });
				const fileList = files.map((f) => `- \`dictionaries/${kindDir}/${folderName}/${f}\``).join("\n");
				const pr = await api<{ html_url: string }>(token, "POST", `/repos/${OWNER}/${REPO}/pulls`, {
					title: `Add ${profile.kind} profile: ${displayName}`,
					head,
					base: baseBranch,
					body: [
						`Adds a new **${profile.kind}** profile, created with G-Code Companion.`,
						"",
						`- **Profile**: ${displayName} (\`${profile.id}\`)`,
						...(profile.sources?.length
							? [`- **Sources**:`, ...profile.sources.map((s) => `  - ${s}`)]
							: []),
						"",
						"### Files",
						fileList,
						"",
						"Please review the code definitions for correctness before merging.",
					].join("\n"),
				});

				void vscode.window
					.showInformationMessage(
						`G-Code Companion: pull request opened: ${pr.html_url}`,
						"Open pull request",
					)
					.then((choice) => {
						if (choice === "Open pull request") {
							void vscode.env.openExternal(vscode.Uri.parse(pr.html_url));
						}
					});
			},
		);
	} catch (e) {
		vscode.window.showErrorMessage(
			`G-Code Companion: could not create pull request: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}

/** Command entry point: pick a custom profile and submit it as a PR. */
export async function pickCustomProfileAndSubmit(service: DictionaryService): Promise<void> {
	interface Item extends vscode.QuickPickItem {
		ref?: ProfileRef;
	}
	const items: Item[] = [];
	for (const m of service.manufacturers()) {
		const ref: ProfileRef = { kind: "manufacturer", id: m.id };
		if (service.customProfileDir(ref)) {
			items.push({
				label: `$(organization) ${m.label}`,
				description: `manufacturer — ${m.id}`,
				ref,
			});
		}
	}
	for (const m of service.machines()) {
		const ref: ProfileRef = { kind: "machine", id: m.id };
		if (service.customProfileDir(ref)) {
			items.push({
				label: `$(symbol-misc) ${m.label}`,
				description: `machine — ${m.id}`,
				ref,
			});
		}
	}
	if (items.length === 0) {
		vscode.window.showInformationMessage(
			"G-Code Companion: no custom profiles found. Create one first with 'New Machine Profile' or 'New Manufacturer Profile'.",
		);
		return;
	}
	const pick = vscode.window.createQuickPick<Item>();
	pick.items = items;
	pick.placeholder = "Which custom profile should be submitted as a pull request?";
	const chosen = await new Promise<Item | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();
	if (!chosen?.ref) {
		return;
	}
	await submitProfileRef(service, chosen.ref);
}

/**
 * Submission flow for an already-known profile ref (e.g. from the profile
 * view's "Submit as PR" button): display-name input, confirmation dialog,
 * then the GitHub upload. Does nothing for profiles without a custom dir.
 */
export async function submitProfileRef(service: DictionaryService, ref: ProfileRef): Promise<void> {
	if (ref.kind === "none" || !ref.id) {
		return;
	}
	const dir = service.customProfileDir(ref);
	if (!dir) {
		vscode.window.showInformationMessage(
			"G-Code Companion: only custom profiles can be submitted — this profile is bundled with the extension.",
		);
		return;
	}
	const kind = ref.kind as "manufacturer" | "machine";
	const currentLabel = service.profileLabel(ref);

	const name = await vscode.window.showInputBox({
		prompt: `Display name for the ${kind} profile in the pull request`,
		value: currentLabel,
		placeHolder: "e.g. HAAS VF-2SSYT",
		ignoreFocusOut: true,
	});
	if (name === undefined) {
		return;
	}

	const confirmed = await vscode.window.showWarningMessage(
		`Submit "${name.trim() || currentLabel}" (${kind} profile) as a pull request to ${OWNER}/${REPO}?\n\n` +
			`This uploads the profile files to your fork and opens a public pull request.`,
		{ modal: true },
		"Submit pull request",
	);
	if (confirmed !== "Submit pull request") {
		return;
	}

	await submitProfileAsPR({
		kind,
		id: ref.id,
		label: currentLabel,
		displayName: name,
		sources: service.profileInfo(ref)?.sources,
		dir,
	});
}
