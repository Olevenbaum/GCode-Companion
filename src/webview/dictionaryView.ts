/**
 * Renders the dictionary browser webview: shared table/letter-group
 * helpers plus the {@linkcode DictionaryView} panel itself. The webview HTML
 * is produced entirely by string templates; interactive state (search,
 * letter/source/group filters) lives in the page's own script.
 */
import * as vscode from "vscode";
import { randomUUID } from "crypto";
import { DictionaryService } from "../dictionary/dictionaryService";
import { CodeEntry } from "../dictionary/types";
import { MODAL_GROUPS } from "../dictionary/modalGroups";
import { mergePanelIntoWebviewGroup } from "./webviewPlacement";

/** Long labels for each {@linkcode CodeEntry.source} shown in filter dropdowns. */
const SOURCE_LABELS: Record<CodeEntry["source"], string> = {
	general: "General (bundled)",
	manufacturer: "Manufacturer / family",
	machine: "Machine specific",
	"user-global": "Your dictionary (global)",
	"user-workspace": "Your dictionary (workspace)",
	inline: "Inline comments in current file",
};

/** Display order of source sections in the "all layers" view. */
const SOURCE_ORDER: CodeEntry["source"][] = [
	"general",
	"manufacturer",
	"machine",
	"user-global",
	"user-workspace",
	"inline",
];

/** Short per-row source tag for the "effective" view. */
const SOURCE_SHORT: Record<CodeEntry["source"], string> = {
	general: "general",
	manufacturer: "manufacturer",
	machine: "machine",
	"user-global": "yours",
	"user-workspace": "yours (ws)",
	inline: "file",
};

/** Preferred letter order for grouped output: G, M, T, then alphabetical. */
const LETTER_ORDER = ["G", "M", "T"];

/** How entries are sorted inside tables: plain code order or modal-group order. */
export type SortMode = "alpha" | "group";

/** Actions the dictionary view's toolbar buttons can trigger. */
export type DictionaryAction = "reload" | "validate" | "edit" | "profile";

/**
 * Natural-alphabetical comparator for code strings ("G1" < "G10").
 *
 * @param a first entry
 * @param b second entry
 * @returns negative/zero/positive comparison result
 */
export function byCode(a: CodeEntry, b: CodeEntry): number {
	return a.code.localeCompare(b.code, undefined, { numeric: true });
}

/** Sort by modal group (undefined last), then alphabetically within a group. */
export function byGroupThenCode(a: CodeEntry, b: CodeEntry): number {
	const ga = a.group ?? 999;
	const gb = b.group ?? 999;
	return ga - gb || byCode(a, b);
}

/**
 * Heading text for a modal group number.
 *
 * @param group modal group id
 * @returns e.g. "Group 02 — Motion"
 */
export function groupHeading(group: number): string {
	const name = MODAL_GROUPS[group];
	return `Group ${String(group).padStart(2, "0")}${name ? ` — ${name}` : ""}`;
}

/**
 * Renders a table of entries. In "group" mode, entries are sorted by modal
 * group and each group gets a collapsible header; entries without a group
 * trail at the end in a plain table.
 */
export function entriesTable(items: CodeEntry[], sort: SortMode, row: (e: CodeEntry) => string): string {
	const sorted = [...items].sort(sort === "group" ? byGroupThenCode : byCode);
	if (sort !== "group") {
		return "<table>" + sorted.map(row).join("") + "</table>";
	}
	let out = "";
	let current: number | undefined;
	let rows: string[] = [];
	const flush = () => {
		if (rows.length === 0) {
			return;
		}
		if (current === undefined) {
			out += "<table>" + rows.join("") + "</table>";
		} else {
			out += `<details class="mg" data-group="${current}" open><summary><h5>${escapeHtml(
				groupHeading(current),
			)}</h5> <span class="count">${rows.length}</span></summary><table>${rows.join("")}</table></details>`;
		}
		rows = [];
	};
	for (const e of sorted) {
		if (e.group !== current) {
			flush();
			current = e.group;
		}
		rows.push(row(e));
	}
	flush();
	return out;
}

/**
 * Leading letter of a code, uppercased.
 *
 * @param code normalized code like "G1" or "M30"
 * @returns single-letter group key
 */
export function letterOf(code: string): string {
	return code.charAt(0).toUpperCase();
}

