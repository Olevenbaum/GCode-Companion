import * as vscode from "vscode";
import { randomUUID } from "crypto";
import { DictionaryService } from "../dictionary/dictionaryService";
import { CodeEntry, MachineProfile, ProfileRef } from "../dictionary/types";
import {
	entriesTable,
	escapeHtml,
	groupByLetter,
	groupHeading,
	letterOf,
	mdInline,
	SortMode,
} from "./dictionaryView";

/**
 * Webview panel showing only the codes defined by a single profile —
 * no general codes and no inherited manufacturer layer. Includes the
 * profile's declared documentation source and, for machine profiles, a
 * link to the manufacturer profile's own view.
 */
export class ProfileView {
	private panel: vscode.WebviewPanel | undefined;
	private ref: ProfileRef | undefined;
	private sort: SortMode = "alpha";

	constructor(private readonly service: DictionaryService) {}

	/** Opens (or retargets) the panel to the given profile. */
	show(ref: ProfileRef): void {
		this.ref = ref;
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.Beside);
			this.panel.title = `Profile: ${this.service.profileLabel(ref)}`;
			this.panel.webview.html = this.render();
			return;
		}
		this.panel = vscode.window.createWebviewPanel(
			"gcodeProfile",
			`Profile: ${this.service.profileLabel(ref)}`,
			vscode.ViewColumn.Beside,
			{ enableScripts: true },
		);
		this.panel.webview.onDidReceiveMessage((msg) => {
			if (msg?.type === "openProfile" && msg.ref && typeof msg.ref === "object") {
				const r = msg.ref as ProfileRef;
				if (r.kind === "manufacturer" || r.kind === "machine") {
					this.show(r);
				}
			} else if (msg?.type === "sort" && (msg.value === "alpha" || msg.value === "group")) {
				this.sort = msg.value;
				if (this.panel) {
					this.panel.webview.html = this.render();
				}
			}
		});
		this.panel.webview.html = this.render();
		this.panel.onDidDispose(() => {
			this.panel = undefined;
			this.ref = undefined;
		});
	}

	private render(): string {
		const ref = this.ref;
		if (!ref || ref.kind === "none") {
			return "<!DOCTYPE html><html><body>No profile selected.</body></html>";
		}
		const profile = this.service.profileInfo(ref);
		const label = this.service.profileLabel(ref);
		const entries = this.service.profileEntries(ref);
		const nonce = randomUUID();

		// Group by origin so bundled definitions and user overrides stay distinct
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
		const letterOptions = letters
			.map((l) => `<option value="${l}">${l}</option>`)
			.join("");
		const groupsPresent = [
			...new Set(entries.map((e) => e.group).filter((g): g is number => g !== undefined)),
		].sort((a, b) => a - b);
		const groupOptions = groupsPresent
			.map((g) => `<option value="${g}">${escapeHtml(groupHeading(g))}</option>`)
			.join("");

		const source = profile?.source?.trim();
		const sourceHtml = source
			? /^https?:\/\//i.test(source)
				? `<a href="${escapeHtml(source)}">${escapeHtml(source)}</a>`
				: escapeHtml(source)
			: "<em>none declared</em>";

		// Machine profiles link to their manufacturer profile's view
		let mfrHtml = "";
		if (ref.kind === "machine" && profile?.kind === "machine" && profile.manufacturer) {
			const mfrRef: ProfileRef = { kind: "manufacturer", id: profile.manufacturer };
			const mfrLabel = this.service.profileLabel(mfrRef);
			mfrHtml = `<button id="mfr" data-ref='${escapeHtml(JSON.stringify(mfrRef))}'>Manufacturer: ${escapeHtml(mfrLabel)}</button>`;
		}

		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src https: data:">
<style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-editor-background); padding: 16px 24px; font-size: 13px; }
    h1 { font-size: 18px; }
    h3 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: var(--vscode-descriptionForeground); }
    h4 { font-size: 12px; font-weight: 600; margin: 10px 0 2px; color: var(--vscode-descriptionForeground); text-transform: uppercase; letter-spacing: .04em; }
    details { margin: 4px 0; }
    details > summary { cursor: pointer; list-style: none; }
    details > summary::-webkit-details-marker { display: none; }
    details > summary::before { content: "\\25B8"; display: inline-block; width: 14px; color: var(--vscode-descriptionForeground); transition: transform .1s; }
    details[open] > summary::before { transform: rotate(90deg); }
    details > summary h3, details > summary h4 { display: inline; margin: 0; }
    .count { font-weight: 400; opacity: .7; }
    table { border-collapse: collapse; width: 100%; }
    td { padding: 2px 12px 2px 0; vertical-align: top; }
    td.code { font-family: var(--vscode-editor-font-family); font-weight: 600; white-space: nowrap; color: var(--vscode-symbolIcon-keywordForeground, var(--vscode-foreground)); }
    .params { color: var(--vscode-descriptionForeground); font-size: 12px; margin-top: 2px; }
    .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 8px; }
    code { font-family: var(--vscode-editor-font-family); }
    a { color: var(--vscode-textLink-foreground); }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0 4px; }
    .filters input[type="search"] { flex: 1 1 220px; padding: 4px 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; }
    .filters select { padding: 3px 6px; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 3px; }
    .filters .count { color: var(--vscode-descriptionForeground); font-size: 12px; }
    tr.entry-row.hidden { display: none; }
    button#mfr { margin-top: 6px; padding: 3px 10px; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 3px; cursor: pointer; }
</style>
</head>
<body>
<h1>${escapeHtml(label)}</h1>
<p class="meta">
    ${ref.kind === "machine" ? "Machine profile" : "Manufacturer / family profile"}
    &middot; ${entries.length} code definitions
    &middot; only this profile's own files — general and inherited codes are not shown
</p>
<p class="meta">
    Documentation source: ${sourceHtml}<br>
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
            det.style.display = det.querySelector('tr.entry-row:not(.hidden)') ? '' : 'none';
        }
        count.textContent = visible + ' of ' + rows.length + ' shown';
    }

    fsort.addEventListener('change', function () {
        acquireVsCodeApi().postMessage({ type: 'sort', value: fsort.value });
    });
    var mfr = document.getElementById('mfr');
    if (mfr) {
        mfr.addEventListener('click', function () {
            acquireVsCodeApi().postMessage({ type: 'openProfile', ref: JSON.parse(mfr.dataset.ref) });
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

	private row(e: CodeEntry): string {
		const paramDocs = e.parameters
			? Object.values(e.parameters).map((p) => p.description).join(" ")
			: "";
		const params = e.parameters
			? `<div class="params">${Object.entries(e.parameters)
					.map(([l, d]) => `<b>${escapeHtml(l)}</b>&nbsp;${mdInline(d.description)}`)
					.join(" &nbsp;&middot;&nbsp; ")}</div>`
			: "";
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
			label: `$(organization) ${m.label}`,
			description: `manufacturer — ${m.id}`,
			ref: { kind: "manufacturer", id: m.id },
		});
	}
	for (const m of service.machines()) {
		items.push({
			label: `$(symbol-misc) ${m.label}`,
			description: `machine — ${m.id}${(m as MachineProfile).manufacturer ? ` (${(m as MachineProfile).manufacturer})` : ""}`,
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
