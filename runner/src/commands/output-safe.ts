/**
 * output-safe.ts — keep a workflow's job output from being thrown away by GitHub.
 *
 * WHY THIS EXISTS
 *
 * GitHub hides every line of every secret that a job can read. A line that
 * shows up in a log becomes `***`. A line that shows up inside a job OUTPUT
 * makes GitHub drop the whole output ("Skip output ... since it may contain
 * secret") and the next job receives an empty string.
 *
 * `FACTORY_SANDBOX_ENV` holds the person's local env files. Those files have
 * comment lines, section dividers, and a lone `#`. Each of those is a "line
 * of the secret", so every `#` in a later output (a markdown heading in a
 * failure message, say) made GitHub drop the brief the recipe writer needs.
 * The writer then had nothing to work from and the setup step failed.
 *
 * This file finds the lines GitHub would hide and removes them from a text
 * before it is written as an output, and builds a plain short brief to fall
 * back on when even that is not enough.
 *
 * KEY TERMS
 *
 *   - Hidden line: one trimmed, non-empty line of the secret blob.
 *   - Brief: the JSON the setup writer is handed. See `setup-steps.ts`.
 *   - Short brief: the brief reduced to fixed words, which no secret line can
 *     match, so GitHub always passes it on.
 *
 * EXPORTS
 *
 *   - hiddenLines: the lines of a secret blob GitHub would hide.
 *   - scrubHidden: a value with those lines removed, at any depth.
 *   - safeBriefOutputs: the two outputs a plan step writes.
 */

/**
 * The lines of a secret that GitHub would hide wherever they appear.
 *
 * blob: the secret's whole text, or undefined when it is not set here.
 * Returns each distinct trimmed non-empty line, longest first, so a long
 * line is removed before a short one that sits inside it.
 */
export function hiddenLines(blob: string | undefined): readonly string[] {
  if (blob === undefined || blob === "") return [];
  const seen = new Set<string>();
  for (const line of blob.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed !== "") seen.add(trimmed);
  }
  return [...seen].sort((a, b) => b.length - a.length);
}

/**
 * Remove every hidden line from a string.
 *
 * text: the string to clean.
 * lines: the output of `hiddenLines`.
 * Returns the string with each hidden line replaced by an ellipsis.
 */
function cleanString(text: string, lines: readonly string[]): string {
  let out = text;
  for (const line of lines) {
    if (out.includes(line)) out = out.split(line).join("…");
  }
  return out;
}

/**
 * Remove hidden lines from every string inside a JSON-shaped value.
 *
 * value: a string, number, boolean, null, array, or object.
 * lines: the output of `hiddenLines`.
 * Returns a copy with every string cleaned. Keys are cleaned as well, because
 * GitHub looks at the whole output text, not only the values.
 */
export function scrubHidden(value: unknown, lines: readonly string[]): unknown {
  if (typeof value === "string") return cleanString(value, lines);
  if (Array.isArray(value)) return value.map((v) => scrubHidden(v, lines));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[cleanString(k, lines)] = scrubHidden(v, lines);
    return out;
  }
  return value;
}

/** Whether any hidden line appears in a text. */
function containsHidden(text: string, lines: readonly string[]): boolean {
  return lines.some((line) => text.includes(line));
}

/**
 * The outputs a plan step writes for the writer.
 *
 * brief: the full brief. It must have a `focus` string and may have a
 * `last_failure` object with `step` and `code`.
 * blob: the secret's whole text, or undefined.
 * Returns:
 *   - `full`: the brief with hidden lines removed, or the short brief when
 *     removing them still left one behind (a line like `{`).
 *   - `short`: the fixed-word brief, always safe. The workflow uses it when
 *     GitHub drops `full` for a reason this code could not see.
 *   - `scrubbed`: whether anything had to be removed or replaced.
 */
export function safeBriefOutputs(
  brief: Readonly<Record<string, unknown>>,
  blob: string | undefined,
): { readonly full: string; readonly short: string; readonly scrubbed: boolean } {
  const lines = hiddenLines(blob);
  const failure = brief["last_failure"] as { step?: unknown; code?: unknown } | null | undefined;
  const shortBrief: Record<string, unknown> = {
    focus: brief["focus"],
    last_failure:
      failure === null || failure === undefined
        ? null
        : {
            step: failure.step,
            code: failure.code,
            detail:
              "The full reason was left out of this brief because GitHub hides text that matches the saved env file. " +
              "Read the setup status the same way the person would, then rebuild from the repository.",
          },
    note: "short brief",
  };
  const short = JSON.stringify(shortBrief);
  const original = JSON.stringify(brief);
  if (!containsHidden(original, lines)) return { full: original, short, scrubbed: false };
  const cleaned = JSON.stringify(scrubHidden(brief, lines));
  return { full: containsHidden(cleaned, lines) ? short : cleaned, short, scrubbed: true };
}