/** Groups entries by leading letter: G, M, T first, then anything else. */
export function groupByLetter(entries: CodeEntry[]): [string, CodeEntry[]][] {
	const groups = new Map<string, CodeEntry[]>();
	for (const e of entries) {
		const l = letterOf(e.code);
		const list = groups.get(l) ?? [];
		list.push(e);
		groups.set(l, list);
	}
	return [...groups.entries()].sort(([a], [b]) => {
		const ia = LETTER_ORDER.indexOf(a);
		const ib = LETTER_ORDER.indexOf(b);
		if (ia !== -1 || ib !== -1) {
			return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
		}
		return a.localeCompare(b);
	});
}

/**
 * Escapes a string for safe interpolation into HTML.
 *
 * @param s raw text
 * @returns HTML-escaped text
 */
export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/**
 * Minimal inline-markdown renderer for dictionary text: `code`, **bold**,
 * *italic*. Input is HTML-escaped first, so dictionary content cannot inject
 * markup — only the literal patterns below are converted.
 *
 * @param s raw description/parameter text
 * @returns safe HTML fragment
 */
export function mdInline(s: string): string {
	return escapeHtml(s)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
		.replace(/\n/g, "<br>");
}

/**
 * Side-panel webview that browses all dictionary entries across the
 * general/manufacturer/machine/user/inline layers, with search, filters
 * and per-layer sort/grouping controls persisted to settings.
 */
export class DictionaryView {
	private panel: vscode.WebviewPanel | undefined;
	/** Code to scroll to / highlight on the next render (set by revealCode). */
	private revealTarget: string | undefined;

	/**
	 * @param service dictionary service supplying entries and profile info
	 * @param onAction callback invoked when the webview posts an action message
	 */
	constructor(
		private readonly service: DictionaryService,
		private readonly onAction?: (action: DictionaryAction) => void,
	) {}

	/**
	 * Opens the dictionary side panel, or re-renders it when already open.
	 */
	show(): void {
		if (this.panel) {
			this.panel.reveal();
			this.panel.webview.html = this.render();
			return;
		}
		this.panel = vscode.window.createWebviewPanel(
			"gcodeDictionary",
			"G-Code Companion Dictionary",
			vscode.ViewColumn.Beside,
			{ enableScripts: true },
		);
		void mergePanelIntoWebviewGroup(this.panel);
		this.panel.webview.onDidReceiveMessage((msg) => {
			if (msg?.type === "setConfig" && typeof msg.key === "string" && typeof msg.value === "string") {
				void vscode.workspace
					.getConfiguration("gcode")
					.update(`dictionaryView.${msg.key}`, msg.value, vscode.ConfigurationTarget.Workspace)
					.then(() => {
						if (this.panel) {
							this.panel.webview.html = this.render();
						}
					});
			} else if (
				msg?.type === "action" &&
				["reload", "validate", "edit", "profile"].includes(msg.action) &&
				this.onAction
			) {
				this.onAction(msg.action as DictionaryAction);
			}
		});
		this.panel.webview.html = this.render();
		this.panel.onDidDispose(() => {
			this.panel = undefined;
		});
	}

	/**
	 * Opens (or focuses) the dictionary view and scrolls to the entry for
	 * `code`, briefly highlighting its row. The filter bar is reset for the
	 * reveal so the row is guaranteed visible; settings are untouched.
	 */
	revealCode(code: string): void {
		this.revealTarget = code;
		this.show();
	}

