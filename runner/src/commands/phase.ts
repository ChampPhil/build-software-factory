/**
 * The phases of a run: the named moments between and inside steps.
 *
 * The run's writer sets the phase at each hand-off (`setPhase`); the dashboard,
 * the issue's status comment and `bsf watch` read it, and none infers it. The
 * live record carries the phase now (`phase`) and the list so far (`phases`),
 * and the run record keeps the whole list, so a slow run is diagnosed from its
 * own data. Every pipeline uses the same names: they describe GitHub Actions
 * and the factory, not the repo.
 */
import { FactoryStore, livePath, runPath } from "../lib/store.js";
import type { GitHub } from "../lib/github.js";
import { ifBroken } from "../lib/factory-fault.js";

export const PHASES = [
  "waiting_for_runner",
  "starting_up",
  "working",
  "handing_over",
  "waiting_on_checks",
  "waiting_on_person",
  "paused",
  "blocked",
  "done",
] as const;
export type PhaseName = (typeof PHASES)[number];

export const isPhaseName = (s: string): s is PhaseName => (PHASES as readonly string[]).includes(s);

export interface PhaseNow {
  readonly name: PhaseName;
  readonly since: string;
  readonly until?: string;
  readonly next?: string;
}

export interface PhaseEntry {
  readonly name: PhaseName;
  readonly at: string;
  readonly ended_at: string | null;
}

export interface PhaseExtras {
  readonly until?: string;
  readonly next?: string;
}

const MAX_PHASES = 200;

/**
 * The list with `name` begun at `at`. The phase that was open ends at the same
 * moment, so nothing is left unnamed between two phases. Asking for the phase
 * already open changes nothing.
 */
export function appendPhase(list: readonly PhaseEntry[] | undefined, name: PhaseName, at: string): PhaseEntry[] {
  const prior = list ?? [];
  const open = prior.at(-1);
  if (open !== undefined && open.ended_at === null && open.name === name) return [...prior];
  const closed = prior.map((p, i) => (i === prior.length - 1 && p.ended_at === null ? { ...p, ended_at: at } : p));
  return [...closed, { name, at, ended_at: null }].slice(-MAX_PHASES);
}

/** The list with its open phase ended at `at`. */
export function closePhases(list: readonly PhaseEntry[] | undefined, at: string): PhaseEntry[] {
  return (list ?? []).map((p) => (p.ended_at === null ? { ...p, ended_at: at } : p));
}

/**
 * The phases a finished run's record keeps: what the live record had, then the
 * phases the run ended in, each at its moment, the last one left open only if
 * `open` says so (a run still waiting on its checks).
 */
export function finalPhases(
  list: readonly PhaseEntry[] | undefined,
  steps: readonly { readonly name: PhaseName; readonly at: string }[],
  endedAt: string,
  open = false,
): PhaseEntry[] {
  let out: PhaseEntry[] = [...(list ?? [])];
  for (const s of steps) out = appendPhase(out, s.name, s.at);
  return open ? out : closePhases(out, endedAt);
}

/**
 * The live record with its phase set, or null when it already says so (the same
 * name, until and next), so a repeated call writes nothing.
 */
export function withPhase<T extends object>(live: T, name: PhaseName, at: string, extras: PhaseExtras = {}): T | null {
  const now = (live as { phase?: unknown }).phase as PhaseNow | null | undefined;
  if (now !== null && now !== undefined && typeof now === "object" && now.name === name && now.until === extras.until && now.next === extras.next) return null;
  const phase: PhaseNow = { name, since: at, ...(extras.until === undefined ? {} : { until: extras.until }), ...(extras.next === undefined ? {} : { next: extras.next }) };
  return { ...live, phase, phases: appendPhase((live as { phases?: unknown }).phases as PhaseEntry[] | undefined, name, at) };
}

/**
 * The phase a run ends in, from what its finish decided: waiting on checks when
 * something is still to be judged, waiting on a person when it needs one,
 * blocked when it cannot go on until something changes, otherwise done.
 */
export function phaseAfter(next: string): PhaseName {
  switch (next) {
    case "verify":
    case "awaiting_gates":
    case "reverify":
    case "timed_out":
      return "waiting_on_checks";
    case "escalate":
      return "waiting_on_person";
    case "wait_sandbox":
      return "blocked";
    default:
      return "done";
  }
}

/**
 * The phases a run's record keeps when its finish decided `next`: the live
 * list, then the hand-over (from `handedAt`, when finishing began) and the phase
 * the run ends in. The last one stays open: it is where the run now stands.
 */
export function phasesAtFinish(list: readonly PhaseEntry[] | undefined, next: string, handedAt: string, endedAt: string): PhaseEntry[] {
  return finalPhases(list, [{ name: "handing_over", at: handedAt }, { name: phaseAfter(next), at: endedAt }], endedAt, true);
}

/** True when the last heartbeat is more than `seconds` older than `now`, or there is none. */
export function isStale(heartbeatAt: string | null | undefined, now: string | number | Date, seconds: number): boolean {
  if (heartbeatAt === null || heartbeatAt === undefined) return true;
  const beat = Date.parse(heartbeatAt);
  const at = now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(now);
  if (!Number.isFinite(beat) || !Number.isFinite(at)) return true;
  return at - beat > seconds * 1000;
}

/**
 * Set a run's phase: on its live record (read, changed and written as one
 * compare-and-swap, so two writers cannot lose each other's change), and, when
 * the run already has its record, on that too. Returns whether anything changed.
 * A run with neither record is left alone.
 */
export async function setPhase(gh: GitHub, runId: string, name: PhaseName, opts: PhaseExtras & { readonly at?: string } = {}): Promise<boolean> {
  const at = opts.at ?? new Date().toISOString();
  const extras: PhaseExtras = { ...(opts.until === undefined ? {} : { until: opts.until }), ...(opts.next === undefined ? {} : { next: opts.next }) };
  const data = new FactoryStore(gh).data;
  const liveChanged = await data.updateJson<Record<string, unknown>, boolean>(
    livePath(runId),
    (live) => {
      if (live === null) return { next: null, result: false };
      const next = withPhase(live, name, at, extras);
      return next === null ? { next: null, result: false } : { next: { ...next, updated_at: at }, result: true };
    },
    `run ${runId}: phase ${name}`,
  );
  const ranRecord = await data.read(runPath(runId)).catch(ifBroken("the run's record", null, "Its phase is not written there."));
  if (ranRecord === null) return liveChanged;
  const recChanged = await data.updateJson<Record<string, unknown>, boolean>(
    runPath(runId),
    (run) => {
      if (run === null) return { next: null, result: false };
      const list = run["phases"] as PhaseEntry[] | undefined;
      const appended = appendPhase(list, name, at);
      if (list !== undefined && JSON.stringify(list) === JSON.stringify(appended)) return { next: null, result: false };
      return { next: { ...run, phases: appended }, result: true };
    },
    `run ${runId}: phase ${name}`,
  );
  return liveChanged || recChanged;
}
