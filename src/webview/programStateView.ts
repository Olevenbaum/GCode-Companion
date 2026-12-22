/**
 * Renders the "Program State" sidebar webview: active modal codes as
 * clickable chips plus the remaining program stats, refreshed whenever
 * the cursor, document or tracker state changes.
 */
import * as vscode from "vscode";
import { randomUUID } from "crypto";
import { DictionaryService } from "../dictionary/dictionaryService";
import { ModalTrackerCache } from "../semantic/modalTrackers";
import { programStateFilters, visibleStateStats } from "../semantic/modalStatusBar";

/** Payload pushed to the webview whenever the cursor/document state changes. */
interface StateMessage {
	type: "state";
	hasDoc: boolean;
	/** 1-based cursor line */
	line?: number;
	codes?: { code: string; title: string }[];
	stats?: [string, string][];
}

/**
 * "Program State" sidebar view (WebviewView): an upper grid of buttons —
 * one per active modal code, hover shows the dictionary title, click opens
 * the dictionary entry — above a block with the remaining program stats.
 * Shares the ModalTrackerCache with the status bar item.
 */
export class ProgramStateViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	/** true once a real g-code state has been pushed — keeps the view from blanking on editor switches */
	private shownState = false;
	private readonly subscriptions: vscode.Disposable[] = [];

	/**
	 * @param dictionary dictionary service for code lookup and profile filters
	 * @param cache shared modal tracker cache driving state rebuilds
	 * @param onOpenCode callback invoked when a code chip is clicked
	 */
	constructor(
		private readonly dictionary: DictionaryService,
		private readonly cache: ModalTrackerCache,
		private readonly onOpenCode: (code: string) => void,
	) {
		this.subscriptions.push(
			cache.onDidRebuild(() => this.pushState()),
			vscode.window.onDidChangeActiveTextEditor(() => this.pushState()),
			vscode.window.onDidChangeTextEditorSelection(() => this.pushState()),
			vscode.workspace.onDidChangeTextDocument((e) => {
				if (e.document.languageId === "gcode") {
					this.cache.scheduleRebuild(e.document);
				}
			}),
		);
	}

	/**
	 * Called by VS Code when the view becomes visible; wires up the
	 * webview HTML, message handler and initial state push.
	 *
	 * @param view the resolved webview view
	 */
	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true };
		view.webview.html = this.html();
		view.webview.onDidReceiveMessage((msg) => {
			if (msg?.type === "openCode" && typeof msg.code === "string") {
				this.onOpenCode(msg.code);
			}
		});
		view.onDidDispose(() => {
			if (this.view === view) {
				this.view = undefined;
			}
		});
		this.pushState();
	}

	/**
	 * Disposes the VS Code event subscriptions.
	 */
	dispose(): void {
		this.subscriptions.forEach((d) => d.dispose());
	}

	/** Computes the state at the cursor and pushes it to the webview. */
	private pushState(): void {
		const view = this.view;
		if (!view) {
			return;
		}
		const editor = vscode.window.activeTextEditor;
		const doc = editor?.document;
		if (!editor || !doc || doc.languageId !== "gcode") {
			if (!this.shownState) {
				view.webview.postMessage({ type: "state", hasDoc: false } satisfies StateMessage);
			}
			return;
		}
		const tracker = this.cache.trackerFor(doc);
		if (!tracker) {
			if (!this.shownState) {
				view.webview.postMessage({ type: "state", hasDoc: false } satisfies StateMessage);
			}
			return;
		}
		const line = editor.selection.active.line;
		const state = tracker.stateAtLine(line);
		const filters = programStateFilters(this.dictionary, doc);
		const codes = (state.activeCodes ?? [])
			.map((c) => ({ code: c, info: this.dictionary.modalCodeInfo(c, doc) }))
			.filter(({ info }) => filters.showMotionCodes || info?.group !== 1)
			.map(({ code: c }) => ({
				code: c,
				title: this.dictionary.lookup(c, doc)?.description ?? "",
			}));
		const stats = visibleStateStats(state, filters)
			.filter((r) => r.id !== "activeCodes")
			.map((r) => [r.label, r.text] as [string, string]);
		this.shownState = true;
		view.webview.postMessage({
			type: "state",
			hasDoc: true,
			line: line + 1,
			codes,
			stats,
		} satisfies StateMessage);
	}

	/**
	 * Builds the static webview HTML shell (styles + render script);
	 * all dynamic data arrives via `state` messages.
	 *
	 * @returns complete HTML string for `webview.html`
	 */
	private html(): string {
		const nonce = randomUUID();
		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
    :root { --gcode-accent: #e8a33d; }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           padding: 10px 14px; font-size: 12px; background: transparent; }
    #empty { color: var(--vscode-descriptionForeground); padding: 12px 4px; }
    .line-info { color: var(--vscode-descriptionForeground); font-size: 11px; margin-bottom: 2px; }
    h3 { font-size: 10px; font-weight: 600; text-transform: uppercase;
         letter-spacing: .06em; color: var(--gcode-accent);
         margin: 12px 0 6px; }
    #codes { display: grid; grid-template-columns: repeat(auto-fill, minmax(56px, 1fr)); gap: 4px; }
    .chip { font-family: var(--vscode-editor-font-family); font-size: 12px; font-weight: 600;
            padding: 3px 4px;
            border: 1px solid color-mix(in srgb, var(--gcode-accent) 55%, var(--vscode-panel-border));
            border-radius: 4px;
            background: var(--vscode-button-secondaryBackground, var(--vscode-input-background));
            color: var(--vscode-foreground); cursor: pointer; }
    .chip:hover { background: color-mix(in srgb, var(--gcode-accent) 16%, var(--vscode-list-hoverBackground, var(--vscode-input-background))); border-color: var(--gcode-accent); }
    .chip:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    #stats { display: grid; grid-template-columns: auto 1fr; gap: 2px 12px; align-items: baseline; }
    .stat-k { color: var(--vscode-descriptionForeground); }
    .stat-v { font-family: var(--vscode-editor-font-family); }
    .none { color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
<div id="empty">Open a G-code file to see the program state at the cursor.</div>
<div id="content" hidden>
    <div class="line-info" id="lineinfo"></div>
    <h3>Active codes</h3>
    <div id="codes"></div>
    <h3>State</h3>
    <div id="stats"></div>
</div>
<script nonce="${nonce}">
(function () {
    var vscode = acquireVsCodeApi();
    var empty = document.getElementById('empty');
    var content = document.getElementById('content');
    var lineinfo = document.getElementById('lineinfo');
    var codesEl = document.getElementById('codes');
    var statsEl = document.getElementById('stats');

    function render(msg) {
        if (!msg || msg.type !== 'state') { return; }
        if (!msg.hasDoc) {
            empty.hidden = false;
            content.hidden = true;
            return;
        }
        empty.hidden = true;
        content.hidden = false;
        lineinfo.textContent = 'Line ' + msg.line + ' — best-effort interpretation';

        codesEl.innerHTML = '';
        if (!msg.codes || !msg.codes.length) {
            var none = document.createElement('span');
            none.className = 'none';
            none.textContent = 'No modal codes active';
            codesEl.appendChild(none);
        } else {
            msg.codes.forEach(function (c) {
                var b = document.createElement('button');
                b.className = 'chip';
                b.type = 'button';
                b.textContent = c.code;
                b.title = c.title || c.code;
                b.addEventListener('click', function () {
                    vscode.postMessage({ type: 'openCode', code: c.code });
                });
                codesEl.appendChild(b);
            });
        }

        statsEl.innerHTML = '';
        (msg.stats || []).forEach(function (r) {
            var k = document.createElement('div');
            k.className = 'stat-k';
            k.textContent = r[0];
            var v = document.createElement('div');
            v.className = 'stat-v';
            v.textContent = r[1];
            statsEl.appendChild(k);
            statsEl.appendChild(v);
        });
    }

    window.addEventListener('message', function (e) { render(e.data); });
})();
</script>
</body>
</html>`;
	}
}
