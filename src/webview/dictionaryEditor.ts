import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { DictionaryService } from "../dictionary/dictionaryService";
import { MODAL_GROUPS } from "../dictionary/modalGroups";
import { validateCodeData } from "../dictionary/validate";
import {
	mergeDictionaryFile,
	readDictionaryFile,
	upsertDictionaryEntry,
	writeDictionaryFile,
} from "../dictionary/store";
import { mergePanelIntoWebviewGroup } from "./webviewPlacement";

/**
 * A user-editable dictionary JSON file plus the directory in which new
 * code files may be created.
 */
interface EditableTarget {
	/** absolute file path, used as the message id */
	id: string;
	/** human-readable label shown in the target dropdown */
	label: string;
	/** absolute file path on disk */
	file: string;
	/** directory in which new code files may be created, if any */
	profileDir?: string;
}

/**
 * Graphical editor for user dictionaries and profile code files.
 * Communicates with the extension host via postMessage; all file access
 * and validation happens host-side.
 */
export class DictionaryEditorView {
	private panel: vscode.WebviewPanel | undefined;

	/**
	 * @param service dictionary service supplying editable targets
	 */
	constructor(private readonly service: DictionaryService) {}

	/**
	 * Opens the editor side panel, or focuses it when already open.
	 */
	show(): void {
		if (this.panel) {
			this.panel.reveal();
			return;
		}
		this.panel = vscode.window.createWebviewPanel(
			"gcodeDictionaryEditor",
			"G-Code Dictionary Editor",
			vscode.ViewColumn.Beside,
			{ enableScripts: true },
		);
		void mergePanelIntoWebviewGroup(this.panel);
		const nonce = randomUUID();
		this.panel.webview.html = this.render(nonce);
		this.panel.webview.onDidReceiveMessage((msg) => void this.onMessage(msg));
		this.panel.onDidDispose(() => {
			this.panel = undefined;
		});
	}

	/**
	 * Editable targets enriched with the directory new code files may be
	 * created in: profile dirs and general dirs under the user roots.
	 *
	 * @returns targets with optional `profileDir`
	 */
	private targets(): (EditableTarget & { profileDir?: string })[] {
		const out: (EditableTarget & { profileDir?: string })[] = [];
		const profileRoots = [this.service.globalProfileRoot(), this.service.workspaceProfileRoot()];
		for (const t of this.service.editableTargets()) {
			const dir = path.dirname(t.file);
			const base = path.basename(dir).toLowerCase();
			const parent = path.basename(path.dirname(dir)).toLowerCase();
			const isProfileDir = ["manufacturers", "machines"].includes(parent) || base === "general";
			const underRoot = profileRoots.some((r) => dir === r || dir.startsWith(r + path.sep));
			out.push({
				id: t.id,
				label: t.label,
				file: t.file,
				profileDir: isProfileDir && underRoot ? dir : undefined,
			});
		}
		return out;
	}

	/**
	 * Routes a message posted by the webview to the matching handler.
	 *
	 * @param msg raw message object from `onDidReceiveMessage`
	 */
	private async onMessage(msg: any): Promise<void> {
		if (!msg || typeof msg !== "object") {
			return;
		}
		switch (msg.type) {
			case "init":
				this.post({ type: "targets", targets: this.targets() });
				break;
			case "select":
				this.postEntries(String(msg.id ?? ""));
				break;
			case "save":
				await this.saveEntry(msg);
				break;
			case "delete":
				await this.deleteEntry(msg);
				break;
			case "newFile":
				await this.newFile(msg);
				break;
			case "export":
				await this.exportTarget(String(msg.id ?? ""));
				break;
			case "import":
				await this.importTarget(String(msg.id ?? ""));
				break;
			case "refresh":
				this.post({ type: "targets", targets: this.targets() });
				break;
		}
	}

	/**
	 * Posts a message to the webview, tolerating a disposed panel.
	 *
	 * @param msg payload to send
	 */
	private post(msg: unknown): void {
		void this.panel?.webview.postMessage(msg);
	}

	/**
	 * Finds an editable target by its file-path id.
	 *
	 * @param id target id from a webview message
	 * @returns the target, or undefined
	 */
	private targetById(id: string): EditableTarget | undefined {
		return this.targets().find((t) => t.id === id);
	}

