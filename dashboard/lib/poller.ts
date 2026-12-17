/**
 * How the dashboard asks GitHub for the same thing again and again.
 *
 * GitHub lets one person make 5,000 requests an hour. A page that asks for a
 * record every second and a half, and keeps asking after that record is gone,
 * spends that allowance on nothing. This file is the one place that decides
 * how often to ask:
 *
 *  - A record that is there is asked for at its normal pace.
 *  - A record that is not there (or an answer that failed) is asked for less
 *    and less often: 3 seconds, then 10, then 30, then once a minute.
 *  - A record that is known to be finished is not asked for again.
 *  - The first good answer puts the normal pace back.
 */

/** The waits after one, two, three, four or more answers in a row that found nothing. */
export const BACKOFF_MS: readonly number[] = [3_000, 10_000, 30_000, 60_000];

/** What one look at the record found. */
export type PollOutcome = "found" | "missing" | "failed" | "finished";

/**
 * How long to wait before the next look.
 *
 * everyMs: the normal pace.
 * misses: how many looks in a row found nothing or failed.
 * schedule: the waits to step through, shortest first.
 * Returns the normal pace, or the matching wait when that is longer.
 */
export function nextDelay(everyMs: number, misses: number, schedule: readonly number[] = BACKOFF_MS): number {
  if (misses <= 0 || schedule.length === 0) return everyMs;
  return Math.max(everyMs, schedule[Math.min(misses, schedule.length) - 1] ?? everyMs);
}

export interface Poller {
  /** Look now, then keep looking until stopped or the record is finished. */
  readonly start: () => void;
  /** Stop asking. Safe to call twice. */
  readonly stop: () => void;
}

export interface PollerTimers {
  readonly set: (fn: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const REAL_TIMERS: PollerTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Looks, waits, looks again, without ever overlapping two looks.
 *
 * step: makes one look and says what it found.
 * everyMs: the normal pace.
 * schedule: the waits after nothing was found; defaults to BACKOFF_MS.
 * timers: for tests; defaults to the real clock.
 */
export function createPoller(
  step: () => Promise<PollOutcome>,
  everyMs: number,
  schedule: readonly number[] = BACKOFF_MS,
  timers: PollerTimers = REAL_TIMERS,
): Poller {
  let stopped = false;
  let handle: unknown = null;
  let misses = 0;

  const loop = async (): Promise<void> => {
    handle = null;
    if (stopped) return;
    let outcome: PollOutcome;
    try {
      outcome = await step();
    } catch {
      outcome = "failed";
    }
    if (stopped || outcome === "finished") return;
    misses = outcome === "found" ? 0 : misses + 1;
    handle = timers.set(() => void loop(), nextDelay(everyMs, misses, schedule));
  };

  return {
    start: () => {
      stopped = false;
      void loop();
    },
    stop: () => {
      stopped = true;
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
  };
}
