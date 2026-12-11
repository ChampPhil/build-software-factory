/**
 * What the pull request page says about the acceptance judge and about why a
 * change is parked. Everything here is plain logic over two small records the
 * factory writes on its data ref:
 *
 *  - `judge/<request>.json`: the judge's progress (runner/src/lib/judge-progress.ts)
 *  - `waiting` on the request itself (runner/src/commands/waiting.ts)
 *
 * The judge is one question put to a model about every surface at once, so the
 * page never claims a "current" surface. It shows what is true: the job's state,
 * how long it has run, what it will look at, and each answer once it lands.
 */

export type JudgeState = "starting" | "asking" | "done" | "skipped" | "fault";

export interface JudgeSurface {
  readonly name: string;
  readonly kind: string;
  readonly shown: readonly string[];
  readonly state: "waiting" | "accepted" | "refused";
  readonly problems: readonly { readonly what: string; readonly where?: string; readonly file?: string }[];
}

export interface JudgeRecord {
  readonly schema: "judge-progress/1";
  readonly work_item: string;
  readonly commit: string;
  readonly attempt: number;
  readonly state: JudgeState;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
  readonly call?: { readonly n: number; readonly of: number };
  readonly surfaces: readonly JudgeSurface[];
  readonly note?: string;
}

/** What the factory wrote on the request when it parked it. */
export interface WaitingRecord {
  readonly state: string;
  readonly for: string;
  readonly ends_when: string;
  readonly since: string;
  readonly acting?: true;
}

/** The judge's own job on the pull request's commit, as GitHub reports it. */
export type JobState = "none" | "queued" | "running" | "done";

const FINAL: readonly JudgeState[] = ["done", "skipped", "fault"];
export const isFinal = (r: Pick<JudgeRecord, "state">): boolean => FINAL.includes(r.state);

/** A running record silent for longer than the job may run: the job died. Matches runner/src/lib/judge-progress.ts. */
export const SILENT_MS = 20 * 60_000;

/** The judge's job among a commit's checks: the check named `acceptance`, alone or after its workflow's name. */
export function judgeJob(checks: readonly { readonly name: string; readonly status: string; readonly id: number }[]): JobState {
  const mine = checks.filter((c) => /(^|\/ )acceptance$/.test(c.name));
  const newest = mine.reduce<(typeof mine)[number] | null>((a, c) => (a === null || c.id > a.id ? c : a), null);
  if (newest === null) return "none";
  return newest.status === "queued" ? "queued" : newest.status === "completed" ? "done" : "running";
}

/**
 * How long to wait before reading the judge's record again, or null to stop.
 * Reading stops once the record for this commit is final, or once the job is
 * over and nothing more can be written. While the job runs it is read every
 * five seconds, and while other checks still run, every half minute.
 *
 * @param record - what was read last, or undefined before the first read
 * @param head - the pull request's commit
 * @param job - the judge's job state
 * @param checksRunning - whether any check on the commit is still running
 */
export function readEveryMs(record: JudgeRecord | null | undefined, head: string | null, job: JobState, checksRunning: boolean): number | null {
  if (head === null) return null;
  if (record === undefined) return 5_000;
  const mine = record !== null && record.commit === head ? record : null;
  if (mine !== null && isFinal(mine)) return null;
  if (job === "queued" || job === "running") return 5_000;
  if (mine !== null) return 5_000; // The job is over but the record still says running: its last write is on the way.
  return job === "none" && checksRunning ? 30_000 : null;
}

