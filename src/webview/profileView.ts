import * as vscode from "vscode";
import { randomUUID } from "crypto";
import { DictionaryService } from "../dictionary/dictionaryService";
import { CodeEntry, ProfileRef } from "../dictionary/types";
import { escapeHtml } from "../html";
import {
	WEBVIEW_THEME_VARS,
	entriesTable,
	groupByLetter,
	groupHeading,
	letterOf,
	mdInline,
	paramsHtml,
	SortMode,
} from "./webviewHtml";
import { createPanel } from "./webviewPlacement";

/** Actions the profile view's toolbar buttons can trigger. */
export type ProfileAction = "submit" | "edit" | "export" | "openDir" | "reload" | "validate";

/**
 * Webview panel showing only the codes defined by a single profile —
 * no general codes and no inherited manufacturer layer. Includes the
 * profile's declared documentation sources, a verified badge when the
 * maintainer has checked the definitions, action buttons (submit as PR,
 * edit, export, open folder, reload, validate) and, for machine
 * profiles, a link to the manufacturer profile's own view.
 */
export class ProfileView {
	private panel: vscode.WebviewPanel | undefined;
	private ref: ProfileRef | undefined;
	private sort: SortMode = "alpha";
	/** refs visited via in-view navigation, for the "back" button */
	private backStack: ProfileRef[] = [];

	/**
	 * @param service dictionary service for profile lookups
	 * @param onAction callback invoked when the webview posts an action message
	 */
	constructor(
		private readonly service: DictionaryService,
		private readonly onAction?: (action: ProfileAction, ref: ProfileRef) => void,
	) {}

	/** Opens (or retargets) the panel to the given profile. */
	show(ref: ProfileRef): void {
		this.backStack = [];
		this.open(ref);
	}

	/**
	 * Retargets the panel without clearing navigation history — used by
	 * in-view links (manufacturer button, profile dropdown, back button).
	 */
	private open(ref: ProfileRef): void {
		this.ref = ref;
		if (this.panel) {
			this.panel.reveal();
			this.panel.title = `Profile: ${this.service.profileLabel(ref)}`;
			this.panel.webview.html = this.render();
			return;
		}
		this.panel = createPanel("gcodeProfile", `Profile: ${this.service.profileLabel(ref)}`);
		this.panel.webview.onDidReceiveMessage((msg) => {
			if (msg?.type === "openProfile" && msg.ref && typeof msg.ref === "object") {
				const r = msg.ref as ProfileRef;
				if (r.kind === "manufacturer" || r.kind === "machine") {
					if (this.ref && (this.ref.kind !== r.kind || this.ref.id !== r.id)) {
						this.backStack.push(this.ref);
						if (this.backStack.length > 10) {
							this.backStack.shift();
						}
					}
					this.open(r);
				}
			} else if (msg?.type === "back") {
				const prev = this.backStack.pop();
				if (prev) {
					this.open(prev);
				}
			} else if (msg?.type === "sort" && (msg.value === "alpha" || msg.value === "group")) {
				this.sort = msg.value;
				if (this.panel) {
					this.panel.webview.html = this.render();
				}
			} else if (
				msg?.type === "action" &&
				["submit", "edit", "export", "openDir", "reload", "validate"].includes(msg.action) &&
				this.ref &&
				this.onAction
			) {
				this.onAction(msg.action as ProfileAction, this.ref);
			}
		});
		this.panel.webview.html = this.render();
		this.panel.onDidDispose(() => {
			this.panel = undefined;
			this.ref = undefined;
			this.backStack = [];
		});
	}

	/** Re-renders the panel contents (e.g. after a dictionary reload). */
	refresh(): void {
		if (this.panel && this.ref) {
			this.panel.webview.html = this.render();
		}
	}

	/**
	 * Posts a transient status message to the webview (shown in the
	 * status line under the toolbar, auto-clears after a few seconds).
	 *
	 * @param text status text to display
	 * @param isError render in the error color
	 */
	postStatus(text: string, isError = false): void {
		void this.panel?.webview.postMessage({ type: "status", text, error: isError });
	}

