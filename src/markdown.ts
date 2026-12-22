/**
 * Text utilities shared by hover/completion/status-bar markdown output.
 */

/**
 * Escapes Markdown metacharacters in plain text before it is appended to a
 * MarkdownString (or interpolated into Markdown/HTML contexts). Only use on
 * prose — never inside code spans, where escapes are not processed and would
 * show up literally.
 *
 * @param text raw prose text
 * @returns markdown-escaped text
 */
export function escapeMarkdown(text: string): string {
	return text.replace(/([\\`*_[\]{}()#+\-.!|>~])/g, "\\$1");
}
