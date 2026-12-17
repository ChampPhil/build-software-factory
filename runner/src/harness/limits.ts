import type { HarnessDriverId, UsageLimit } from "@bsf/shared";

/**
 * How each subscription tool tells the factory that its usage limit was reached.
 *
 * Every driver fills `UsageLimit` from its OWN tool's output, in the form that tool really uses:
 *  - claude-code: in `--output-format stream-json` the tool prints `{"type":"rate_limit_event","rate_limit_info":
 *    {"status":"allowed|allowed_warning|rejected","resetsAt":<epoch seconds>,"rateLimitType":"five_hour|seven_day|..."}}`
 *    (Claude Code CLI 2.1.x; seen in Untether's stream-json cheatsheet and the octopush/persona issues that read it).
 *    The final `result` event then has `is_error: true` and, for an API 429, `api_error_status: 429`. The text form
 *    is "You've hit your limit · resets 3pm (Europe/London)" (older versions: "Claude AI usage limit reached|<epoch>").
 *  - codex: `codex exec --json` prints `{"type":"error","message":...}` and `turn.failed` with only a message. The
 *    message reads "You've hit your usage limit. ... try again at 3:04 PM." or "... at Oct 9th, 2026 11:19 PM."
 *    (agent-grounds/rhei#471, agentmuxai/agentmux#5520). The structured reset time is dropped by `exec --json`,
 *    so it is read out of the text, and may be missing.
 *  - copilot: a monthly allowance ("You have exceeded your premium request allowance", HTTP 402 `quota_exceeded`)
 *    resets on the 1st of each month at 00:00:00 UTC (github/docs, "GitHub Copilot premium requests"). A short
 *    "Too many requests" / "rate limited" answer is a burst that clears in minutes.
 *  - antigravity (the Gemini tool family): HTTP 429 `RESOURCE_EXHAUSTED`, "Your quota will reset after 2h30m5s" or a
 *    `retryDelay` of "37s". A quota id with `PerMinute` is a burst; `PerDay` is a window (google-gemini/gemini-cli#17906, #10925).
 *
 * The shared word-match in `genericLimit` is only the fallback for a driver that cannot tell.
 */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Milliseconds the zone is ahead of UTC at one instant. */
function zoneOffsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(at));
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** The instant a wall-clock time has in a zone; the machine's own zone when none is named. */
function wallTimeToInstant(y: number, mo: number, d: number, h: number, mi: number, timeZone: string | null): number | null {
  if (timeZone === null) return new Date(y, mo, d, h, mi, 0, 0).getTime();
  try {
    const guess = Date.UTC(y, mo, d, h, mi, 0, 0);
    let at = guess - zoneOffsetMs(guess, timeZone);
    at = guess - zoneOffsetMs(at, timeZone);
    return at;
  } catch {
    return null;
  }
}

function to24(hour: number, meridiem: string | undefined): number {
  if (!meridiem) return hour;
  const pm = meridiem.toLowerCase() === "pm";
  return (hour % 12) + (pm ? 12 : 0);
}

/**
 * A reset time written in words, such as "3pm (Europe/London)", "3:04 PM" or "Oct 9th, 2026 11:19 PM".
 * A time with no date means the next time the clock reads that. A time with no zone is read in the machine's own zone,
 * because that is the zone the tool printed it in.
 */
export function parseResetClock(text: string, now: Date = new Date()): string | null {
  const zoneMatch = /\(([A-Za-z]+(?:\/[A-Za-z_+\-0-9]+)+|UTC|GMT)\)/.exec(text);
  const timeZone = zoneMatch?.[1] ?? null;
  const dated = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?:,?\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?/i.exec(text);
  const clock = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(text);
  if (dated && (dated[4] !== undefined || clock === null)) {
    const mo = MONTHS.indexOf(dated[1]!.toLowerCase());
    const day = Number(dated[2]);
    const hour = dated[4] !== undefined ? to24(Number(dated[4]), dated[6]) : 0;
    const minute = dated[5] !== undefined ? Number(dated[5]) : 0;
    let year = dated[3] !== undefined ? Number(dated[3]) : now.getUTCFullYear();
    let at = wallTimeToInstant(year, mo, day, hour, minute, timeZone);
    if (at !== null && dated[3] === undefined && at < now.getTime() - 24 * 3600_000) {
      year += 1;
      at = wallTimeToInstant(year, mo, day, hour, minute, timeZone);
    }
    return at === null ? null : toIso(at);
  }
  if (clock) {
    const hour = to24(Number(clock[1]), clock[3]);
    const minute = clock[2] !== undefined ? Number(clock[2]) : 0;
    // Today's date as seen in the zone the tool used.
    const dayIn = (ms: number): { y: number; m: number; d: number } => {
      if (timeZone === null) { const x = new Date(ms); return { y: x.getFullYear(), m: x.getMonth(), d: x.getDate() }; }
      try {
        const p = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(ms));
        const n = (t: string): number => Number(p.find((q) => q.type === t)?.value ?? "0");
        return { y: n("year"), m: n("month") - 1, d: n("day") };
      } catch { const x = new Date(ms); return { y: x.getUTCFullYear(), m: x.getUTCMonth(), d: x.getUTCDate() }; }
    };
    const today = dayIn(now.getTime());
    let at = wallTimeToInstant(today.y, today.m, today.d, hour, minute, timeZone);
    if (at === null) return null;
    if (at <= now.getTime()) {
      const tomorrow = dayIn(now.getTime() + 24 * 3600_000);
      at = wallTimeToInstant(tomorrow.y, tomorrow.m, tomorrow.d, hour, minute, timeZone);
    }
    return at === null ? null : toIso(at);
  }
  return null;
}