	/**
	 * Reads a target file and posts its entries to the webview.
	 *
	 * @param id target id
	 */
	private postEntries(id: string): void {
		const target = this.targetById(id);
		if (!target) {
			this.post({ type: "entries", id, entries: [] });
			return;
		}
		const raw = readDictionaryFile(target.file);
		const entries = Object.entries(raw).map(([code, value]) => ({ code, value }));
		this.post({ type: "entries", id, entries, file: target.file });
	}

	/**
	 * Validates and upserts a single entry, then rescans and reposts.
	 *
	 * @param msg `{target, code, value}` save message
	 */
	private async saveEntry(msg: any): Promise<void> {
		const target = this.targetById(String(msg.target ?? ""));
		const code = String(msg.code ?? "").trim();
		if (!target || !code) {
			this.post({ type: "result", ok: false, message: "No target or empty code." });
			return;
		}
		const value = msg.value;
		const errors = validateCodeData({ [code]: value });
		if (errors.length > 0) {
			this.post({ type: "result", ok: false, message: errors.join("\n") });
			return;
		}
		try {
			upsertDictionaryEntry(target.file, code, value);
			this.service.rescanAll();
			this.post({ type: "result", ok: true, message: `Saved ${code}.` });
			this.postEntries(target.id);
		} catch (e) {
			this.post({ type: "result", ok: false, message: `Write failed: ${e}` });
		}
	}

	/**
	 * Confirms, then removes an entry and refreshes the webview list.
	 *
	 * @param msg `{target, code}` delete message
	 */
	private async deleteEntry(msg: any): Promise<void> {
		const target = this.targetById(String(msg.target ?? ""));
		const code = String(msg.code ?? "").trim();
		if (!target || !code) {
			return;
		}
		const confirm = await vscode.window.showWarningMessage(
			`Delete ${code} from ${path.basename(target.file)}?`,
			{ modal: true },
			"Delete",
		);
		if (confirm !== "Delete") {
			return;
		}
		upsertDictionaryEntry(target.file, code, null);
		this.service.rescanAll();
		this.post({ type: "result", ok: true, message: `Deleted ${code}.` });
		this.postEntries(target.id);
	}

	/**
	 * Creates a new empty JSON code file inside the target's profile dir.
	 *
	 * @param msg `{target, name}` new-file message
	 */
	private async newFile(msg: any): Promise<void> {
		const target = this.targetById(String(msg.target ?? ""));
		const name = String(msg.name ?? "").trim();
		if (!target?.profileDir) {
			this.post({ type: "result", ok: false, message: "New files can only be created inside profile folders." });
			return;
		}
		const fileName = name.toLowerCase().endsWith(".json") ? name : `${name}.json`;
		if (
			!/^[\w.-]+\.json$/i.test(fileName) ||
			["manufacturer.json", "machine.json"].includes(fileName.toLowerCase())
		) {
			this.post({ type: "result", ok: false, message: "Invalid file name." });
			return;
		}
		const file = path.join(target.profileDir, fileName);
		if (fs.existsSync(file)) {
			this.post({ type: "result", ok: false, message: `${fileName} already exists.` });
			return;
		}
		writeDictionaryFile(file, {});
		this.service.rescanAll();
		this.post({ type: "result", ok: true, message: `Created ${fileName}.` });
		this.post({ type: "targets", targets: this.targets() });
	}

	/**
	 * Copies a target file to a user-chosen location.
	 *
	 * @param id target id
	 */
	private async exportTarget(id: string): Promise<void> {
		const target = this.targetById(id);
		if (!target) {
			return;
		}
		const uri = await vscode.window.showSaveDialog({
			saveLabel: "Export Dictionary",
			defaultUri: vscode.Uri.file(path.basename(target.file)),
			filters: { JSON: ["json"] },
		});
		if (!uri) {
			return;
		}
		fs.copyFileSync(target.file, uri.fsPath);
		this.post({ type: "result", ok: true, message: `Exported to ${uri.fsPath}` });
	}

