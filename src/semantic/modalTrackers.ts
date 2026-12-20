import * as vscode from "vscode";
import { maskCommentsAndStrings } from "../diagnostics/gcodeDiagnostics";
import { ModalCodeInfo, ModalTracker, trackDocument } from "./modalModel";

interface CachedTracker {
	version: number;
	tracker: ModalTracker;
}

const REBUILD_DEBOUNCE_MS = 300;

/**
 * Shared per-document modal tracker cache. The status bar item, the
 * Program State sidebar view and the variable hover provider consume it,
 * so each document is interpreted
 * only once per version. Rebuilds are debounced; {@link onDidRebuild}
 * fires after a document's tracker is dropped so consumers can refresh.
 */
export class ModalTrackerCache implements vscode.Disposable {
	private readonly trackers = new Map<string, CachedTracker>();
	private rebuildTimer: NodeJS.Timeout | undefined;
	private readonly subscriptions: vscode.Disposable[] = [];
	private readonly changeEmitter = new vscode.EventEmitter<void>();
	readonly onDidRebuild = this.changeEmitter.event;

	/**
	 * @param codeInfo dictionary lookup providing a code's modal group and
	 * counter codes for the document's effective profile.
	 */
	constructor(
		private readonly codeInfo: (
			code: string,
			doc: vscode.TextDocument,
		) => ModalCodeInfo | undefined,
	) {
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
		const tracker = trackDocument(doc.getText(), maskCommentsAndStrings, (code) =>
			this.codeInfo(code, doc),
		);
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

	dispose(): void {
		if (this.rebuildTimer) {
			clearTimeout(this.rebuildTimer);
		}
		this.changeEmitter.dispose();
		this.subscriptions.forEach((d) => d.dispose());
	}
}
