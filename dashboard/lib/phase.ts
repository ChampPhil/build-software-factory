/**
 * Purpose:
 *   The "now" of a run in plain words. The runner writes one named phase at every hand-off
 *   (`live/<run>.json` `phase`, and `phases` on the finished run record); this file turns that into
 *   the sentence every screen shows between stations ("Spec done. Waiting for a runner to start
 *   Build, 1m 10s"), decides whether a run is still reporting, and totals time per phase. Nothing
 *   here infers a phase: if the writer did not set one, the helpers say so by returning null.
 *
 * Exports:
 *   - `LIVE_HEARTBEAT_SEC`: how recent a heartbeat must be for a run to be called live.
 *   - `phaseOf`, `nowWording`, `heartbeatState`, `elapsedText`, `phaseTimes`, `PHASE_LABEL`.
 */
import type { LiveFile, LivePhase, PhaseName, RunPhase } from "./types";
import { pathFor, stationName } from "./view";

/** A run is LIVE only while its last heartbeat is no older than this. Past it the screen says how long it has been quiet. */
export const LIVE_HEARTBEAT_SEC = 120;

export const PHASE_LABEL: Readonly<Record<PhaseName, string>> = {
  waiting_for_runner: "Waiting for a runner",
  starting_up: "Starting up",
  working: "Working",
  handing_over: "Handing over",
  waiting_on_checks: "Waiting on checks",
  waiting_on_person: "Waiting on a person",
  paused: "Paused",
  blocked: "Blocked",
  done: "Done",
};

const NAMES = new Set<string>(Object.keys(PHASE_LABEL));

/** The structured phase of a live record, or null when it has none (older records carry free text). */
export function phaseOf(live: Pick<LiveFile, "phase">): LivePhase | null {
  const p = live.phase;
  if (p === null || p === undefined || typeof p === "string") return null;
  return NAMES.has(p.name) && typeof p.since === "string" ? p : null;
}

/** "1m 10s", "45s", "2h 5m": exact enough to watch tick, unlike the rounded `dur`. */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** The stations of a pipeline in order, and where `step` sits in them. A gate step maps to the gate station. */
function placeOf(live: Pick<LiveFile, "pipeline" | "step">, requestKind?: string | null): { path: readonly string[]; at: number } {
  const path = pathFor(live.pipeline, requestKind);
  return { path, at: path.indexOf(live.step) };
}

/**
 * The sentence for "what is it doing right now", or null when the record has no phase.
 *
 * `live.step` is the station the phase belongs to: the one being waited for, started, worked on or
 * handed on from. The station before it in the pipeline's path is the one that just finished.
 *
 * live: the live record. now: ms since the epoch. requestKind: the request's kind, for the station names.
 */
export function nowWording(live: LiveFile, now: number, requestKind?: string | null): string | null {
  const phase = phaseOf(live);
  if (phase === null) return null;
  const { path, at } = placeOf(live, requestKind);
  const here = stationName(live.step, requestKind);
  const prev = at > 0 ? stationName(path[at - 1] ?? "", requestKind) : null;
  const next = phase.next !== undefined && phase.next !== "" ? stationName(phase.next, requestKind) : at >= 0 && at < path.length - 1 ? stationName(path[at + 1] ?? "", requestKind) : null;
  const t = elapsedText(now - Date.parse(phase.since));
  switch (phase.name) {
    case "waiting_for_runner":
      return `${prev !== null ? `${prev} done. ` : ""}Waiting for a runner to start ${here}, ${t}`;
    case "starting_up":
      return `Starting up ${here} (checkout, installs, the sandbox), ${t}`;
    case "working":
      return `${here} is working, ${t}`;
    case "handing_over":
      return `${here} done. Handing over${next !== null ? ` to ${next}` : ""}, ${t}`;
    case "waiting_on_checks":
      return `${here} done. Waiting on the repository's checks, ${t}`;
    case "waiting_on_person":
      return `Waiting on you, ${t}`;
    case "paused": {
      const until = phase.until === undefined ? NaN : Date.parse(phase.until);
      return Number.isFinite(until) ? `Paused by a rate limit for ${elapsedText(until - now)} more` : `Paused by a rate limit, ${t}`;
    }
    case "blocked":
      return `Blocked at ${here}, ${t}`;
    case "done":
      return "Done";
  }
}

/** Whether a run is still reporting. `quietSec` is how long since its last heartbeat. */
export function heartbeatState(heartbeatAt: string | null | undefined, now: number): { live: boolean; quietSec: number | null; text: string } {
  const t = heartbeatAt == null ? NaN : Date.parse(heartbeatAt);
  if (!Number.isFinite(t)) return { live: false, quietSec: null, text: "no update yet" };
  const quietSec = Math.max(0, Math.round((now - t) / 1000));
  if (quietSec <= LIVE_HEARTBEAT_SEC) return { live: true, quietSec, text: "live" };
  const min = Math.floor(quietSec / 60);
  return { live: false, quietSec, text: `no update for ${min} min` };
}

/** How long a finished run spent in each phase, in the order they happened. An open last phase has no end and is left out. */
export function phaseTimes(phases: readonly RunPhase[] | undefined): readonly { name: PhaseName; label: string; ms: number }[] {
  const out: { name: PhaseName; label: string; ms: number }[] = [];
  for (const p of phases ?? []) {
    if (p.ended_at === null) continue;
    const ms = Date.parse(p.ended_at) - Date.parse(p.at);
    if (!Number.isFinite(ms) || ms < 0) continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.name === p.name) last.ms += ms;
    else out.push({ name: p.name, label: PHASE_LABEL[p.name] ?? p.name, ms });
  }
  return out;
}

/**
 * Gaps in a run's phases: stretches between one phase's end and the next one's start longer than
 * `tolerantMs` where no phase is named. A finished station followed by a silent gap is the bug this
 * exists to catch.
 */
export function phaseGaps(phases: readonly RunPhase[], tolerantMs = 5_000): readonly { from: string; to: string; ms: number }[] {
  const out: { from: string; to: string; ms: number }[] = [];
  for (let i = 0; i + 1 < phases.length; i++) {
    const a = phases[i]!;
    const b = phases[i + 1]!;
    if (a.ended_at === null) continue;
    const ms = Date.parse(b.at) - Date.parse(a.ended_at);
    if (Number.isFinite(ms) && ms > tolerantMs) out.push({ from: a.ended_at, to: b.at, ms });
  }
  return out;
}
