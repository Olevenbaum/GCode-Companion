/**
 * HTML-escaping utilities shared by webviews, status-bar hover cards and
 * any other surface that interpolates dictionary text into markup.
 */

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
