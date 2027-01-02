import type { BookText } from "@/lib/types";

/** The whitespace of the SQL function `book_match`, written out because `\s` is another set. Keep them in step. */
const SPACES = /[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

/**
 * Copy of `book_match`: two texts are the same book text when this is equal. Punctuation and accents count.
 * Lower case one character at a time, as PostgreSQL does it: a whole word would give another end to ΟΔΥΣΣΕΥΣ.
 */
export const bookMatch = (text: string): string =>
  Array.from(text.replace(SPACES, " ").replace(/^ | $/g, ""), (c) => (c === "İ" ? "i" : c.toLowerCase())).join("");

/** Equal for the same book. Null without a title, which never matches. NFC, because the server saves text that way. */
export function bookKey({ title, author, publisher }: BookText): string | null {
  const parts = [title, author, publisher].map((text) => bookMatch(text.normalize("NFC")));
  return parts[0] ? JSON.stringify(parts) : null;
}