export type JudgeView =
  | { readonly kind: "hidden" }
  | { readonly kind: "queued"; readonly lines: readonly string[] }
  | { readonly kind: "working"; readonly headline: string; readonly lines: readonly string[]; readonly surfaces: readonly JudgeSurface[]; readonly since: string }
  | { readonly kind: "stalled"; readonly headline: string; readonly lines: readonly string[] }
  | { readonly kind: "yes"; readonly headline: string; readonly lines: readonly string[]; readonly surfaces: readonly JudgeSurface[] }
  | { readonly kind: "no"; readonly headline: string; readonly lines: readonly string[]; readonly surfaces: readonly JudgeSurface[] }
  | { readonly kind: "skipped"; readonly headline: string; readonly lines: readonly string[] }
  | { readonly kind: "broke"; readonly headline: string; readonly lines: readonly string[] };

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "1 min 20 s": for how long something has run. */
export function elapsed(fromIso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(fromIso)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

/**
 * What to show for the judge.
 *
 * @param record - the judge's record, or null when none was written
 * @param head - the pull request's commit: a record for another commit is old news
 * @param job - the judge's job state
 * @param now - the time, in ms
 */
export function judgeView(record: JudgeRecord | null, head: string | null, job: JobState, now: number): JudgeView {
  const mine = record !== null && head !== null && record.commit === head ? record : null;
  if (mine === null) {
    return job === "queued"
      ? { kind: "queued", lines: ["The acceptance judge has not started yet.", "It looks at what the change made, as the person who asked would, and says if they would accept it. It starts when the verifier is done."] }
      : { kind: "hidden" };
  }
  if (!isFinal(mine)) {
    const silent = now - Date.parse(mine.updated_at) > SILENT_MS;
    if (silent && job !== "queued" && job !== "running") {
      return { kind: "stalled", headline: "The acceptance judge stopped without an answer.", lines: ["It was last heard from a while ago and its job is over. The checks are run again to get an answer."] };
    }
    const n = mine.surfaces.length;
    const retry = mine.call !== undefined && mine.call.n > 1;
    const lines =
      mine.state === "starting" || n === 0
        ? ["It has started and is gathering the pictures and files the other checks saved."]
        : [
            `It is looking at ${plural(n, "thing", "things")} a person sees or reads. It reads them all in one go, so the answers arrive together.`,
            ...(retry ? [`Its first answer could not be used, so it is asking again (try ${mine.call.n} of ${mine.call.of}).`] : []),
          ];
    return { kind: "working", headline: `The acceptance judge is working. It has run for ${elapsed(mine.started_at, now)}.`, lines, surfaces: mine.surfaces, since: mine.started_at };
  }
  if (mine.state === "skipped") {
    return { kind: "skipped", headline: "The acceptance judge had nothing to look at.", lines: mine.note === undefined ? [] : [mine.note.replace(/^Nothing here was looked at: /, "")] };
  }
  if (mine.state === "fault") {
    return { kind: "broke", headline: "The acceptance judge could not run.", lines: [mine.note ?? "The factory broke before it could look at the change.", "This is the factory's fault, not the change's. The change has not been judged."] };
  }
  const refused = mine.surfaces.filter((s) => s.state === "refused");
  const problems = refused.reduce((n, s) => n + s.problems.length, 0);
  if (refused.length === 0) {
    return { kind: "yes", headline: "The acceptance judge would accept this.", lines: [`It looked at ${plural(mine.surfaces.length, "thing", "things")} and found nothing wrong.`], surfaces: mine.surfaces };
  }
  return {
    kind: "no",
    headline: "The acceptance judge said no.",
    lines: [`It looked at what the change made, as the person who asked would, and would not accept it as finished. It found ${plural(problems, "problem", "problems")}.`],
    surfaces: mine.surfaces,
  };
}

/** What is next for a change the judge said no to, from the request's own state. */
export function nextAfterNo(waiting: WaitingRecord | null | undefined, status: string | null | undefined): string {
  if (waiting !== null && waiting !== undefined) {
    return waiting.acting === true ? waiting.for : `${waiting.for} ${waiting.ends_when}`;
  }
  if (status === "running") return "A builder is working on this change now.";
  return "The factory has not said yet what happens next. It decides when the other checks finish.";
}

/** The line on the draft bar: why the factory is not finished, from what it recorded. */
export function draftWords(waiting: WaitingRecord | null | undefined, status: string | null | undefined): string {
  if (waiting !== null && waiting !== undefined) return waiting.acting === true ? waiting.for : `Draft. Waiting for: ${waiting.for.replace(/\.$/, "")}.`;
  if (status === "running") return "Draft: a builder is working on this change now.";
  return "Draft: the factory has not finished with this, and has not recorded what it waits for.";
}

/** The waiting banner's three parts: what for, what ends it, and since when (an ISO time). */
export function waitingParts(waiting: WaitingRecord): { readonly what: string; readonly ends: string; readonly since: string; readonly acting: boolean } {
  return { what: waiting.for, ends: waiting.ends_when, since: waiting.since, acting: waiting.acting === true };
}

/** Whether a file name is a picture the page can show in place. */
export const isPicture = (file: string): boolean => /\.(png|jpe?g|gif|webp|svg)$/i.test(file);
