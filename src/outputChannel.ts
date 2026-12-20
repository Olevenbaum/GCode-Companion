import * as vscode from "vscode";

let channel: vscode.OutputChannel | undefined;

/**
 * Shared "G-Code Companion" output channel, created lazily on first use.
 * Used by dictionary validation, the program-state command, and anything
 * else that reports results Prettier-style in the bottom panel.
 */
export function getOutputChannel(): vscode.OutputChannel {
	channel ??= vscode.window.createOutputChannel("G-Code Companion");
	return channel;
}
