/**
 * The **bold** mark admin-written descriptions may use. RichText renders it; anywhere the same
 * text is shown as a plain one-line preview (a list card, a page subtitle) the marks are stripped
 * with stripBold instead, so a card never shows the asterisks the full page turns into bold.
 *
 * No asterisks inside, and no space just inside either mark, so "2 ** 3 ** 4" or a stray pair of
 * asterisks stays literal text. Stricter than the email templates' pattern on purpose -- those
 * bold "** x **" too -- so the site never bolds something that was not meant as a mark. No
 * lookbehind: Safari before 16.4 cannot parse one, and a regex that fails to parse takes the
 * whole page down with it.
 */
export const BOLD_PATTERN = /\*\*([^*\s](?:[^*]*[^*\s])?)\*\*/g;

/** The text with its **bold** marks removed and the words kept, for plain-text previews. */
export const stripBold = (text: string): string => text.replace(BOLD_PATTERN, '$1');
