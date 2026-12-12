import { spawnSync } from "node:child_process";

/**
 * Is an attached artifact honest? Not how much proof there is, but whether the
 * piece that is attached shows something. A recording that is one frozen frame
 * and a screenshot of a blank page are proof-shaped and prove nothing (the
 * frozen video on PR #123 was 91% one still frame).
 *
 * Everything that judges is a pure function over text or bytes; the thin
 * runners below only fetch that input.
 */

/** A recording this frozen is mostly one still frame. */
export const FROZEN_FRACTION_LIMIT = 0.5;
/** A single freeze longer than this is dead time on the tape. */
export const FROZEN_STRETCH_LIMIT_SECONDS = 10;
/** The shortest freeze ffmpeg reports (freezedetect `d`). */
export const FREEZE_MIN_SECONDS = 2;
/** An image where one colour covers more than this share is blank. */
export const BLANK_FRACTION_LIMIT = 0.99;

/* ----------------------------------------------------------- frozen frames */

export interface FrozenStretch {
  readonly start: number;
  readonly seconds: number;
}

export interface FreezeReport {
  readonly stretches: readonly FrozenStretch[];
  readonly totalSeconds: number;
  readonly frozenSeconds: number;
  readonly frozenFraction: number;
  readonly longestSeconds: number;
}

/** The stretches in ffmpeg's `freezedetect` log (stderr of a run with `-f null`). */
export function parseFreezedetect(text: string, durationSeconds: number): FreezeReport {
  const stretches: FrozenStretch[] = [];
  let start: number | null = null;
  let duration: number | null = null;
  const close = (): void => {
    if (start !== null) stretches.push({ start, seconds: duration ?? Math.max(0, durationSeconds - start) });
    start = null;
    duration = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const m = /lavfi\.freezedetect\.freeze_(start|duration|end):\s*(-?[\d.]+)/.exec(line);
    if (m === null) continue;
    const v = Number(m[2]);
    if (!Number.isFinite(v)) continue;
    if (m[1] === "start") {
      close();
      start = v;
    } else if (m[1] === "duration") duration = v;
    else {
      if (duration === null && start !== null) duration = Math.max(0, v - start);
      close();
    }
  }
  close(); // a freeze still running when the recording ended
  const frozenSeconds = stretches.reduce((a, s) => a + s.seconds, 0);
  const longestSeconds = stretches.reduce((a, s) => Math.max(a, s.seconds), 0);
  const frozenFraction = durationSeconds > 0 ? Math.min(1, frozenSeconds / durationSeconds) : 0;
  return { stretches, totalSeconds: durationSeconds, frozenSeconds, frozenFraction, longestSeconds };
}

/** The plain-words problem, or null when the recording is fine. */
export function frozenProblem(file: string, r: FreezeReport): string | null {
  const mostly = r.frozenFraction >= FROZEN_FRACTION_LIMIT;
  const long = r.longestSeconds > FROZEN_STRETCH_LIMIT_SECONDS;
  if (!mostly && !long) return null;
  const pct = Math.round(r.frozenFraction * 100);
  const longest = r.longestSeconds.toFixed(1);
  const lead = mostly
    ? `the recording is mostly one still frame (${pct}% frozen, longest ${longest} s)`
    : `the recording sits on one still frame for ${longest} s (${pct}% frozen overall)`;
  return `${file}: ${lead}; re-record the journey only, or trim the dead time`;
}

/** Run ffmpeg's freezedetect on a video. Null when ffmpeg could not read it. */
export function detectFrozen(file: string, durationSeconds: number): FreezeReport | null {
  const r = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-nostats", "-i", file, "-map", "0:v:0", "-vf", `freezedetect=n=-60dB:d=${FREEZE_MIN_SECONDS}`, "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 300_000 },
  );
  if (r.status !== 0) return null;
  return parseFreezedetect(`${r.stdout ?? ""}\n${r.stderr ?? ""}`, durationSeconds);
}

/** Words that name the program's insides, not what a person sees: `mobile_390_waitlist`, `order_items_v2`. */
const INSIDE_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/;

/** The plain-words problem when a caption names an internal identifier, or null. */
export function captionProblem(line: string): string | null {
  const m = INSIDE_NAME.exec(line);
  if (m === null) return null;
  return `the line says "${m[0]}", which is a name from inside the program, not something a person sees. Say what the picture shows in everyday words.`;
}

/* ---------------------------------------------------------------- currency */

export const EVIDENCE_CURRENT = "taken at the final code";
export const EVIDENCE_STALE = "taken earlier; the code changed since";

/** A label, not a gate: how current a piece of evidence is. Null when either commit is unknown. */
export function evidenceCurrency(takenAtSha: string | undefined | null, headSha: string | undefined | null): string | null {
  if (!takenAtSha || !headSha) return null;
  const a = takenAtSha.toLowerCase();
  const b = headSha.toLowerCase();
  return a.startsWith(b) || b.startsWith(a) ? EVIDENCE_CURRENT : EVIDENCE_STALE;
}
