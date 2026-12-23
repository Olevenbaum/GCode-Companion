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
import { ensureCustomProfileDir } from "../profileOverride";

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
	/** bundled profile dir when updating a shipped profile — enables merged-file uploads */
	bundledDir?: string;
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

/**
 * Canonical JSON serialization with sorted object keys — used to detect
 * whether a merged upload file actually differs from its bundled
 * counterpart.
 *
 * @param v value to serialize
 * @returns canonical JSON string
 */
function canonical(v: unknown): string {
	if (Array.isArray(v)) {
		return `[${v.map(canonical).join(",")}]`;
	}
	if (v !== null && typeof v === "object") {
		const keys = Object.keys(v as Record<string, unknown>).sort();
		return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
	}
	return JSON.stringify(v) ?? "undefined";
}

/** Normalizes a meta `source`/`sources` value to a deduplicated string array. */
function sourceList(v: unknown): string[] {
	const arr = Array.isArray(v) ? v : v !== undefined ? [v] : [];
	return [...new Set(arr.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim()))];
}

/**
 * Merges a user meta file over its bundled counterpart for upload:
 * shallow merge with deep-merged `format`, unioned `hiddenStats`/`source`,
 * and `verified` preserved only from the bundled file (user layers cannot
 * self-verify upstream either).
 *
 * @param bundled parsed bundled meta (may be undefined)
 * @param user parsed user meta
 * @returns merged meta object
 */
function mergeMeta(
	bundled: Record<string, unknown> | undefined,
	user: Record<string, unknown>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = { ...(bundled ?? {}), ...user };
	const bFormat = bundled?.format;
	const uFormat = user.format;
	if ((bFormat && typeof bFormat === "object") || (uFormat && typeof uFormat === "object")) {
		merged.format = {
			...(bFormat && typeof bFormat === "object" ? (bFormat as Record<string, unknown>) : {}),
			...(uFormat && typeof uFormat === "object" ? (uFormat as Record<string, unknown>) : {}),
		};
	}
	const hidden = new Set<string>();
	for (const list of [bundled?.hiddenStats, user.hiddenStats]) {
		if (Array.isArray(list)) {
			for (const s of list) {
				if (typeof s === "string") {
					hidden.add(s);
				}
			}
		}
	}
	if (hidden.size > 0) {
		merged.hiddenStats = [...hidden];
	}
	const sources = [...new Set([...sourceList(bundled?.source), ...sourceList(user.source)])];
	if (sources.length > 0) {
		merged.source = sources;
	} else {
		delete merged.source;
	}
	if (bundled?.verified === true) {
		merged.verified = true;
	} else {
		delete merged.verified;
	}
	return merged;
}

/** A file queued for upload to the pull-request branch. */
interface UploadFile {
	/** path relative to the profile dir, `/`-separated */
	rel: string;
	/** file content to PUT */
	content: Buffer;
}

const META_FILE_RE = /^(manufacturer|machine)\.json$/i;

/**
 * Computes the files to upload for a profile submission. For new profiles
 * every file is uploaded verbatim; for updates to a bundled profile each
 * JSON file is merged over its bundled counterpart (per-code for code
 * files, field-wise for meta) and only files whose effective content
 * changed are returned — so the PR contains exactly the user's changes
 * without clobbering bundled definitions the user never touched.
 *
 * @param dir user profile directory
 * @param bundledDir bundled profile directory, undefined for new profiles
 * @returns files to upload with their final content
 */
