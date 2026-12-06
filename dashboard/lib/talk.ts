/**
 * The conversation about a request, read from its issue's comments.
 *
 * The factory writes each message as a comment it edits while it works: what it
 * is looking at, then what it says. The markers below are the ones the runner
 * writes (`talk-comment.ts`, `talk-agreement.ts`); everything a person typed on
 * GitHub or here is an ordinary comment.
 */

import type { IssueComment } from "./questions";

const FACTORY_MARK = "<!-- bsf:brainstorm -->";
const DATA_OPEN = "<!-- bsf:talk-data ";
const MORE_MARK = "<!-- bsf:talk-more -->";
const TEXT_OPEN = "<!-- bsf:talk-text -->";
const TEXT_CLOSE = "<!-- /bsf:talk-text -->";
const SUMMARY_MARK = "<!-- bsf:summary:";
const SUMMARY_DATA = "<!-- bsf:summary-data ";
const STATUS_MARK = "<!-- bsf:status:";

export interface Step {
  readonly kind: "tool" | "thought";
  readonly text: string;
}

export interface Summary {
  readonly version: number;
  readonly at: string;
  readonly build: string;
  readonly goal: string;
  readonly decisions: readonly string[];
  readonly left_out: readonly string[];
  readonly duplicate_of?: string;
}

export type TalkItem =
  | { readonly kind: "factory"; readonly id: number; readonly at: string; readonly steps: readonly Step[]; readonly text: string; readonly writing: boolean }
  | { readonly kind: "summary"; readonly id: number; readonly at: string; readonly summary: Summary }
  | { readonly kind: "person"; readonly id: number; readonly at: string; readonly by: string; readonly text: string }
  /** "/agree" or "/retry": something a person did rather than said. */
  | { readonly kind: "act"; readonly id: number; readonly at: string; readonly by: string; readonly act: "agree" | "retry"; readonly version: number | null; readonly note: string };

const isBot = (c: IssueComment): boolean => c.user?.type === "Bot" || /\[bot\]$/.test(c.user?.login ?? "");
const normal = (body: string): string => body.replace(/\r\n/g, "\n");
const unmarked = (body: string): string => body.replace(/<!--[\s\S]*?-->/g, "").trim();

function embedded<T>(body: string, open: string): T | null {
  const i = body.indexOf(open);
  if (i < 0) return null;
  const end = body.indexOf(" -->", i + open.length);
  if (end < 0) return null;
  try {
    return JSON.parse(body.slice(i + open.length, end)) as T;
  } catch {
    return null;
  }
}

function between(body: string): string {
  const i = body.indexOf(TEXT_OPEN);
  const j = body.lastIndexOf(TEXT_CLOSE);
  return i < 0 || j < i ? "" : body.slice(i + TEXT_OPEN.length, j).replace(/^\n/, "").replace(/\n$/, "");
}

/** The message text as it stands: without the caret or placeholder a comment shows while it is written. */
const settled = (text: string): string => text.replace(/ ▍$/, "").replace(/^_Writing…_$/, "");

export function parseTalk(comments: readonly IssueComment[]): readonly TalkItem[] {
  const out: TalkItem[] = [];
  for (const c of comments) {
    const body = normal(c.body);
    const base = { id: c.id, at: c.created_at };
    if (!isBot(c)) {
      const text = unmarked(body);
      if (text === "") continue;
      const command = /^\/(agree|retry)\b[ \t]*(?:v(\d+))?[ \t]*/i.exec(text);
      if (command !== null) {
        out.push({ ...base, kind: "act", by: c.user?.login ?? "someone", act: command[1]!.toLowerCase() as "agree" | "retry", version: command[2] === undefined ? null : Number(command[2]), note: text.slice(command[0].length).trim() });
      } else out.push({ ...base, kind: "person", by: c.user?.login ?? "someone", text });
      continue;
    }
    if (body.startsWith(STATUS_MARK)) continue;
    if (body.includes(SUMMARY_MARK)) {
      const s = embedded<Summary>(body, SUMMARY_DATA);
      if (s !== null) out.push({ ...base, kind: "summary", summary: s });
      continue;
    }
    if (body.startsWith(FACTORY_MARK) && body.includes(MORE_MARK)) {
      // The rest of a message too long for one comment.
      const last = out.map((x) => x.kind).lastIndexOf("factory");
      const head = out[last];
      if (head?.kind === "factory") out[last] = { ...head, text: `${head.text}\n${settled(between(body))}` };
      continue;
    }
    if (body.startsWith(FACTORY_MARK) && body.includes(TEXT_OPEN)) {
      const data = embedded<{ state?: string; steps?: Step[] }>(body, DATA_OPEN);
      out.push({ ...base, kind: "factory", steps: data?.steps ?? [], text: settled(between(body)), writing: data?.state === "writing" });
      continue;
    }
    // Anything else the factory said on the issue: a problem, a note.
    const text = unmarked(body);
    if (text !== "") out.push({ ...base, kind: "factory", steps: [], text, writing: false });
  }
  return out;
}