	/**
	 * Builds the full webview HTML for the current {@linkcode ref}: header
	 * with sources/badge, action toolbar, filters, and origin-grouped
	 * entry tables.
	 *
	 * @returns complete HTML string for `webview.html`
	 */
	private render(): string {
		const ref = this.ref;
		if (!ref || ref.kind === "none") {
			return "<!DOCTYPE html><html><body>No profile selected.</body></html>";
		}
		const profile = this.service.profileInfo(ref);
		const label = this.service.profileLabel(ref);
		const entries = this.service.profileEntries(ref);
		const nonce = randomUUID();

		const origins = new Map<string, CodeEntry[]>();
		for (const e of entries) {
			const list = origins.get(e.origin) ?? [];
			list.push(e);
			origins.set(e.origin, list);
		}
		let body = "";
		for (const [origin, items] of origins) {
			body += `<details open><summary><h3>${escapeHtml(origin)} <span class="count">${items.length}</span></h3></summary>`;
			for (const [letter, letterItems] of groupByLetter(items)) {
				body += `<details open><summary><h4>${escapeHtml(letter)} codes</h4></summary>`;
				body += entriesTable(letterItems, this.sort, (e) => this.row(e));
				body += "</details>";
			}
			body += "</details>";
		}
		if (!body) {
			body = "<p>No code definitions in this profile.</p>";
		}

		const letters = [...new Set(entries.map((e) => letterOf(e.code)))].sort();
		const letterOptions = letters.map((l) => `<option value="${l}">${l}</option>`).join("");
		const groupsPresent = [
			...new Set(entries.map((e) => e.group).filter((g): g is number => g !== undefined)),
		].sort((a, b) => a - b);
		const groupOptions = groupsPresent
			.map((g) => `<option value="${g}">${escapeHtml(groupHeading(g))}</option>`)
			.join("");

		const link = (s: string) =>
			/^https?:\/\//i.test(s) ? `<a href="${escapeHtml(s)}">${escapeHtml(s)}</a>` : escapeHtml(s);
		const sourcesHtml = profile?.sources?.length
			? profile.sources.map(link).join("<br>")
			: "<em>none declared</em>";

		let mfrSourcesHtml = "";
		let mfrRef: ProfileRef | undefined;
		if (ref.kind === "machine" && profile?.kind === "machine" && profile.manufacturer) {
			mfrRef = { kind: "manufacturer", id: profile.manufacturer };
			const mfrProfile = this.service.profileInfo(mfrRef);
			if (mfrProfile?.sources?.length) {
				mfrSourcesHtml = `<br>Manufacturer sources:<br>${mfrProfile.sources.map(link).join("<br>")}`;
			}
		}

		let mfrHtml = "";
		if (mfrRef) {
			const mfrLabel = this.service.profileLabel(mfrRef);
			mfrHtml = `<button id="mfr" data-ref='${escapeHtml(JSON.stringify(mfrRef))}'>Manufacturer: ${escapeHtml(mfrLabel)}</button>`;
		}

		const backRef = this.backStack[this.backStack.length - 1];
		const backHtml = backRef
			? `<button id="back" title="Return to the previously viewed profile">&larr; ${escapeHtml(this.service.profileLabel(backRef))}</button>`
			: "";

		const currentValue = `${ref.kind}:${ref.id ?? ""}`;
		const profileOptions = (
			kind: "manufacturer" | "machine",
			profiles: { id: string; label: string; verified?: boolean }[],
		) =>
			profiles
				.map(
					(p) =>
						`<option value="${kind}:${escapeHtml(p.id)}"${`${kind}:${p.id}` === currentValue ? " selected" : ""}>${escapeHtml(p.label)}${p.verified ? " ✓" : ""}</option>`,
				)
				.join("");
		const switcherHtml = `<div class="profilebar"><label for="f-profile">Profile</label><select id="f-profile" aria-label="Switch profile">
    <optgroup label="Manufacturers">${profileOptions("manufacturer", this.service.manufacturers())}</optgroup>
    <optgroup label="Machines">${profileOptions("machine", this.service.machines())}</optgroup>
</select></div>`;

		const verifiedBadge = profile?.verified
			? ` <span class="badge" title="Definitions checked against the declared sources">&#10003; verified</span>`
			: "";
		const actions = [
			`<button data-action="submit" title="Upload this profile's local changes and open a pull request">Submit as PR</button>`,
			`<button data-action="edit" title="Open this profile's JSON files in the editor">Edit files</button>`,
			`<button data-action="export" title="Copy this profile's folder to a location you choose">Export</button>`,
			`<button data-action="openDir" title="Reveal the profile folder in the file explorer">Open folder</button>`,
			`<button data-action="reload" title="Rescan dictionary files and refresh this view">Reload</button>`,
			`<button data-action="validate" title="Run dictionary validation">Validate</button>`,
		].join("");

		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src https: data:">
<style>
    :root {${WEBVIEW_THEME_VARS}
    }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-editor-background); padding: 16px 24px; font-size: 13px; }
    h1 { font-size: 18px; border-bottom: 2px solid color-mix(in srgb, var(--gcode-accent) 55%, transparent); padding-bottom: 6px; }
    h3 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: var(--vscode-descriptionForeground); }
    h4 { font-size: 12px; font-weight: 600; margin: 10px 0 2px; color: var(--gcode-accent); text-transform: uppercase; letter-spacing: .04em; }
    details { margin: 4px 0; }
    details > summary { cursor: pointer; list-style: none; }
    details > summary::-webkit-details-marker { display: none; }
    details > summary::before { content: "\\25B8"; display: inline-block; width: 14px; color: var(--gcode-symbol); transition: transform .1s; }
    details[open] > summary::before { transform: rotate(90deg); }
    details > summary h3, details > summary h4 { display: inline; margin: 0; }
    .count { font-weight: 400; color: var(--gcode-symbol); }
    table { border-collapse: collapse; width: 100%; }
    td { padding: 2px 12px 2px 0; vertical-align: top; }
    td.code { font-family: var(--vscode-editor-font-family); font-weight: 600; white-space: nowrap; color: var(--gcode-code); }
    .params { margin-top: 4px; font-size: 12px; }
    .params > summary { color: var(--gcode-symbol); }
    .plabel { font-weight: 600; margin-right: 6px; }
    .pletter { font-family: var(--vscode-editor-font-family); font-size: 11px; color: var(--gcode-param);
               border: 1px solid color-mix(in srgb, var(--gcode-param) 45%, transparent); border-radius: 3px;
               padding: 0 4px; margin-right: 3px; }
    .params-body { margin: 2px 0 4px 18px; }
    .params-table { width: auto; }
    .params-table td { padding: 1px 10px 1px 0; vertical-align: top; }
    .pn { font-family: var(--vscode-editor-font-family); font-weight: 600; color: var(--gcode-param); white-space: nowrap; }
    .pm { color: var(--gcode-symbol); font-size: 11px; }
    .pvariant { margin-top: 6px; }
    .pv-label { color: var(--gcode-symbol); font-size: 11px; text-transform: uppercase; letter-spacing: .04em; margin-bottom: 2px; }
    .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 8px; }
    code { font-family: var(--vscode-editor-font-family); }
    a { color: var(--vscode-textLink-foreground); }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0 4px; }
    .filters input[type="search"] { flex: 1 1 220px; padding: 4px 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; }
    .filters select { padding: 3px 6px; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 3px; }
    .filters .count { color: var(--vscode-descriptionForeground); font-size: 12px; }
    tr.entry-row.hidden { display: none; }
    .badge { font-size: 11px; font-weight: 600; color: var(--vscode-charts-green, #3fb950);
             border: 1px solid currentColor; border-radius: 8px; padding: 0 6px; vertical-align: middle; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 2px; }
    .actions button { padding: 3px 10px;
                      background: var(--vscode-button-secondaryBackground);
                      color: var(--vscode-button-secondaryForeground);
                      border: 1px solid color-mix(in srgb, var(--gcode-accent) 55%, var(--vscode-panel-border));
                      border-radius: 3px; cursor: pointer; }
    .actions button:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground));
                      border-color: var(--gcode-accent); }
    #status { min-height: 1.2em; font-size: 12px; color: var(--vscode-descriptionForeground); margin: 2px 0 6px; }
    #status.error { color: var(--vscode-errorForeground); }
    .profilebar { display: flex; align-items: center; gap: 8px; margin: 6px 0 2px; }
    .profilebar label { font-size: 12px; color: var(--vscode-descriptionForeground); }
    .profilebar select { flex: 0 1 360px; padding: 3px 6px;
                      background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground);
                      border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 3px; }
    button#mfr { margin-top: 6px; padding: 3px 10px;
                 background: var(--vscode-button-secondaryBackground);
                 color: var(--vscode-button-secondaryForeground);
                 border: 1px solid color-mix(in srgb, var(--gcode-accent) 55%, var(--vscode-panel-border));
                 border-radius: 3px; cursor: pointer; }
    button#mfr:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground));
                 border-color: var(--gcode-accent); }
