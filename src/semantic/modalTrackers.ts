import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { ModalCodeInfo, ModalTracker, trackDocument } from "./modalModel";

/**
 * Per-document tracker plus the document version it was built from.
 */
interface CachedTracker {
	/** `TextDocument.version` the tracker was built against */
	version: number;
	/** the cached tracker */
	tracker: ModalTracker;
}

/** debounce delay before a tracker is dropped after an edit */
const REBUILD_DEBOUNCE_MS = 300;

/**
 * Shared per-document modal tracker cache. The status bar item, the
 * Program State sidebar view and the variable hover provider consume it,
 * so each document is interpreted
 * only once per version. Rebuilds are debounced; {@linkcode onDidRebuild}
 * fires after a document's tracker is dropped so consumers can refresh.
 */
export class ModalTrackerCache implements vscode.Disposable {
	/** document uri -> cached tracker + version */
	private readonly trackers = new Map<string, CachedTracker>();
	/** pending debounced rebuild timer */
	private rebuildTimer: NodeJS.Timeout | undefined;
	/** VS Code subscriptions to dispose */
	private readonly subscriptions: vscode.Disposable[] = [];
	/** fires when a tracker is dropped after a debounced edit */
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	/** event fired after a document's tracker is dropped */
	readonly onDidRebuild = this.changeEmitter.event;

	/**
	 * @param codeInfo dictionary lookup providing a code's modal group and
	 * counter codes for the document's effective profile.
	 */
	constructor(private readonly codeInfo: (code: string, doc: vscode.TextDocument) => ModalCodeInfo | undefined) {
		this.subscriptions.push(
			vscode.workspace.onDidCloseTextDocument((doc) => {
				this.trackers.delete(doc.uri.toString());
			}),
		);
	}

	/** Tracker for a document, rebuilt lazily when its version changed. */
	trackerFor(doc: vscode.TextDocument): ModalTracker | undefined {
		const key = doc.uri.toString();
		const cached = this.trackers.get(key);
		if (cached && cached.version === doc.version) {
			return cached.tracker;
		}
		const tracker = trackDocument(doc.getText(), maskCommentsAndStrings, (code) => this.codeInfo(code, doc));
		this.trackers.set(key, { version: doc.version, tracker });
		return tracker;
	}

	/** Debounced tracker invalidation after a document edit. */
	scheduleRebuild(doc: vscode.TextDocument): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.rebuildTimer = setTimeout(() => {
			this.trackers.delete(doc.uri.toString());
			this.changeEmitter.fire();
		}, REBUILD_DEBOUNCE_MS);
	}

	/**
	 * Clears the rebuild timer and disposes the emitter/subscriptions.
	 */
	dispose(): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.changeEmitter.dispose();
		this.subscriptions.forEach((d) => d.dispose());
	}
}