	/**
	 * Builds the full webview HTML document: header with profile and
	 * documentation links, filter bar, entry body, footer paths, and the
	 * client-side filter script.
	 *
	 * @returns complete HTML string for `webview.html`
	 */
	private render(): string {
		const { label, ref, overridden } = this.service.activeProfile();
		const entries = this.service.entries();

		const docLink = (s: string) =>
			/^https?:\/\//i.test(s) ? `<a href="${escapeHtml(s)}">${escapeHtml(s)}</a>` : escapeHtml(s);
		const docParts = [
			`General (bundled): <a href="https://github.com/Olevenbaum/GCode-Companion/tree/main/dictionaries/general">dictionaries/general</a>`,
		];
		const activeProfile = ref.kind === "none" ? undefined : this.service.profileInfo(ref);
		const chain: { label: string; sources?: string[] }[] = [];
		if (activeProfile?.kind === "machine" && activeProfile.manufacturer) {
			const mfr = this.service.profileInfo({ kind: "manufacturer", id: activeProfile.manufacturer });
			if (mfr) {
				chain.push(mfr);
			}
		}
		if (activeProfile) {
			chain.push(activeProfile);
		}
		for (const p of chain) {
			if (p.sources?.length) {
				docParts.push(`${escapeHtml(p.label)}: ${p.sources.map(docLink).join(" &middot; ")}`);
			}
		}
		const verifiedBadge = activeProfile?.verified
			? ` <span class="badge" title="Definitions checked against the declared sources">&#10003; verified</span>`
			: "";
		const scope = vscode.workspace
			.getConfiguration("gcode")
			.get<"all" | "effective">("dictionaryView.scope", "all");
		const sort = vscode.workspace.getConfiguration("gcode").get<SortMode>("dictionaryView.sort", "alpha");
		const body = scope === "effective" ? this.renderEffective(entries, sort) : this.renderBySource(entries, sort);
		const shown = scope === "effective" ? new Set(entries.map((e) => e.code)).size : entries.length;

		const globalPath = escapeHtml(this.service.globalDictionaryPath());
		const wsPath = escapeHtml(this.service.workspaceDictionaryPath());
		const globalProfiles = escapeHtml(this.service.globalProfileRoot());
		const wsProfiles = escapeHtml(this.service.workspaceProfileRoot());
		const nonce = randomUUID();
		const reveal = this.revealTarget;
		this.revealTarget = undefined;

		const letters = [...new Set(entries.map((e) => letterOf(e.code)))].sort((a, b) => {
			const ia = LETTER_ORDER.indexOf(a);
			const ib = LETTER_ORDER.indexOf(b);
			if (ia !== -1 || ib !== -1) {
				return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
			}
			return a.localeCompare(b);
		});
		const sourcesPresent = SOURCE_ORDER.filter((s) => entries.some((e) => e.source === s));
		const groupsPresent = [
			...new Set(entries.map((e) => e.group).filter((g): g is number => g !== undefined)),
		].sort((a, b) => a - b);

		const letterOptions = letters.map((l) => `<option value="${l}">${l}</option>`).join("");
		const sourceOptions = sourcesPresent
			.map((s) => `<option value="${s}">${escapeHtml(SOURCE_LABELS[s])}</option>`)
			.join("");
		const groupOptions = groupsPresent
			.map((g) => `<option value="${g}">${escapeHtml(groupHeading(g))}</option>`)
			.join("");

		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
    :root { --gcode-accent: #e8a33d; }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-editor-background); padding: 16px 24px; font-size: 13px; }
    h1 { font-size: 18px; border-bottom: 2px solid color-mix(in srgb, var(--gcode-accent) 55%, transparent); padding-bottom: 6px; }
    h2 { font-size: 15px; margin-top: 24px; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
    h3 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: var(--vscode-descriptionForeground); }
    h4 { font-size: 12px; font-weight: 600; margin: 10px 0 2px; color: var(--gcode-accent); text-transform: uppercase; letter-spacing: .04em; }
    h5 { font-size: 12px; font-weight: 600; margin: 8px 0 2px; color: var(--vscode-foreground); }
    details { margin: 4px 0; }
    details > summary { cursor: pointer; list-style: none; }
    details > summary::-webkit-details-marker { display: none; }
    details > summary::before { content: "\\25B8"; display: inline-block; width: 14px; color: var(--vscode-descriptionForeground); transition: transform .1s; }
    details[open] > summary::before { transform: rotate(90deg); }
    details > summary h2, details > summary h3, details > summary h4, details > summary h5 { display: inline; margin: 0; }
    details.mg { margin: 2px 0; }
    details.mg > summary { padding: 2px 0; }
    details > summary .count { font-weight: 400; opacity: .7; }
    .count { font-weight: 400; opacity: .7; }
    .src { font-size: 10px; opacity: .55; border: 1px solid var(--vscode-panel-border); border-radius: 3px; padding: 0 4px; margin-left: 4px; white-space: nowrap; }
    table { border-collapse: collapse; width: 100%; }
    td { padding: 2px 12px 2px 0; vertical-align: top; }
    td.code { font-family: var(--vscode-editor-font-family); font-weight: 600; white-space: nowrap; color: var(--vscode-symbolIcon-keywordForeground, var(--vscode-foreground)); }
    .params { color: var(--vscode-descriptionForeground); font-size: 12px; margin-top: 2px; }
    .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 8px; }
    .badge { font-size: 11px; font-weight: 600; color: var(--vscode-charts-green, #3fb950);
             border: 1px solid currentColor; border-radius: 8px; padding: 0 6px; vertical-align: middle; }
    code { font-family: var(--vscode-editor-font-family); }
    .filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0 4px; }
    .filters input[type="search"] { flex: 1 1 220px; padding: 4px 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; }
    .filters select { padding: 3px 6px; background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border, transparent); border-radius: 3px; }
    .filters .count { color: var(--vscode-descriptionForeground); font-size: 12px; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 2px; }
    .actions button { padding: 3px 10px;
                      background: var(--vscode-button-secondaryBackground);
                      background: color-mix(in srgb, var(--gcode-accent) 14%, var(--vscode-button-secondaryBackground));
                      color: var(--vscode-button-secondaryForeground);
                      border: 1px solid color-mix(in srgb, var(--gcode-accent) 60%, transparent);
                      border-radius: 3px; cursor: pointer; }
    .actions button:hover { background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground));
                      background: color-mix(in srgb, var(--gcode-accent) 26%, var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground))); }
    tr.entry-row.hidden { display: none; }
    tr.entry-row.reveal td { animation: gcode-reveal 2.5s ease-out; }
    @keyframes gcode-reveal {
        0% { background: var(--vscode-editor-findMatchHighlightBackground); }
        100% { background: transparent; }
    }