/** The last thing the factory put to the person, in words. */
export function lastAsked(items: readonly TalkItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const x = items[i]!;
    if (x.kind === "factory" && x.text !== "") return x.text;
    if (x.kind === "summary") return `Here's what I'll build: ${x.summary.build}`;
  }
  return null;
}

/** The newest summary, when nothing has been said back to it yet. */
export function openSummary(items: readonly TalkItem[]): Summary | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const x = items[i]!;
    if (x.kind === "person" || x.kind === "act") return null;
    if (x.kind === "summary") return x.summary;
  }
  return null;
}

/** True while the person's latest words have no whole answer yet. */
export function unanswered(items: readonly TalkItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const x = items[i]!;
    if (x.kind === "person" || x.kind === "act") return true;
    if (x.kind === "summary" || !x.writing) return false;
  }
  return false;
}

export interface Presence {
  /** live: something is happening now. wait: the factory waits for you. paused: no job is running. done: over. */
  readonly tone: "live" | "wait" | "paused" | "done";
  readonly text: string;
}

export interface Transcript {
  readonly state?: "writing" | "waiting" | "parking" | "parked" | "agreed" | "stopped";
  readonly agreed?: { readonly version: number; readonly by: string; readonly at: string };
}

/** A comment still marked as being written this long after anything could have written it was abandoned. */
const ABANDONED_MS = 6 * 3_600_000;

/**
 * What is happening in the conversation, in one line.
 *
 * input.items: the parsed comments, with anything sent from here and not yet confirmed at the end.
 * input.transcript: the factory's own record, or null before it has one.
 * input.listening: a job's heartbeat is fresh, so a reply is read within seconds.
 */
export function presence(input: { readonly items: readonly TalkItem[]; readonly transcript: Transcript | null; readonly listening: boolean; readonly closed?: boolean; readonly now?: Date }): Presence {
  const { items, transcript: t, listening } = input;
  const now = (input.now ?? new Date()).getTime();
  const last = items.at(-1);
  if (t?.agreed !== undefined) return { tone: "done", text: `Agreed by ${t.agreed.by}. The build takes it from here.` };
  if (t?.state === "stopped" || input.closed === true) return { tone: "done", text: "This conversation has ended." };
  const writing = [...items].reverse().find((x) => x.kind === "factory");
  if (writing?.kind === "factory" && writing.writing && now - Date.parse(writing.at) < ABANDONED_MS) {
    const step = writing.steps.filter((s) => s.kind === "tool").at(-1);
    return { tone: "live", text: writing.text === "" && step !== undefined ? step.text.replace(/`/g, "") : "Writing…" };
  }
  const unread = last === undefined || last.kind === "person" || last.kind === "act";
  if (t === null) return unread ? { tone: "live", text: "Starting. The factory is reading your request." } : { tone: "wait", text: "Waiting on you." };
  if (unread) return listening ? { tone: "live", text: "Reading your reply." } : { tone: "live", text: "Waking up to read your reply. About half a minute." };
  if (listening) return { tone: "wait", text: "Waiting on you. A reply is read within seconds." };
  return { tone: "paused", text: "Paused. Your reply wakes it in about half a minute." };
}

/** What changed from one summary to the next, in sentences. */
export function changes(before: Summary, after: Summary): readonly string[] {
  const out: string[] = [];
  if (before.build !== after.build) out.push("What gets built was reworded.");
  if (before.goal !== after.goal) out.push(`The finish line was: ${before.goal}`);
  const added = (a: readonly string[], b: readonly string[]) => b.filter((x) => !a.includes(x));
  for (const d of added(before.decisions, after.decisions)) out.push(`Now decided: ${d}`);
  for (const d of added(after.decisions, before.decisions)) out.push(`No longer decided: ${d}`);
  for (const d of added(before.left_out, after.left_out)) out.push(`Now left out: ${d}`);
  for (const d of added(after.left_out, before.left_out)) out.push(`Back in: ${d}`);
  return out;
}

/** The conversation's allowance: what the factory's settings name, or the runner's default of a dollar. Null before they are read. */
export function talkLimit(settings: string | null): number | null {
  if (settings === null) return null;
  const m = /^\s+brainstorm_usd:\s*([\d.]+)/m.exec(settings);
  return m === null ? 1 : Number(m[1]);
}