/** A length of time such as "2h30m5s", "37s", "90 seconds" or "5 minutes", in milliseconds. */
export function parseDurationMs(text: string): number | null {
  const compact = /\b(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?)?\b/i.exec(text.trim());
  if (compact && (compact[1] || compact[2] || compact[3]) && compact[0].trim() !== "") {
    return (Number(compact[1] ?? 0) * 3600 + Number(compact[2] ?? 0) * 60 + Number(compact[3] ?? 0)) * 1000;
  }
  return null;
}

function inFromNow(ms: number, now: Date): string {
  return toIso(now.getTime() + ms);
}

/** The reset a message states, in whatever words it uses, or null when it states none. */
function resetFromWords(text: string, now: Date): string | null {
  const epoch = /usage limit reached\|(\d{9,13})/i.exec(text);
  if (epoch) return epochToIso(Number(epoch[1]));
  const after = /(?:reset|try again|retry)(?:s)?\s+(?:after|in)\s+((?:\d+\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*)+)/i.exec(text);
  if (after) {
    const ms = parseDurationMs(after[1]!);
    if (ms !== null) return inFromNow(ms, now);
  }
  const delay = /retry[_ ]?(?:delay|after)["']?\s*[:=]?\s*["']?(\d+(?:\.\d+)?)\s*(s|ms)?/i.exec(text);
  if (delay) return inFromNow(Number(delay[1]) * (delay[2] === "ms" ? 1 : 1000), now);
  const when = /(?:resets?|try again at|available again at|reset at)\s+(?:on\s+)?([^.\n|]+)/i.exec(text);
  if (when) return parseResetClock(when[1]!, now);
  return null;
}

function epochToIso(n: number): string {
  // Seconds from the tool; a value this large can only be milliseconds.
  return toIso(n > 1e11 ? n : n * 1000);
}

const GENERIC_LIMIT = /rate[ _-]?limit|usage limit|hit your (?:[\w-]+ )?limit|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota|too many requests|resource_exhausted|premium request allowance|\b429\b/i;

/** Whether some text looks like a usage or rate limit at all. */
export function looksLikeLimit(text: string): boolean {
  return GENERIC_LIMIT.test(text);
}

/** The fallback for a tool that cannot tell: any limit-looking text, with a reset time only when the words give one. */
export function genericLimit(text: string, now: Date = new Date()): UsageLimit | null {
  if (!GENERIC_LIMIT.test(text)) return null;
  return { resetsAt: resetFromWords(text, now) };
}

/** What the Claude Code stream said about a limit. */
export interface ClaudeStreamFacts {
  /** The `rate_limit_info` of the last `rate_limit_event` whose status was "rejected". */
  readonly rejected?: { readonly resetsAt?: number | string | null; readonly rateLimitType?: string | null } | null;
  /** Set when the final `result` event was an error. */
  readonly resultError?: { readonly status?: number | string | null; readonly text?: string } | null;
}

export function parseClaudeLimit(facts: ClaudeStreamFacts, text: string, now: Date = new Date()): UsageLimit | null {
  if (facts.rejected) {
    const at = facts.rejected.resetsAt;
    const resetsAt = typeof at === "number" ? epochToIso(at) : typeof at === "string" && /^\d+$/.test(at) ? epochToIso(Number(at)) : typeof at === "string" ? at : null;
    const kind = facts.rejected.rateLimitType && /five_hour|seven_day|opus|sonnet|overage/i.test(facts.rejected.rateLimitType) ? "window" : undefined;
    return { resetsAt, ...(kind ? { kind } : {}) };
  }
  const status = facts.resultError?.status;
  const combined = `${facts.resultError?.text ?? ""}\n${text}`;
  if (/hit your (?:[\w-]+ )?limit|usage limit reached/i.test(combined)) {
    return { resetsAt: resetFromWords(combined, now), kind: "window" };
  }
  if (status === 429 || status === "429") return { resetsAt: resetFromWords(combined, now), kind: "burst" };
  return null;
}

export function parseCodexLimit(text: string, now: Date = new Date()): UsageLimit | null {
  if (/hit your usage limit|usage[_ ]limit[_ ]reached|usage limit/i.test(text)) {
    return { resetsAt: resetFromWords(text, now), kind: "window" };
  }
  if (/too many requests|rate limit|\b429\b/i.test(text)) return { resetsAt: resetFromWords(text, now), kind: "burst" };
  return null;
}

export function parseCopilotLimit(text: string, now: Date = new Date()): UsageLimit | null {
  if (/premium request allowance|quota_exceeded|monthly (?:quota|limit|allowance)|AI credits? (?:limit|are exhausted)/i.test(text)) {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
    return { resetsAt: resetFromWords(text, now) ?? toIso(next.getTime()), kind: "window" };
  }
  if (/too many requests|rate[ -]?limit|\b429\b/i.test(text)) return { resetsAt: resetFromWords(text, now), kind: "burst" };
  return null;
}

export function parseAntigravityLimit(text: string, now: Date = new Date()): UsageLimit | null {
  if (!/resource_exhausted|quota (?:exceeded|exhausted)|exceeded your current quota|rate[ -]?limit|too many requests|\b429\b/i.test(text)) return null;
  const perMinute = /PerMinute/i.test(text);
  const perDay = /PerDay/i.test(text);
  const reset = resetFromWords(text, now);
  if (reset !== null) return { resetsAt: reset, kind: perMinute ? "burst" : "window" };
  if (perDay) {
    // Daily quotas reset at midnight Pacific time (Gemini API rate-limit documentation).
    const ms = wallTimeToInstant(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, "America/Los_Angeles");
    return { resetsAt: ms === null ? null : toIso(ms), kind: "window" };
  }
  return { resetsAt: null, kind: perMinute ? "burst" : undefined } as UsageLimit;
}

/** The parser for a driver's own wording, then the shared fallback. Null when the text is not a limit. */
export function limitFromText(driver: HarnessDriverId, text: string, now: Date = new Date()): UsageLimit | null {
  switch (driver) {
    case "codex": return parseCodexLimit(text, now) ?? genericLimit(text, now);
    case "copilot": return parseCopilotLimit(text, now) ?? genericLimit(text, now);
    case "antigravity": return parseAntigravityLimit(text, now) ?? genericLimit(text, now);
    case "claude-code": return parseClaudeLimit({}, text, now) ?? genericLimit(text, now);
    default: return genericLimit(text, now);
  }
}

/** The gaps tried one after another when a tool gives no reset time. */
export const GROWING_GAPS_HOURS: readonly number[] = [1, 2, 4, 8];

/** When to try again. The tool's own time when it gave one (plus a minute so it has really reset), else a growing gap. */
export function resumeAt(limit: UsageLimit, hits: number, now: Date): string {
  if (limit.resetsAt !== null) {
    const t = Date.parse(limit.resetsAt);
    if (Number.isFinite(t)) return toIso(Math.max(t, now.getTime()) + 60_000);
  }
  if (limit.kind === "burst" && hits <= 1) return toIso(now.getTime() + 10 * 60_000);
  const gap = GROWING_GAPS_HOURS[Math.min(Math.max(hits, 1), GROWING_GAPS_HOURS.length) - 1]!;
  return toIso(now.getTime() + gap * 3600_000);
}

const DRIVER_NAME: Record<HarnessDriverId, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
  opencode: "The coding tool",
};

