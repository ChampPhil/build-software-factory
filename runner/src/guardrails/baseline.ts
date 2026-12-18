import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BaselineRule, BaselinesFile } from "@bsf/shared";

/**
 * Old violations of a rule, recorded per file, that are allowed to stay for now.
 * They can only go down. A file that is not recorded is allowed none.
 */
export const BASELINES_PATH = ".factory/guardrails/baselines.json";

export type FileCounts = Readonly<Record<string, number>>;

export function emptyBaselines(): BaselinesFile {
  return { schema: "baselines/1", rules: {} };
}

function normalizeFile(raw: string, repoDir?: string): string {
  let f = raw.trim().replace(/\\/g, "/");
  if (repoDir !== undefined) {
    const root = repoDir.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
    if (f.startsWith(root)) f = f.slice(root.length);
  }
  return f.replace(/^\.\//, "");
}

/**
 * Reads what a count command prints: one violation per line, as `path:line: message` or the shape `grep -n` prints,
 * `path:line:text` (a match that starts at the first column has no space after the second colon). The `:line` and
 * a `:column` are optional. A line that does not start with a file name is still one violation, counted under
 * "(unreadable lines)", so a violation can never be dropped just because it was printed in an unexpected shape.
 */
/** Where a counted line that names no file is recorded. */
export const UNREADABLE_LINES = "(unreadable lines)";

export function parseCountOutput(text: string, repoDir?: string): FileCounts {
  const counts: Record<string, number> = {};
  for (const line of text.split(/\r?\n/)) {
    const text = line.trim();
    if (text === "") continue;
    const m = /^((?:[A-Za-z]:)?[^:\s][^:]*?)(?::\d+){1,2}:/.exec(text) ?? /^((?:[A-Za-z]:)?[^:\s][^:]*?):\s/.exec(text + " ");
    const named = m?.[1] ? normalizeFile(m[1], repoDir) : "";
    const file = named === "" ? UNREADABLE_LINES : named;
    counts[file] = (counts[file] ?? 0) + 1;
  }
  return counts;
}

export function totalOf(counts: FileCounts): number {
  return Object.values(counts).reduce((n, c) => n + c, 0);
}

/** Reads the baselines file text. Missing is empty; text that cannot be read as baselines throws. */
export function parseBaselines(raw: string | null): BaselinesFile {
  if (raw === null || raw.trim() === "") return emptyBaselines();
  let doc: unknown;
  try { doc = JSON.parse(raw); } catch { throw new Error(`${BASELINES_PATH} is not valid JSON.`); }
  const rules = (doc as { rules?: unknown } | null)?.rules;
  if (typeof doc !== "object" || doc === null || typeof rules !== "object" || rules === null || Array.isArray(rules)) {
    throw new Error(`${BASELINES_PATH} must be an object with a "rules" object.`);
  }
  const out: Record<string, BaselineRule> = {};
  for (const [id, r] of Object.entries(rules as Record<string, unknown>)) {
    const e = r as Partial<BaselineRule> | null;
    if (typeof e !== "object" || e === null || typeof e.count !== "number" || !Number.isFinite(e.count) || e.count < 0) {
      throw new Error(`${BASELINES_PATH}: the entry for "${id}" needs a count that is zero or more.`);
    }
    if (e.by_file !== undefined && (typeof e.by_file !== "object" || e.by_file === null || Object.values(e.by_file).some((n) => typeof n !== "number" || n < 0))) {
      throw new Error(`${BASELINES_PATH}: the files listed for "${id}" must each have a count that is zero or more.`);
    }
    out[id] = e as BaselineRule;
  }
  return { schema: "baselines/1", rules: out };
}

export function loadBaselines(repoDir: string): BaselinesFile {
  const file = join(repoDir, BASELINES_PATH);
  return parseBaselines(existsSync(file) ? readFileSync(file, "utf8") : null);
}

export function writeBaselines(repoDir: string, b: BaselinesFile): void {
  const file = join(repoDir, BASELINES_PATH);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(b, null, 2)}\n`, "utf8");
}

/** A rule only counts as old while it is listed and not marked finished. */
export function activeBaseline(b: BaselinesFile, ruleId: string): BaselineRule | undefined {
  const r = b.rules[ruleId];
  return r === undefined || r.retired === true ? undefined : r;
}

export interface BaselineVerdict {
  readonly ok: boolean;
  /** Files whose count went above what is allowed, with the new count and the allowance. */
  readonly rose: readonly { readonly file: string; readonly now: number; readonly allowed: number }[];
  /** True when something dropped, so the baseline can be lowered to match. */
  readonly canLower: boolean;
  /** The baseline entry after lowering it. Null when the rule is clear (it is removed and becomes strict). */
  readonly lowered: BaselineRule | null;
}

/** Compares today's counts with what is allowed. A count that went up, or a new file with violations, fails. */
export function judgeCounts(rule: BaselineRule, counts: FileCounts): BaselineVerdict {
  const total = totalOf(counts);
  const rose: { file: string; now: number; allowed: number }[] = [];
  if (rule.by_file !== undefined) {
    for (const [file, now] of Object.entries(counts)) {
      const allowed = rule.by_file[file] ?? 0;
      if (now > allowed) rose.push({ file, now, allowed });
    }
  } else if (total > rule.count) {
    rose.push({ file: "(all files)", now: total, allowed: rule.count });
  }
  if (rose.length > 0) return { ok: false, rose, canLower: false, lowered: null };

  // Nothing rose, so every count is at or under its allowance: today's counts are the new allowances.
  const byFile = rule.by_file !== undefined
    ? Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)))
    : undefined;
  const before = rule.by_file !== undefined ? JSON.stringify(sortedEntries(rule.by_file)) : String(rule.count);
  const after = byFile !== undefined ? JSON.stringify(sortedEntries(byFile)) : String(total);
  const changed = before !== after;
  const lowered: BaselineRule | null = total === 0
    ? null
    : { ...rule, count: total, ...(byFile !== undefined ? { by_file: byFile } : {}) };
  return { ok: true, rose: [], canLower: changed, lowered };
}

function sortedEntries(o: Readonly<Record<string, number>>): [string, number][] {
  return Object.entries(o).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b));
}

/** Records today's counts as the allowance for a rule. Starts the rule's `initial` count if it has none. */
export function recordedRule(counts: FileCounts, previous: BaselineRule | undefined, now: Date): BaselineRule | null {
  const total = totalOf(counts);
  if (total === 0) return null;
  const byFile = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)));
  return {
    count: total,
    initial: previous?.initial ?? total,
    recorded_at: previous?.recorded_at ?? now.toISOString(),
    by_file: byFile,
  };
}

/* ------------------------------------------------------------- the policy */

/**
 * How a change to the baselines file moves what is allowed:
 *  - "lowering": nothing allowed rose and no rule was added. Any work may do this, because it only tightens.
 *  - "adding": a new rule was baselined, nothing existing rose. Hardening and setup may do this.
 *  - "raising": an existing allowance went up, or a file was allowed that was not before. Only the definition path may.
 */
export type BaselineChange = "lowering" | "adding" | "raising";

export function classifyBaselineChange(beforeRaw: string | null, afterRaw: string | null): BaselineChange {
  let before: BaselinesFile;
  let after: BaselinesFile;
  try { before = parseBaselines(beforeRaw); } catch { before = emptyBaselines(); }
  try { after = parseBaselines(afterRaw); } catch { return "raising"; }
  let adding = false;
  for (const [id, now] of Object.entries(after.rules)) {
    if (now.retired === true) continue;
    const was = activeBaseline(before, id);
    if (was === undefined) { adding = true; continue; }
    if (now.count > was.count) return "raising";
    if (was.by_file !== undefined) {
      if (now.by_file === undefined) return "raising";
      for (const [file, n] of Object.entries(now.by_file)) {
        if (n > (was.by_file[file] ?? 0)) return "raising";
      }
    }
  }
  return adding ? "adding" : "lowering";
}

/**
 * Which of the changed files are baseline files, and how each one moved what is allowed.
 * `readBefore` and `readAfter` give a file's text on the base and on the work (null when it does not exist).
 */
export async function baselineChanges(
  changed: readonly string[],
  readBefore: (file: string) => Promise<string | null> | string | null,
  readAfter: (file: string) => Promise<string | null> | string | null,
): Promise<ReadonlyMap<string, BaselineChange>> {
  const out = new Map<string, BaselineChange>();
  for (const raw of changed) {
    const file = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    if (file !== BASELINES_PATH) continue;
    out.set(file, classifyBaselineChange(await readBefore(file), await readAfter(file)));
  }
  return out;
}
