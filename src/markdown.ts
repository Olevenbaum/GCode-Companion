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

/**
 * Escapes text for interpolation into a single Markdown table cell:
 * collapses all whitespace (a newline would break the row) and applies
 * {@linkcode escapeMarkdown} so pipes and other metacharacters render
 * literally. Use for dictionary-supplied strings inside `| ... |` rows.
 *
 * @param text raw cell text
 * @returns table-cell-safe markdown
 */
export function escapeMarkdownTableCell(text: string): string {
	return escapeMarkdown(text.replace(/\s+/g, " ").trim());
}