	/**
	 * Imports a JSON file into a target, after validation, with a
	 * merge-or-replace choice.
	 *
	 * @param id target id
	 */
	private async importTarget(id: string): Promise<void> {
		const target = this.targetById(id);
		if (!target) {
			return;
		}
		const uris = await vscode.window.showOpenDialog({
			canSelectMany: false,
			filters: { JSON: ["json"] },
		});
		if (!uris?.length) {
			return;
		}
		const imported = readDictionaryFile(uris[0].fsPath);
		if (Object.keys(imported).length === 0) {
			this.post({ type: "result", ok: false, message: "No valid entries found in the selected file." });
			return;
		}
		const errors = validateCodeData(imported);
		if (errors.length > 0) {
			this.post({
				type: "result",
				ok: false,
				message: `Import file has problems:\n${errors.slice(0, 10).join("\n")}`,
			});
			return;
		}
		const mode = await vscode.window.showQuickPick(
			[
				{ label: "Merge", description: "Add imported entries; imported keys win on conflicts" },
				{ label: "Replace", description: "Overwrite the whole file with the imported content" },
			],
			{ placeHolder: `Import ${Object.keys(imported).length} entries into ${path.basename(target.file)}?` },
		);
		if (!mode) {
			return;
		}
		if (mode.label === "Merge") {
			const n = mergeDictionaryFile(target.file, imported);
			this.post({ type: "result", ok: true, message: `Merged ${n} entries.` });
		} else {
			writeDictionaryFile(target.file, imported);
			this.post({
				type: "result",
				ok: true,
				message: `Replaced file with ${Object.keys(imported).length} entries.`,
			});
		}
		this.service.rescanAll();
		this.postEntries(target.id);
	}