</style>
</head>
<body>
<h1>${escapeHtml(label)}${verifiedBadge}</h1>
<p class="meta">
    ${ref.kind === "machine" ? "Machine profile" : "Manufacturer / family profile"}
    &middot; ${entries.length} code definitions
    &middot; only this profile's own files — general and inherited codes are not shown
</p>
${switcherHtml}
<div class="actions">${backHtml}${actions}</div>
<div id="status" role="status" aria-live="polite"></div>
<p class="meta">
    Documentation sources:<br>
    ${sourcesHtml}${mfrSourcesHtml}<br>
    ${mfrHtml}
</p>
<div class="filters">
    <input id="f-q" type="search" placeholder="Search codes, descriptions, parameters…" aria-label="Search profile codes">
    <select id="f-letter" aria-label="Filter by letter"><option value="">All letters</option>${letterOptions}</select>
    <select id="f-group" aria-label="Filter by modal group"><option value="">All groups</option>${groupOptions}<option value="none">(no group)</option></select>
    <select id="f-sort" aria-label="Sort order">
        <option value="alpha"${this.sort === "alpha" ? " selected" : ""}>Sort: alphabetical</option>
        <option value="group"${this.sort === "group" ? " selected" : ""}>Sort: modal group</option>
    </select>
    <span class="count" id="f-count"></span>
