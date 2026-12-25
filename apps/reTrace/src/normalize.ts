// Text normalization for fingerprint comparison and identification.
// The goal: typographic processing and format conversion must not change the result,
// but two different author wordings must stay different.

// Zero-width characters, the soft hyphen, the word joiner, and the byte order mark.
const invisible = /[\u00AD\u200B-\u200D\u2060\uFEFF]/gu;
// Double and single quotation marks, guillemets, and the grave and acute accents used as quotation marks.
const quotes = /["'`\u00AB\u00BB\u00B4\u2018-\u201F\u2039\u203A\u2032\u2033\u275B-\u275E\u300C-\u300F\uFF02\uFF07]/gu;
// The hyphen-minus, Unicode hyphens and dashes, the minus sign, and the hyphen bullet.
const dashes = /[-\u2010-\u2015\u2043\u2212\uFE58\uFE63\uFF0D]+/gu;
// Markdown emphasis and code marks, and backslash escapes. Converted formats do not keep them.
const markdownMarks = /[*_\\]/gu;

/**
 * Make the comparison form of a text.
 *
 * - NFKC: compatibility characters, including no-break spaces and the ellipsis, get their plain form.
 * - Invisible characters are removed.
 * - All quotation marks become `"`. All dashes and hyphens, and runs of them, become `-`.
 * - Markdown emphasis marks and backslashes are removed.
 * - All whitespace, including line breaks, becomes one space. The result has no leading or trailing space.
 *
 * Letters, digits, and the other punctuation do not change. Letter case does not change.
 */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(invisible, '').replace(quotes, '"').replace(dashes, '-').replace(markdownMarks, '').replace(/\s+/gu, ' ').trim();
}

/**
 * Make a second comparison form for text from paged formats. A hyphen at a line end between two
 * letters is removed, because a PDF text extractor can keep the hyphenation of a word.
 * Use it only for suspect text: it can also join a real hyphenated word that a line break divides.
 */
export function normalizeDehyphenated(text: string): string {
  return normalizeText(text.normalize('NFKC').replace(/(\p{L})[-\u2010\u2011\u00AD][ \t]*\r?\n[ \t]*(\p{L})/gu, '$1$2'));
}
