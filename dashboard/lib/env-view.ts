/**
 * Pure display helpers for the environment settings screen (`/env/`).
 *
 * Keeps sorting, filtering, live readiness counts, and safe `.env` variable
 * counting out of the React component so they stay predictable and testable.
 * No helper here ever returns or formats secret values.
 */

import type { WaitingSetting } from "./data";

/** A decision picked on the environment settings screen before saving. */
export type EnvChoice = "use" | "fake" | "ignore" | "undo";

/** Which subset of configuration names the toolbar filter shows. */
export type EnvFilter = "all" | "waiting" | "decided";

/**
 * Live summary counts for the environment settings screen, reflecting staged
 * choices so the readiness meter updates immediately as the person picks.
 *
 * total: total configuration names reported by the scan.
 * waiting: names still needing a decision (`missing` or `replace`).
 * replace: names whose previous secret value was rejected.
 * missing: names with no decision yet.
 * use: names covered by `FACTORY_SANDBOX_ENV`.
 * fake: names marked to use a local stand-in.
 * ignore: names marked as not an app setting.
 * decided: names that will no longer block factory jobs (`total - waiting`).
 * staged: how many names have an unsaved pick on screen.
 */
export interface EnvSummary {
  readonly total: number;
  readonly waiting: number;
  readonly replace: number;
  readonly missing: number;
  readonly use: number;
  readonly fake: number;
  readonly ignore: number;
  readonly decided: number;
  readonly staged: number;
}

const PRIORITY: Readonly<Record<WaitingSetting["decision"], number>> = {
  replace: 0,
  missing: 1,
  use: 2,
  fake: 3,
  ignore: 4,
  sandbox: 5,
};

/**
 * Whether a persisted decision still blocks queued factory jobs.
 *
 * decision: the decision currently recorded for a setting.
 */
export function isWaitingDecision(decision: WaitingSetting["decision"]): boolean {
  return decision === "missing" || decision === "replace";
}

/**
 * Sort configuration names so urgent replacements and undecided settings appear
 * at the top, followed by already-decided names in alphabetical order.
 *
 * rows: the scanned settings from `env/wait.json`.
 */
export function sortWaitingSettings(rows: readonly WaitingSetting[]): readonly WaitingSetting[] {
  return [...rows].sort((a, b) => PRIORITY[a.decision] - PRIORITY[b.decision] || a.name.localeCompare(b.name));
}

/**
 * Resolve what a setting's decision will be once a staged screen choice is saved.
 *
 * row: the setting as currently stored in `env/wait.json`.
 * chosen: the choice picked on screen, or undefined if unchanged.
 */
export function effectiveDecision(row: WaitingSetting, chosen: EnvChoice | undefined): WaitingSetting["decision"] {
  if (chosen === undefined) return row.decision;
  if (chosen === "undo") return "missing";
  return chosen;
}

/**
 * Filter settings by toolbar tab and search text.
 *
 * Filters against each row's persisted state rather than its unsaved pick so a
 * card does not vanish out from under the cursor while the person is still
 * making choices on the Waiting tab.
 *
 * rows: the settings list to filter.
 * filter: the active tab (`all`, `waiting`, or `decided`).
 * query: free-text search matched against the variable name and file location.
 */
export function filterWaitingSettings(
  rows: readonly WaitingSetting[],
  filter: EnvFilter,
  query: string,
): readonly WaitingSetting[] {
  const needle = query.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter === "waiting" && !isWaitingDecision(row.decision)) return false;
    if (filter === "decided" && isWaitingDecision(row.decision)) return false;
    if (needle === "") return true;
    return row.name.toLowerCase().includes(needle) || row.where.toLowerCase().includes(needle);
  });
}

/**
 * Compute live readiness and per-state counts across all scanned settings.
 *
 * rows: the settings reported by `env/wait.json`.
 * choices: unsaved choices picked on screen, keyed by variable name.
 */
export function summarizeSettings(
  rows: readonly WaitingSetting[],
  choices: Readonly<Record<string, EnvChoice>>,
): EnvSummary {
  let replace = 0;
  let missing = 0;
  let use = 0;
  let fake = 0;
  let ignore = 0;
  let staged = 0;

  for (const row of rows) {
    const pick = choices[row.name];
    if (pick !== undefined) staged += 1;
    const eff = effectiveDecision(row, pick);
    if (eff === "replace") replace += 1;
    else if (eff === "missing") missing += 1;
    else if (eff === "use") use += 1;
    else if (eff === "fake") fake += 1;
    else ignore += 1;
  }

  const waiting = replace + missing;
  return {
    total: rows.length,
    waiting,
    replace,
    missing,
    use,
    fake,
    ignore,
    decided: rows.length - waiting,
    staged,
  };
}

/**
 * Drop a saved choice once the row's real decision has caught up with it.
 *
 * A save dispatches a GitHub Actions run that writes the real decision; that run takes real
 * time. Until it finishes, the screen keeps showing the choice as saved and applying instead of
 * reverting to asking the same question again, which is what simply clearing the choice on save
 * would do.
 *
 * rows: the settings as currently stored in `env/wait.json`.
 * sent: choices already saved, keyed by name, not yet confirmed by that file.
 */
export function settleSentChoices(
  rows: readonly WaitingSetting[],
  sent: Readonly<Record<string, EnvChoice>>,
): Readonly<Record<string, EnvChoice>> {
  let changed = false;
  const next: Record<string, EnvChoice> = { ...sent };
  for (const row of rows) {
    const picked = next[row.name];
    if (picked !== undefined && effectiveDecision(row, picked) === row.decision) {
      delete next[row.name];
      changed = true;
    }
  }
  return changed ? next : sent;
}

/**
 * Count how many variable assignments appear in a local `.env` file without
 * returning or exposing any values.
 *
 * text: raw text read from the selected `.env` file in the browser.
 */
export function countEnvKeys(text: string): number {
  const keys = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const stripped = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(stripped);
    if (match?.[1] !== undefined) keys.add(match[1]);
  }
  return keys.size;
}