	/**
	 * Builds the editor webview HTML: target picker, entry table, edit
	 * form and the client-side script that talks to {@linkcode onMessage}.
	 *
	 * @param nonce CSP nonce for the inline script
	 * @returns complete HTML string for `webview.html`
	 */
	private render(nonce: string): string {
		const groups = Object.entries(MODAL_GROUPS)
			.map(([n, name]) => ({ n: Number(n), name }))
			.sort((a, b) => a.n - b.n);
		return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>
    :root { --gcode-accent: #e8a33d; }
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-editor-background); padding: 16px 20px; font-size: 13px; }
    h1 { font-size: 16px; border-bottom: 2px solid color-mix(in srgb, var(--gcode-accent) 55%, transparent); padding-bottom: 6px; }
    .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0; }
    select, input, textarea, button {
        font-family: var(--vscode-font-family); font-size: 12px;
        background: var(--vscode-input-background); color: var(--vscode-input-foreground);
        border: 1px solid var(--vscode-input-border, transparent); border-radius: 3px; padding: 4px 6px;
    }
    button { background: var(--vscode-button-background); color: var(--vscode-button-foreground);
             border: 1px solid color-mix(in srgb, var(--gcode-accent) 55%, transparent); cursor: pointer; }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
                       border: 1px solid color-mix(in srgb, var(--gcode-accent) 45%, transparent); }
    button:hover { opacity: .9; background: color-mix(in srgb, var(--gcode-accent) 16%, var(--vscode-button-background)); }
    button.secondary:hover { background: color-mix(in srgb, var(--gcode-accent) 16%, var(--vscode-button-secondaryBackground)); }
    table { border-collapse: collapse; width: 100%; }
    td { padding: 2px 10px 2px 0; vertical-align: top; }
    td.code { font-family: var(--vscode-editor-font-family); font-weight: 600; white-space: nowrap; }
    tr.sel { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
    .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
    #form { border-top: 1px solid var(--vscode-panel-border); margin-top: 12px; padding-top: 12px; display: none; }
    #form .row { display: flex; gap: 8px; margin: 6px 0; align-items: center; }
    #form label { width: 90px; color: var(--vscode-descriptionForeground); flex-shrink: 0; }
    #form input[type="text"], #form textarea { flex: 1; }
    #form textarea { min-height: 34px; resize: vertical; }
    #params .prow { display: flex; gap: 6px; margin: 3px 0; }
    #params input { flex: 1; }
    #result { white-space: pre-wrap; margin: 8px 0; font-size: 12px; }
    #result.err { color: var(--vscode-errorForeground); }
    #result.ok { color: var(--vscode-testing-iconPassed, #73c991); }
    .entries-wrap { max-height: 40vh; overflow-y: auto; }
</style>
</head>
<body>
<h1>G-Code Dictionary Editor</h1>
<div class="bar">
    <select id="target" style="flex:1;min-width:260px"></select>
    <button class="secondary" id="btn-newfile">New File</button>
    <button class="secondary" id="btn-import">Import</button>
    <button class="secondary" id="btn-export">Export</button>
    <button class="secondary" id="btn-refresh">Refresh</button>
</div>
<div class="bar">
    <input id="search" type="search" placeholder="Filter entries…" style="flex:1">
    <span class="muted" id="count"></span>
</div>
<div class="entries-wrap"><table id="entries"></table></div>
<div id="form">
    <div class="row"><label>Code</label><input id="f-code" type="text" placeholder="G1, M104.2…"></div>
    <div class="row"><label>Description</label><textarea id="f-desc"></textarea></div>
    <div class="row"><label>Modal group</label><select id="f-group"><option value="">(none)</option>${groups
		.map((g) => `<option value="${g.n}">${g.n} — ${g.name}</option>`)
		.join("")}</select></div>
    <div class="row"><label>Parameters</label><div id="params" style="flex:1"></div></div>
    <div class="row"><button class="secondary" id="btn-addparam">+ parameter</button></div>
    <div class="row"><label>Variants (JSON)</label><textarea id="f-variants" placeholder='[{"label":"…","parameters":"XYZ","snippet":"X${1} Y${2}"}]' style="font-family:var(--vscode-editor-font-family)"></textarea></div>
    <div class="bar">
        <button id="btn-save">Save</button>
        <button class="secondary" id="btn-delete">Delete</button>
        <button class="secondary" id="btn-clear">New Entry</button>
    </div>
</div>
<div id="result"></div>
<p class="muted">Edits apply to user dictionaries and custom profiles only — bundled dictionaries are managed by the extension. Files are validated before saving.</p>
<script nonce="${nonce}">
(function () {
    var vscode = acquireVsCodeApi();
    var targets = [];
    var currentTarget = null;
    var entries = [];
    var editingCode = null;

    function $(id) { return document.getElementById(id); }
    function post(m) { vscode.postMessage(m); }

    function renderTargets() {
        var sel = $('target');
        sel.innerHTML = '';
        targets.forEach(function (t) {
            var o = document.createElement('option');
            o.value = t.id; o.textContent = t.label;
            sel.appendChild(o);
        });
        if (targets.length && !currentTarget) {
            currentTarget = targets[0].id;
            sel.value = currentTarget;
            post({ type: 'select', id: currentTarget });
        }
    }

    function renderEntries() {
        var tbl = $('entries');
        var term = $('search').value.trim().toLowerCase();
        tbl.innerHTML = '';
        var shown = 0;
        entries.forEach(function (e) {
            var desc = typeof e.value === 'string' ? e.value : (e.value && e.value.description) || '';
            var group = (typeof e.value === 'object' && e.value && e.value.group !== undefined) ? e.value.group : '';
            if (term && (e.code + ' ' + desc).toLowerCase().indexOf(term) === -1) { return; }
            shown++;
            var tr = document.createElement('tr');
            if (e.code === editingCode) { tr.className = 'sel'; }
            tr.innerHTML = '<td class="code"></td><td></td><td class="muted"></td>';
            tr.children[0].textContent = e.code;
            tr.children[1].textContent = desc;
            tr.children[2].textContent = group;
            tr.style.cursor = 'pointer';
            tr.onclick = function () { loadEntry(e); };
            tbl.appendChild(tr);
        });
        $('count').textContent = shown + ' of ' + entries.length;
    }

    function addParamRow(letter, doc) {
        var row = document.createElement('div');
        row.className = 'prow';
        var li = document.createElement('input');
        li.type = 'text'; li.placeholder = 'Letter'; li.value = letter || ''; li.style.flex = '0 0 60px';
        var di = document.createElement('input');
        di.type = 'text'; di.placeholder = 'Documentation'; di.value = doc || '';
        var del = document.createElement('button');
        del.className = 'secondary'; del.textContent = '×'; del.style.flex = '0 0 30px';
        del.onclick = function () { row.remove(); };
        row.appendChild(li); row.appendChild(di); row.appendChild(del);
        $('params').appendChild(row);
    }

    function loadEntry(e) {
        editingCode = e.code;
        var v = e.value;
        $('f-code').value = e.code;
        $('f-desc').value = typeof v === 'string' ? v : (v && v.description) || '';
        $('f-group').value = (typeof v === 'object' && v && v.group !== undefined) ? String(v.group) : '';
        $('f-variants').value = (typeof v === 'object' && v && v.variants) ? JSON.stringify(v.variants, null, 2) : '';
        var p = $('params'); p.innerHTML = '';
        if (typeof v === 'object' && v && v.parameters) {
            Object.keys(v.parameters).forEach(function (k) {
                var pv = v.parameters[k];
                addParamRow(k, typeof pv === 'string' ? pv : (pv && pv.description) || '');
            });
        }
        if (!$('params').children.length) { addParamRow(); }
        $('form').style.display = 'block';
        renderEntries();
    }

    function clearForm() {
        editingCode = null;
        $('f-code').value = ''; $('f-desc').value = ''; $('f-group').value = '';
        $('f-variants').value = '';
        $('params').innerHTML = ''; addParamRow();
        $('form').style.display = 'block';
        renderEntries();
    }

    function buildValue() {
        var desc = $('f-desc').value;
        var obj = {};
        var g = $('f-group').value;
        if (g) { obj.group = parseInt(g, 10); }
        var params = {};
        var rows = $('params').querySelectorAll('.prow');
        for (var i = 0; i < rows.length; i++) {
            var li = rows[i].children[0].value.trim();
            var di = rows[i].children[1].value;
            if (li) { params[li] = di; }
        }
        if (Object.keys(params).length) { obj.parameters = params; }
        var vt = $('f-variants').value.trim();
        if (vt) { obj.variants = JSON.parse(vt); }
        if (!Object.keys(obj).length) { return desc; }
        var out = { description: desc };
        if (obj.group !== undefined) { out.group = obj.group; }
        if (obj.parameters) { out.parameters = obj.parameters; }
        if (obj.variants) { out.variants = obj.variants; }
        return out;
    }

    $('target').onchange = function () {
        currentTarget = this.value;
        editingCode = null;
        $('form').style.display = 'none';
        post({ type: 'select', id: currentTarget });
    };
    $('search').oninput = renderEntries;
    $('btn-addparam').onclick = function () { addParamRow(); };
    $('btn-clear').onclick = clearForm;
    $('btn-refresh').onclick = function () { post({ type: 'refresh' }); };
    $('btn-newfile').onclick = function () {
        var name = prompt('New code file name (e.g. g-codes.json):');
        if (name && currentTarget) { post({ type: 'newFile', target: currentTarget, name: name }); }
    };
    $('btn-import').onclick = function () { if (currentTarget) { post({ type: 'import', id: currentTarget }); } };
    $('btn-export').onclick = function () { if (currentTarget) { post({ type: 'export', id: currentTarget }); } };
    $('btn-save').onclick = function () {
        var code = $('f-code').value.trim();
        if (!code || !currentTarget) { return; }
        var value;
        try { value = buildValue(); } catch (e) {
            showResult(false, 'Invalid variants JSON: ' + e.message); return;
        }
        post({ type: 'save', target: currentTarget, code: code, value: value });
    };
    $('btn-delete').onclick = function () {
        if (editingCode && currentTarget) { post({ type: 'delete', target: currentTarget, code: editingCode }); }
    };

    function showResult(ok, msg) {
        var r = $('result');
        r.className = ok ? 'ok' : 'err';
        r.textContent = msg || '';
    }

    window.addEventListener('message', function (ev) {
        var m = ev.data;
        if (m.type === 'targets') {
            targets = m.targets || [];
            renderTargets();
        } else if (m.type === 'entries') {
            if (m.id === currentTarget) {
                entries = m.entries || [];
                renderEntries();
            }
        } else if (m.type === 'result') {
            showResult(m.ok, m.message);
        }
    });

    post({ type: 'init' });
})();
</script>
</body>
</html>`;
	}
}
