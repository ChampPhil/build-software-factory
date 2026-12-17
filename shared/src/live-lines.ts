/** The kinds of line that carry words being written, so a growing piece of them is one sentence. */
const GROWING_KINDS: ReadonlySet<string> = new Set(["text", "say", "thinking"]);

/**
 * Is `next` the same piece of writing as `prev`, only longer (or cut shorter for the same place)?
 *
 * While an agent writes a sentence, the feed hears it again after every few words: "Back",
 * then "Backend complete", then the whole sentence. Those are one line growing, not three lines.
 */
export function isGrowthOf(prev: { readonly kind: string; readonly text: string }, next: { readonly kind: string; readonly text: string }): boolean {
  if (prev.kind !== next.kind || !GROWING_KINDS.has(next.kind)) return false;
  if (prev.text === "") return false;
  return next.text.startsWith(prev.text) || prev.text.startsWith(next.text);
}

/**
 * Adds a line to a feed. A growing piece of writing takes the place of the one it grows from;
 * anything else goes on the end. Returns a new list.
 *
 * lines: the feed so far, oldest first.
 * line: the newest line.
 */
export function appendFeedLine<T extends { readonly kind: string; readonly text: string }>(lines: readonly T[], line: T): T[] {
  const last = lines[lines.length - 1];
  if (last !== undefined && isGrowthOf(last, line)) return [...lines.slice(0, -1), line];
  return [...lines, line];
}

/** Folds a whole feed through `appendFeedLine`, for feeds stored before the growing pieces were merged. */
export function foldFeedLines<T extends { readonly kind: string; readonly text: string }>(lines: readonly T[]): T[] {
  return lines.reduce<T[]>((acc, l) => appendFeedLine(acc, l), []);
}
