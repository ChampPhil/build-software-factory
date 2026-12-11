import { kindWords, type StoredAcceptance } from "./acceptance.js";

/**
 * What the acceptance judge writes while it works, so the pull request page can
 * show it in real time instead of going quiet until the verdict.
 *
 * The judge is one question put to a model about every surface at once, so it
 * has no steps of its own to report. What it truly has is: it started, it knows
 * which surfaces it will look at and which pictures it shows for each, it asked
 * (and asked again if the answer did not fit), and it came to an answer for each
 * surface. Those are the only things written here. Nothing is made up between
 * them.
 *
 * One small file per work item, `judge/<work item>.json` on the data ref. It is
 * written a few times per run (start, asking, answer), which costs a few commits
 * and no polling by the runner. The page reads it every few seconds while the
 * judge runs and stops when `state` is a final one.
 */

export const judgePath = (workItem: string): string => `judge/${workItem}.json`;

/** Where the judge is. `starting`, `asking` are running states; the others are final. */
export type JudgeState = "starting" | "asking" | "done" | "skipped" | "fault";

export const FINAL_STATES: readonly JudgeState[] = ["done", "skipped", "fault"];

/** One surface the judge will look at, with its answer once there is one. */
export interface JudgeSurface {
  readonly name: string;
  /** What kind of thing it is, in words (a page, a command, a document). */
  readonly kind: string;
  /** The pictures and files it is shown for this surface, by file name. */
  readonly shown: readonly string[];
  /** `waiting` until the answer arrives, then whether the person who asked would accept it. */
  readonly state: "waiting" | "accepted" | "refused";
  /** For a refused surface: each thing wrong, with the picture it was seen in. */
  readonly problems: readonly { readonly what: string; readonly where?: string; readonly file?: string }[];
}

export interface JudgeProgress {
  readonly schema: "judge-progress/1";
  readonly work_item: string;
  readonly commit: string;
  readonly attempt: number;
  readonly state: JudgeState;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
  /** While asking: which call this is, out of how many are allowed. */
  readonly call?: { readonly n: number; readonly of: number };
  readonly surfaces: readonly JudgeSurface[];
  /** One plain line: why it was skipped, or why it could not run. */
  readonly note?: string;
}

/** The record for a judge that has just started. */
export function startedProgress(workItem: string, commit: string, attempt: number, at: string): JudgeProgress {
  return { schema: "judge-progress/1", work_item: workItem, commit, attempt, state: "starting", started_at: at, updated_at: at, ended_at: null, surfaces: [] };
}

/** The record once the judge knows what it will look at and is about to ask. */
export function askingProgress(prev: JudgeProgress, surfaces: readonly { readonly name: string; readonly kind: string; readonly shown: readonly string[] }[], at: string): JudgeProgress {
  return {
    ...prev, state: "asking", updated_at: at,
    surfaces: surfaces.map((s) => ({ name: s.name, kind: s.kind, shown: s.shown, state: "waiting" as const, problems: [] })),
  };
}

/** The record while the `n`th call of `of` is in flight. */
export function callProgress(prev: JudgeProgress, n: number, of: number, at: string): JudgeProgress {
  return { ...prev, state: "asking", updated_at: at, call: { n, of } };
}

/**
 * The final record, from what the judge stored. A surface the judge said no to
 * carries each problem; one nobody could capture is refused with its reason, as stored.
 */
export function finishedProgress(prev: JudgeProgress, stored: StoredAcceptance, at: string): JudgeProgress {
  const { call: _call, ...rest } = prev;
  if (stored.status !== "judged" || stored.result === undefined) {
    return { ...rest, state: stored.status === "skipped" ? "skipped" : "fault", updated_at: at, ended_at: at, ...(stored.note === undefined ? {} : { note: stored.note }) };
  }
  const known = new Map(prev.surfaces.map((s) => [s.name, s]));
  const surfaces: JudgeSurface[] = stored.result.surfaces.map((s) => ({
    name: s.surface,
    kind: known.get(s.surface)?.kind ?? kindWords(s.kind),
    shown: known.get(s.surface)?.shown ?? [...new Set((stored.captures ?? []).filter((c) => c.surface === s.surface).map((c) => c.file))],
    state: s.accept ? "accepted" : "refused",
    problems: s.problems.map((p) => ({ what: p.what, ...(p.where === undefined ? {} : { where: p.where }), ...(p.file === undefined ? {} : { file: p.file }) })),
  }));
  return { ...rest, state: "done", updated_at: at, ended_at: at, surfaces };
}

/** True once the judge is over: the page stops reading. */
export const isFinal = (p: Pick<JudgeProgress, "state">): boolean => FINAL_STATES.includes(p.state);

/**
 * A reader of the page decides the judge is not running any more when its last
 * write is older than this: the job has a 15 minute limit, so a running record
 * silent for longer is a job that died.
 */
export const JUDGE_SILENT_MS = 20 * 60_000;

/**
 * A sink the judge writes its progress to. A failed write is never the judge's
 * failure: it only means the page shows less.
 */
export type ProgressSink = (p: JudgeProgress) => Promise<void>;
