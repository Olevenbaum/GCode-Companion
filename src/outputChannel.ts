/**
 * Shared output-channel plumbing: one lazily created "G-Code Companion"
 * channel reused by validation, program-state and other reporters.
 */
import * as vscode from "vscode";

/** the shared channel instance, created on first {@linkcode getOutputChannel} call */
let channel: vscode.OutputChannel | undefined;

/**
 * Returns the shared "G-Code Companion" output channel, creating it on
 * first use. Used by dictionary validation, the program-state command,
 * and anything else that reports results in the bottom panel.
 *
 * @returns the shared output channel
 */
export function getOutputChannel(): vscode.OutputChannel {
	channel ??= vscode.window.createOutputChannel("G-Code Companion");
	return channel;
}