</style>
</head>
<body>
<h1>G-Code Companion Dictionary</h1>
<p class="meta">
    Active profile: <strong>${escapeHtml(label)}</strong>${verifiedBadge}${overridden ? " (workspace override)" : ""}
    &middot; ${shown} entries &middot; Reopen this view or run "G-Code Companion: Reload Dictionaries" after editing files.
</p>
<p class="meta">
    Documentation: ${docParts.join("<br>")}
</p>
<div class="actions">
    <button data-action="reload" title="Rescan dictionary files and refresh this view">Reload</button>
    <button data-action="validate" title="Run dictionary validation">Validate</button>
    <button data-action="edit" title="Open the graphical dictionary editor">Edit dictionary</button>
    <button data-action="profile" title="Show only the active profile's own codes">Profile view</button>
</div>
<div class="filters">
    <input id="f-q" type="search" placeholder="Search codes, descriptions, parameters…" aria-label="Search dictionary">
    <select id="f-letter" aria-label="Filter by letter"><option value="">All letters</option>${letterOptions}</select>
    <select id="f-source" aria-label="Filter by source"><option value="">All sources</option>${sourceOptions}</select>
    <select id="f-group" aria-label="Filter by modal group"><option value="">All groups</option>${groupOptions}<option value="none">(no group)</option></select>
    <select id="f-sort" aria-label="Sort order">
        <option value="alpha"${sort === "alpha" ? " selected" : ""}>Sort: alphabetical</option>
        <option value="group"${sort === "group" ? " selected" : ""}>Sort: modal group</option>
    </select>
    <select id="f-scope" aria-label="Scope">
        <option value="all"${scope === "all" ? " selected" : ""}>Show: all layers</option>
        <option value="effective"${scope === "effective" ? " selected" : ""}>Show: effective only</option>
    </select>
    <span class="count" id="f-count"></span>
</div>
${body}
<p class="meta">
    Flat dictionary files: <code>${globalPath}</code> &middot; <code>${wsPath}</code><br>
    Custom profiles: <code>${globalProfiles}</code> ({manufacturers,machines,general}/&lt;id&gt;/) &middot;
    <code>${wsProfiles}</code>
