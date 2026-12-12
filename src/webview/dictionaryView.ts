import * as vscode from "vscode";
import { DictionaryService } from "../dictionary/dictionaryService";
import { CodeEntry } from "../dictionary/types";

const SOURCE_LABELS: Record<CodeEntry["source"], string> = {
	general: "General (bundled)",
	manufacturer: "Manufacturer / family",
	machine: "Machine specific",
	"user-global": "Your dictionary (global)",
	"user-workspace": "Your dictionary (workspace)",
	inline: "Inline comments in current file",
};

const SOURCE_ORDER: CodeEntry["source"][] = [
	"general",
	"manufacturer",
	"machine",
	"user-global",
	"user-workspace",
	"inline",
];

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

// Minimal inline-markdown renderer for dictionary text: `code`, **bold**,
// *italic*. Input is HTML-escaped first, so dictionary content cannot inject
// markup — only the literal patterns below are converted.
function mdInline(s: string): string {
	return escapeHtml(s)
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
		.replace(/\*([^*\n]+)\*/g, "<em>$1</em>")
		.replace(/\n/g, "<br>");
}

export class DictionaryView {
	private panel: vscode.WebviewPanel | undefined;

	constructor(private readonly service: DictionaryService) {}

	show(): void {
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.Beside);
			this.panel.webview.html = this.render();
			return;
		}
		this.panel = vscode.window.createWebviewPanel(
			"gcodeDictionary",
			"G-Code Companion Dictionary",
			vscode.ViewColumn.Beside,
			{ enableScripts: false },
		);
		this.panel.webview.html = this.render();
		this.panel.onDidDispose(() => {
			this.panel = undefined;
		});
	}

	private render(): string {
		const { label, ref, overridden } = this.service.activeProfile();
		const entries = this.service.entries();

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
			// group by origin within the source (e.g. which manufacturer file)
			const origins = new Map<string, CodeEntry[]>();
			for (const e of list) {
				const l = origins.get(e.origin) ?? [];
				l.push(e);
				origins.set(e.origin, l);
			}
			body += `<h2>${escapeHtml(SOURCE_LABELS[source])}</h2>`;
			for (const [origin, items] of origins) {
				body += `<h3>${escapeHtml(origin)} <span class="count">${items.length}</span></h3><table>`;
				for (const e of items.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))) {
					const params = e.parameters
						? `<div class="params">${Object.entries(e.parameters)
								.map(([l, d]) => `<b>${escapeHtml(l)}</b>&nbsp;${mdInline(d)}`)
								.join(" &nbsp;&middot;&nbsp; ")}</div>`
						: "";
					body += `<tr><td class="code">${escapeHtml(e.code)}</td><td>${mdInline(e.description)}${params}</td></tr>`;
				}
				body += "</table>";
			}
		}
		if (!body) {
			body = "<p>No dictionary entries found.</p>";
		}

		const globalPath = escapeHtml(this.service.globalDictionaryPath());
		const wsPath = escapeHtml(this.service.workspaceDictionaryPath());
		const globalProfiles = escapeHtml(this.service.globalProfileRoot());
		const wsProfiles = escapeHtml(this.service.workspaceProfileRoot());

		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-editor-background); padding: 16px 24px; font-size: 13px; }
    h1 { font-size: 18px; }
    h2 { font-size: 15px; margin-top: 24px; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 4px; }
    h3 { font-size: 13px; font-weight: 600; margin: 12px 0 4px; color: var(--vscode-descriptionForeground); }
    .count { font-weight: 400; opacity: .7; }
    table { border-collapse: collapse; width: 100%; }
    td { padding: 2px 12px 2px 0; vertical-align: top; }
    td.code { font-family: var(--vscode-editor-font-family); font-weight: 600; white-space: nowrap; color: var(--vscode-symbolIcon-keywordForeground, var(--vscode-foreground)); }
    .params { color: var(--vscode-descriptionForeground); font-size: 12px; margin-top: 2px; }
    .meta { color: var(--vscode-descriptionForeground); font-size: 12px; margin-bottom: 8px; }
    code { font-family: var(--vscode-editor-font-family); }
</style>
</head>
<body>
<h1>G-Code Companion Dictionary</h1>
<p class="meta">
    Active profile: <strong>${escapeHtml(label)}</strong>${overridden ? " (workspace override)" : ""}
    &middot; ${entries.length} entries &middot; Reopen this view or run "G-Code Companion: Reload Dictionaries" after editing files.
</p>
${body}
<p class="meta">
    Flat dictionary files: <code>${globalPath}</code> &middot; <code>${wsPath}</code><br>
    Custom profiles: <code>${globalProfiles}</code> ({manufacturers,machines,general}/&lt;id&gt;/) &middot;
    <code>${wsProfiles}</code>
</p>
</body>
</html>`;
	}
}
