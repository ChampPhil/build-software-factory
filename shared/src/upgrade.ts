/**
 * How the factory's own files are written into a repository, shared by the three places that write
 * them (the installer, the automatic upgrade in the runner, and the dashboard's Update button) and
 * by the policy check that must recognise the result. One function, so the four can never disagree
 * about what an official file looks like.
 */

/** The cron times the schedule workflow ships with, in file order: cleanup, hardening, upgrade check, sandbox check, carry on after a usage limit. */
export const DEFAULT_SCHEDULE_CRONS: readonly string[] = ["0 6 * * *", "0 8 */2 * *", "17 9 * * *", "30 5 * * *", "41 * * * *"];

const CRON_ANY = /^[ \t]*-[ \t]*cron:[ \t]*(.*?)[ \t\r]*$/gm;
/** Digits, stars, slashes, commas, dashes and spaces: nothing a workflow could run. */
const SAFE_CRON = /^[\d*/,\- ]{5,40}$/;

/**
 * One entry per `- cron:` line, in order: the time, or null for a line that is anything but a quoted
 * time. A bad line keeps its place, so one hand edit cannot shift every time after it.
 */
export function cronSlots(workflowText: string): (string | null)[] {
  return [...workflowText.matchAll(CRON_ANY)].map((m) => /^"([^"\n]*)"\s*(?:#.*)?$/.exec(m[1]!)?.[1] ?? null);
}

/** The cron times in a schedule workflow, in the order they appear. */
export function cronsOf(workflowText: string): string[] {
  return cronSlots(workflowText).filter((c): c is string => c !== null);
}

export interface RenderOptions {
  /** The factory's own repository, for `__RUNNER_REPO__`. */
  readonly upstream: string;
  /** This repository's default branch, for `__DEFAULT_BRANCH__`. */
  readonly defaultBranch: string;
  /** The same file as it is installed now. Its cron times are kept, because the owner may have moved them. */
  readonly current?: string | null;
}

/**
 * A shipped file as it is written into a repository: the two blanks filled in and, for a file with
 * cron times, the owner's times kept in place of the defaults. The times are matched by position,
 * and only when they hold nothing but a time, so a hand edit cannot smuggle anything in.
 */
export function renderShippedFile(shipped: string, opts: RenderOptions): string {
  let text = shipped.replaceAll("__RUNNER_REPO__", opts.upstream).replaceAll("__DEFAULT_BRANCH__", opts.defaultBranch);
  const shippedCrons = cronsOf(text);
  if (shippedCrons.length === 0 || typeof opts.current !== "string") return text;
  const kept = cronSlots(opts.current);
  const swap = new Map<string, string>();
  shippedCrons.forEach((def, i) => {
    const mine = kept[i];
    if (mine !== undefined && mine !== null && mine !== def && SAFE_CRON.test(mine)) swap.set(def, mine);
  });
  if (swap.size === 0) return text;
  // One pass, so a time swapped in is never swapped again.
  const pattern = new RegExp([...swap.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  text = text.replace(new RegExp(`(["'])(${pattern.source})\\1`, "g"), (_m, q: string, t: string) => `${q}${swap.get(t) ?? t}${q}`);
  return text;
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. Looks at the three numbers only. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string): number[] => (/(\d+)\.(\d+)\.(\d+)/.exec(v) ?? ["", "0", "0", "0"]).slice(1).map(Number);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}