function planUploads(dir: string, bundledDir: string | undefined): UploadFile[] {
	const out: UploadFile[] = [];
	for (const rel of listFiles(dir)) {
		const userPath = path.join(dir, rel);
		const userContent = fs.readFileSync(userPath);
		const bundledPath = bundledDir ? path.join(bundledDir, rel) : undefined;
		const bundledContent = bundledPath && fs.existsSync(bundledPath) ? fs.readFileSync(bundledPath) : undefined;

		if (!bundledDir || !rel.toLowerCase().endsWith(".json") || bundledContent === undefined) {
			if (bundledContent === undefined || !userContent.equals(bundledContent)) {
				out.push({ rel, content: userContent });
			}
			continue;
		}

		let merged: unknown;
		try {
			const userJson = JSON.parse(userContent.toString("utf8")) as Record<string, unknown>;
			const bundledJson = JSON.parse(bundledContent.toString("utf8")) as Record<string, unknown>;
			merged = META_FILE_RE.test(path.basename(rel))
				? mergeMeta(bundledJson, userJson)
				: { ...bundledJson, ...userJson };
		} catch {
			if (!userContent.equals(bundledContent)) {
				out.push({ rel, content: userContent });
			}
			continue;
		}
		const bundledCanonical = canonical(JSON.parse(bundledContent.toString("utf8")));
		if (canonical(merged) !== bundledCanonical) {
			out.push({ rel, content: Buffer.from(JSON.stringify(merged, null, "    ") + "\n", "utf8") });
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

				const branch = `profile-${profile.kind}-${profile.id
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, "-")
					.replace(/^-+|-+$/g, "")}`;
				progress.report({ message: "Creating branch…" });
				const branchExists = await api<unknown>(token, "GET", `/repos/${targetRepo}/git/ref/heads/${branch}`);
				await createBranch(token, targetRepo, baseBranch, branch);
				head = forkLogin ? `${forkLogin}:${branch}` : branch;

				const kindDir = KIND_DIRS[profile.kind];
				const folderName = path.basename(profile.dir);
				const metaName = `${profile.kind === "machine" ? "machine" : "manufacturer"}.json`;
				const rename =
					profile.displayName?.trim() && profile.displayName.trim() !== profile.label
						? profile.displayName.trim()
						: undefined;
				const uploads = planUploads(profile.dir, profile.bundledDir);
				const message = `Add ${profile.kind} profile "${displayName}"`;
				for (let i = 0; i < uploads.length; i++) {
					const up = uploads[i];
					progress.report({
						message: `Uploading ${up.rel} (${i + 1}/${uploads.length})…`,
					});
					const repoPath = `dictionaries/${kindDir}/${folderName}/${up.rel}`;
					let content = up.content;
					if (rename && up.rel === metaName) {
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
				const fileList = uploads.map((f) => `- \`dictionaries/${kindDir}/${folderName}/${f.rel}\``).join("\n");
				const headOwner = forkLogin ?? OWNER;
				const existing = await api<{ html_url: string }[]>(
					token,
					"GET",
					`/repos/${OWNER}/${REPO}/pulls?head=${encodeURIComponent(`${headOwner}:${branch}`)}&state=open&per_page=1`,
				);
				if (existing?.length) {
					void vscode.window
						.showInformationMessage(
							`G-Code Companion: changes pushed — pull request already exists: ${existing[0].html_url}`,
							"Open pull request",
						)
						.then((choice) => {
							if (choice === "Open pull request") {
								void vscode.env.openExternal(vscode.Uri.parse(existing[0].html_url));
							}
						});
					return;
				}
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
						...(branchExists ? [`- **Branch**: reused existing \`${branch}\``] : []),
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
 * view's "Submit as PR" button): materializes a user override dir for
 * bundled profiles, asks for a display name, confirms, then uploads.
 * Does nothing when no local directory can be resolved.
 */
export async function submitProfileRef(service: DictionaryService, ref: ProfileRef): Promise<void> {
	if (ref.kind === "none" || !ref.id) {
		return;
	}
	const dir = await ensureCustomProfileDir(service, ref);
	if (!dir) {
		vscode.window.showInformationMessage(
			"G-Code Companion: this profile has no local files that could be submitted.",
		);
		return;
	}
	const kind = ref.kind as "manufacturer" | "machine";
	const currentLabel = service.profileLabel(ref);
	const bundledDir = service.bundledProfileDir(ref);

	const pending = planUploads(dir, bundledDir);
	if (bundledDir && pending.length === 0) {
		vscode.window.showInformationMessage(
			`G-Code Companion: no local changes to "${currentLabel}" — nothing to submit.`,
		);
		return;
	}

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
		bundledDir,
	});
}