</div>
${body}
<script nonce="${nonce}">
(function () {
    var vscode = acquireVsCodeApi();
    var q = document.getElementById('f-q');
    var fl = document.getElementById('f-letter');
    var fg = document.getElementById('f-group');
    var fsort = document.getElementById('f-sort');
    var count = document.getElementById('f-count');
    var rows = Array.prototype.slice.call(document.querySelectorAll('tr.entry-row'));
    var details = Array.prototype.slice.call(document.querySelectorAll('details'));

    function apply() {
        var term = q.value.trim().toLowerCase();
        var letter = fl.value;
        var group = fg.value;
        var visible = 0;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            var d = r.dataset;
            var ok = (!term || d.search.indexOf(term) !== -1)
                && (!letter || d.letter === letter)
                && (!group || (group === 'none' ? d.group === 'none' : d.group === group));
            r.classList.toggle('hidden', !ok);
            if (ok) { visible++; }
        }
        for (var j = 0; j < details.length; j++) {
            var det = details[j];
            var hasRows = !!det.querySelector('tr.entry-row');
            det.style.display = !hasRows || det.querySelector('tr.entry-row:not(.hidden)') ? '' : 'none';
        }
        count.textContent = visible + ' of ' + rows.length + ' shown';
    }

    fsort.addEventListener('change', function () {
        vscode.postMessage({ type: 'sort', value: fsort.value });
    });
    var mfr = document.getElementById('mfr');
    if (mfr) {
        mfr.addEventListener('click', function () {
            vscode.postMessage({ type: 'openProfile', ref: JSON.parse(mfr.dataset.ref) });
        });
    }
    var backBtn = document.getElementById('back');
    if (backBtn) {
        backBtn.addEventListener('click', function () {
            vscode.postMessage({ type: 'back' });
        });
    }
    var profSel = document.getElementById('f-profile');
    if (profSel) {
        profSel.addEventListener('change', function () {
            var v = profSel.value;
            var sep = v.indexOf(':');
            if (sep > 0) {
                vscode.postMessage({ type: 'openProfile', ref: { kind: v.slice(0, sep), id: v.slice(sep + 1) } });
            }
        });
    }
    var statusEl = document.getElementById('status');
    var statusTimer = null;
    function showStatus(text, isError) {
        statusEl.textContent = text;
        statusEl.classList.toggle('error', !!isError);
        if (statusTimer) { clearTimeout(statusTimer); }
        statusTimer = setTimeout(function () { statusEl.textContent = ''; }, 6000);
    }
    window.addEventListener('message', function (e) {
        var m = e.data;
        if (m && m.type === 'status' && typeof m.text === 'string') {
            showStatus(m.text, !!m.error);
        }
    });

    var actionBtns = document.querySelectorAll('button[data-action]');
    for (var b = 0; b < actionBtns.length; b++) {
        actionBtns[b].addEventListener('click', function (ev) {
            var action = ev.currentTarget.dataset.action;
            showStatus('Working…');
            vscode.postMessage({ type: 'action', action: action });
        });
    }
    q.addEventListener('input', apply);
    fl.addEventListener('change', apply);
    fg.addEventListener('change', apply);
    apply();
})();
</script>
</body>
</html>`;
	}

	/**
	 * Renders one entry as a filterable table row.
	 *
	 * @param e entry to render
	 * @returns `<tr>` HTML
	 */
	private row(e: CodeEntry): string {
		const paramDocs = e.parameters
			? Object.values(e.parameters)
					.map((p) => p.description)
					.join(" ")
			: "";
		const params = paramsHtml(e);
		const searchBlob = `${e.code} ${e.description} ${paramDocs} ${e.origin}`.toLowerCase();
		return `<tr class="entry-row" data-letter="${letterOf(e.code)}" data-group="${e.group ?? "none"}" data-search="${escapeHtml(searchBlob)}"><td class="code">${escapeHtml(e.code)}</td><td>${mdInline(e.description)}${params}</td></tr>`;
	}
}

/** Quick-picks any known profile (bundled or custom) for the profile view. */
export async function pickProfileToView(service: DictionaryService): Promise<ProfileRef | undefined> {
	interface Item extends vscode.QuickPickItem {
		ref?: ProfileRef;
	}
	const items: Item[] = [];
	for (const m of service.manufacturers()) {
		items.push({
			label: `$(organization) ${m.label}${m.verified ? " $(verified)" : ""}`,
			description: `manufacturer — ${m.id}`,
			ref: { kind: "manufacturer", id: m.id },
		});
	}
	for (const m of service.machines()) {
		items.push({
			label: `$(symbol-misc) ${m.label}${m.verified ? " $(verified)" : ""}`,
			description: `machine — ${m.id}${m.manufacturer ? ` (${m.manufacturer})` : ""}`,
			ref: { kind: "machine", id: m.id },
		});
	}
	if (items.length === 0) {
		vscode.window.showInformationMessage("G-Code Companion: no profiles found.");
		return undefined;
	}
	const pick = vscode.window.createQuickPick<Item>();
	pick.items = items;
	pick.placeholder = "Which profile's codes should be shown?";
	const chosen = await new Promise<Item | undefined>((resolve) => {
		pick.onDidAccept(() => resolve(pick.selectedItems[0]));
		pick.onDidHide(() => resolve(undefined));
		pick.show();
	});
	pick.dispose();
	return chosen?.ref;
}