</p>
<script nonce="${nonce}">
(function () {
    var vscode = acquireVsCodeApi();
    var q = document.getElementById('f-q');
    var fl = document.getElementById('f-letter');
    var fs = document.getElementById('f-source');
    var fg = document.getElementById('f-group');
    var fsort = document.getElementById('f-sort');
    var fscope = document.getElementById('f-scope');
    var count = document.getElementById('f-count');
    var rows = Array.prototype.slice.call(document.querySelectorAll('tr.entry-row'));
    var details = Array.prototype.slice.call(document.querySelectorAll('details'));

    function apply() {
        var term = q.value.trim().toLowerCase();
        var letter = fl.value;
        var source = fs.value;
        var group = fg.value;
        var visible = 0;
        for (var i = 0; i < rows.length; i++) {
            var r = rows[i];
            var d = r.dataset;
            var ok = (!term || d.search.indexOf(term) !== -1)
                && (!letter || d.letter === letter)
                && (!source || d.source === source)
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

    function post(key, el) {
        el.addEventListener('change', function () {
            vscode.postMessage({ type: 'setConfig', key: key, value: el.value });
        });
    }
    post('sort', fsort);
    post('scope', fscope);

    var actionBtns = document.querySelectorAll('button[data-action]');
    for (var b = 0; b < actionBtns.length; b++) {
        actionBtns[b].addEventListener('click', function (ev) {
            vscode.postMessage({ type: 'action', action: ev.currentTarget.dataset.action });
        });
    }

    q.addEventListener('input', apply);
    fl.addEventListener('change', apply);
    fs.addEventListener('change', apply);
    fg.addEventListener('change', apply);
    apply();

    var revealCode = ${JSON.stringify(reveal ?? null)};
    if (revealCode) {
        q.value = ''; fl.value = ''; fs.value = ''; fg.value = ''; apply();
        for (var i = 0; i < rows.length; i++) {
            var cell = rows[i].querySelector('td.code');
            if (cell && cell.textContent.trim() === revealCode) {
                rows[i].scrollIntoView({ block: 'center' });
                rows[i].classList.add('reveal');
                setTimeout(function () { rows[i].classList.remove('reveal'); }, 2600);
                break;
            }
        }
    }
})();
</script>
</body>
</html>`;
	}

	/** Current behavior: every layer grouped by source and origin. */
	private renderBySource(entries: CodeEntry[], sort: SortMode): string {
		const bySource = new Map<CodeEntry["source"], CodeEntry[]>();
		for (const e of entries) {
			const list = bySource.get(e.source) ?? [];
			list.push(e);
			bySource.set(e.source, list);
		}

		let body = "";
		for (const source of SOURCE_ORDER) {
			const list = bySource.get(source);
			if (!list || list.length === 0) {
				continue;
			}
			const origins = new Map<string, CodeEntry[]>();
			for (const e of list) {
				const l = origins.get(e.origin) ?? [];
				l.push(e);
				origins.set(e.origin, l);
			}
			body += `<details open><summary><h2>${escapeHtml(SOURCE_LABELS[source])}</h2></summary>`;
			for (const [origin, items] of origins) {
				body += `<details open><summary><h3>${escapeHtml(origin)} <span class="count">${items.length}</span></h3></summary>`;
				body += this.renderLetterGroups(items, sort);
				body += "</details>";
			}
			body += "</details>";
		}
		return body || "<p>No dictionary entries found.</p>";
	}

	/**
	 * "Effective" view: each code once, resolved exactly like lookup() —
	 * the highest-precedence layer wins — in one flat list per letter.
	 */
	private renderEffective(entries: CodeEntry[], sort: SortMode): string {
		const byCode = new Map<string, CodeEntry>();
		for (const e of entries) {
			byCode.set(e.code, e);
		}
		const resolved = [...byCode.values()];
		let body = `<details open><summary><h2>Effective codes <span class="count">${resolved.length}</span></h2></summary>`;
		for (const [letter, items] of groupByLetter(resolved)) {
			body += `<details open><summary><h3>${escapeHtml(letter)} codes <span class="count">${items.length}</span></h3></summary>`;
			body += entriesTable(items, sort, (e) => this.row(e, true));
			body += "</details>";
		}
		body += "</details>";
		return body;
	}

	/** Renders entries grouped into G/M/T letter sections. */
	private renderLetterGroups(entries: CodeEntry[], sort: SortMode): string {
		let out = "";
		for (const [letter, items] of groupByLetter(entries)) {
			out += `<details open><summary><h4>${escapeHtml(letter)} codes</h4></summary>`;
			out += entriesTable(items, sort, (e) => this.row(e));
			out += "</details>";
		}
		return out;
	}

	/**
	 * Renders one entry as a filterable table row.
	 *
	 * @param e entry to render
	 * @param showSource whether to include the short source tag (effective view)
	 * @returns `<tr>` HTML
	 */
	private row(e: CodeEntry, showSource = false): string {
		const paramList = e.parameters ? Object.values(e.parameters).map((p) => p.description) : [];
		const paramDocs = paramList.join(" ");
		const params = e.parameters
			? `<div class="params">${Object.entries(e.parameters)
					.map(([l, d]) => `<b>${escapeHtml(l)}</b>&nbsp;${mdInline(d.description)}`)
					.join(" &nbsp;&middot;&nbsp; ")}</div>`
			: "";
		const src = showSource
			? ` <span class="src" title="${escapeHtml(SOURCE_LABELS[e.source])} — ${escapeHtml(e.origin)}">${SOURCE_SHORT[e.source]}</span>`
			: "";
		const searchBlob = `${e.code} ${e.description} ${paramDocs} ${e.origin}`.toLowerCase();
		return `<tr class="entry-row" data-letter="${letterOf(e.code)}" data-source="${e.source}" data-group="${e.group ?? "none"}" data-search="${escapeHtml(searchBlob)}"><td class="code">${escapeHtml(e.code)}</td><td>${mdInline(e.description)}${src}${params}</td></tr>`;
	}
}
