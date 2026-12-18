/**
 * What to show of a failed check's output. A tool says what failed at the END of its output (a test run prints its
 * dots first and the failing names last), so the end is kept. Keeping the start showed only progress dots.
 */
export function failureExcerpt(result: { readonly stdout: string; readonly stderr: string }, max: number): string {
  const all = [result.stdout.trim(), result.stderr.trim()].filter((t) => t !== "").join("\n");
  if (all.length <= max) return all;
  const tail = all.slice(-max);
  // Start at a whole line, so the excerpt never opens in the middle of a sentence.
  const firstBreak = tail.indexOf("\n");
  return `…\n${firstBreak > 0 && firstBreak < tail.length / 2 ? tail.slice(firstBreak + 1) : tail}`;
}
