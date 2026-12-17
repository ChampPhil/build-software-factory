/**
 * A request waiting for a usage limit to reset, in words a person reads once and gets.
 *
 * The runner writes the facts (`paused` on the work item: when it tries again, one plain sentence, how many
 * stops); this turns them into the same calm lines on every screen. A pause is neither a block nor an error:
 * nothing is wrong and nothing is asked of the person, who may press "Continue now" to skip the wait.
 */
import { pausedDueAt, type PausedInfo } from "@bsf/shared";

/** What a record needs to be seen as paused: queued, with the pause the runner saved. */
export interface MaybePaused {
  readonly status?: string | undefined;
  readonly paused?: PausedInfo | undefined;
  readonly updated_at?: string | undefined;
}

/** The status the dashboard shows for a paused request. The runner keeps it `queued` and sets `paused`. */
export const PAUSED_STATUS = "paused";

export const isPausedItem = (item: MaybePaused | null | undefined): item is MaybePaused & { readonly paused: PausedInfo; readonly updated_at: string } =>
  item != null && item.status === "queued" && item.paused !== undefined && item.updated_at !== undefined;

/** The status to show for a record: `paused` when it is, else its own. */
export const viewStatus = (item: MaybePaused & { readonly status: string }): string => (isPausedItem(item) ? PAUSED_STATUS : item.status);

/**
 * The runner's sentence says the reset time in UTC ("(around 3 pm UTC)"), because it cannot know where the
 * person is. Here the time is said in their own clock instead, so that clause is taken off to say it once.
 */
export function pausedSentenceOf(paused: Pick<PausedInfo, "reason_plain">): string {
  return paused.reason_plain.replace(/\s*\([^()]*\bUTC\)/i, "").replace(/\s+\./g, ".").trim();
}

function clockWords(d: Date, zone: string | undefined): string {
  const opts: Intl.DateTimeFormatOptions = { hour: "numeric", ...(d.getMinutes() === 0 ? {} : { minute: "2-digit" }), ...(zone === undefined ? {} : { timeZone: zone }) };
  return d.toLocaleTimeString("en-US", opts).replace(/\s*(AM|PM)/i, (_m, ap: string) => ` ${ap.toLowerCase()}`);
}

const dayKey = (d: Date, zone: string | undefined): string =>
  d.toLocaleDateString("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(zone === undefined ? {} : { timeZone: zone }) });

/**
 * When it carries on, in the person's own time: "continues around 3 pm", "continues tomorrow around 3 pm",
 * "continues Fri 19 Dec around 3 pm", or, when the tool gave no time, "tries again in about 2 hours".
 *
 * item: the paused record (its `updated_at` anchors the growing gaps when no time was given).
 * now: the clock. zone: an IANA zone, for tests; a person's own zone otherwise.
 */
export function pausedWhen(item: { readonly paused: PausedInfo; readonly updated_at: string }, now: Date, zone?: string): string {
  const due = pausedDueAt(item);
  if (!Number.isFinite(due)) return "tries again soon";
  const left = due - now.getTime();
  if (item.paused.until === null) {
    const hours = Math.ceil(left / 3_600_000);
    return hours <= 1 ? "tries again within the hour" : `tries again in about ${hours} hours`;
  }
  if (left <= 60_000) return "continues any moment now";
  const at = new Date(due);
  const clock = clockWords(at, zone);
  if (dayKey(at, zone) === dayKey(now, zone)) return `continues around ${clock}`;
  const tomorrow = new Date(now.getTime() + 86_400_000);
  if (dayKey(at, zone) === dayKey(tomorrow, zone)) return `continues tomorrow around ${clock}`;
  const day = at.toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short", ...(zone === undefined ? {} : { timeZone: zone }) });
  return `continues ${day.replace(",", "")} around ${clock}`;
}

/** The two lines a screen shows: why, and when. */
export function pausedLines(item: { readonly paused: PausedInfo; readonly updated_at: string }, now: Date, zone?: string): { readonly sentence: string; readonly when: string } {
  return { sentence: pausedSentenceOf(item.paused), when: pausedWhen(item, now, zone) };
}

/** A guardrail protects a change that was made: only a passing result suggests one, and never while the request waits for a limit. */
export const suggestsGuardrail = (outcome: string, paused: boolean): boolean => outcome === "passed" && !paused;

/** One short line for a list: "Paused, continues around 3 pm". */
export const pausedShort = (item: { readonly paused: PausedInfo; readonly updated_at: string }, now: Date, zone?: string): string =>
  `Paused, ${pausedWhen(item, now, zone)}`;
