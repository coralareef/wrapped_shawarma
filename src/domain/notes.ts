/**
 * Wrapped no longer cuts wraps (Run 2 review). Customers used to ask in the notes box, so requests to cut are
 * caught at checkout. The patterns are plain regex sources, so the shop page can use the very same list.
 */
export const CUT_PATTERNS = [
  '\\b(cut|cutting|slice|sliced|chop|chopped|potong|belah)\\b[^.\\n]{0,25}\\b(half|halves|two|2|dua|setengah|separuh|pieces|quarters?)\\b',
  '\\b(half|halves)[\\s-]*(cut|sliced?)\\b',
  '\\bsplit\\b[^.\\n]{0,12}\\bhalf\\b',
  '\\b(cut|slice|potong|belah)\\s+(it|them|each|all|(the\\s+)?wraps?)\\b',
];
/** "No need to cut in half" is fine. The "not" must sit right before the cutting word ("not spicy, cut in half" is still a cut). */
export const NO_CUT_PATTERN =
  "\\b(don'?t|do not|no need|not|never|without|jangan|tidak|inda)\\s+((to|be|need|payah|perlu)\\s+){0,2}(cut|cutting|slice|sliced|potong|belah)\\b";

export const CUT_MESSAGE = 'Sorry, we don’t cut wraps anymore. Please take that part out of your note; the rest of your note is fine.';

export function asksForCut(note: string | null | undefined): boolean {
  if (!note) return false;
  const text = note.replace(/[’‘]/g, "'");
  if (new RegExp(NO_CUT_PATTERN, 'i').test(text)) return false;
  return CUT_PATTERNS.some((p) => new RegExp(p, 'i').test(text));
}
