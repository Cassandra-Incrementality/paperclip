const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;

/**
 * Truncate `text` to at most `maxLength` UTF-16 code units without splitting a
 * surrogate pair. A plain `text.slice(0, maxLength)` can end right after the
 * high surrogate of an astral-plane character (e.g. an emoji), leaving an
 * unpaired surrogate in the result that corrupts downstream UTF-8 encoding
 * (PPC-8814: this crashed `POST /issues/{id}/comments` whenever a comment's
 * first 120 code units happened to split the `\u{1F449}` marker).
 */
export function truncateTextSnippet(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let end = maxLength;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= HIGH_SURROGATE_MIN && code <= HIGH_SURROGATE_MAX) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}