/** "around 3 pm", or "later today"/"tomorrow" when that reads better. Clock times are UTC, said as such. */
export function describeWhen(until: string | null, now: Date): string {
  if (until === null) return "soon";
  const t = new Date(until);
  const hh = t.getUTCHours();
  const mm = t.getUTCMinutes();
  const clock = `${hh % 12 === 0 ? 12 : hh % 12}${mm >= 10 ? `:${String(mm).padStart(2, "0")}` : mm > 0 ? `:0${mm}` : ""} ${hh < 12 ? "am" : "pm"} UTC`;
  const sameDay = t.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
  if (sameDay) return `around ${clock}`;
  const diffDays = Math.round((Date.parse(t.toISOString().slice(0, 10)) - Date.parse(now.toISOString().slice(0, 10))) / 86_400_000);
  if (diffDays === 1) return `tomorrow around ${clock}`;
  return `on ${t.toISOString().slice(0, 10)} around ${clock}`;
}

/** The one plain sentence a person reads while work waits for a limit. No error text, no tool jargon. */
export function pausedSentence(driver: HarnessDriverId, until: string | null, now: Date): string {
  const who = DRIVER_NAME[driver];
  return until === null
    ? `${who}'s usage limit was reached. The factory carries on by itself and tries again every few hours.`
    : `${who}'s usage limit was reached. The factory carries on by itself when it resets (${describeWhen(until, now)}).`;
}
