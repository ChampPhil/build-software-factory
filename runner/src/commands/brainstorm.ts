/**
 * The record of the conversation that happens before any code is written.
 *
 * A request arrives as a sentence or two, and the gap between what someone
 * wrote and what they meant is where most wasted work comes from. So it is
 * talked through first (commands/talk-agent.ts), and ends in a summary the
 * person agrees to. This is that conversation, kept in full: every turn, what
 * the factory looked at while writing it, each version of the summary, and the
 * agreement. The spec stage reads it; nothing is built without the agreement.
 */

import type { GitHub } from "../lib/github.js";
import { FactoryStore } from "../lib/store.js";
import { assertValid } from "../lib/schema.js";
import { redact } from "./mine.js";
import { untrustedBlock } from "../lib/untrusted.js";
import { summaryText, type Summary } from "./talk-agreement.js";

export const brainstormPath = (workItem: string): string => `brainstorms/${workItem}.json`;

export interface BrainstormTurn {
  readonly at: string;
  readonly who: "factory" | "person";
  readonly text: string;
  /** The GitHub comment this turn came from: one comment is recorded once. */
  readonly comment?: number;
  readonly login?: string;
  /** What the factory looked at and thought about while writing the turn. */
  readonly activity?: readonly { readonly kind: "tool" | "thought"; readonly text: string }[];
}

/**
 * A reading of an ambiguous request: the problem it might be, the word for
 * that problem, and the sign that separates it from the other readings.
 *
 * Recorded because "which of these is it?" is a better opening question than
 * any open one. It is the one question only the person can answer, the answer
 * redirects everything downstream, and it costs them a glance rather than an
 * essay.
 */
export interface Reading {
  readonly problem: string;
  readonly term: string;
  readonly tells_it_apart: string;
}

/** One expert word, and what having it lets somebody ask for. */
export interface FrameTerm {
  readonly term: string;
  readonly means: string;
  /** The part of what they actually said that this word names. */
  readonly names: string;
  /** A project, paper or system that uses it this way. Unverified. */
  readonly prior_art?: string;
  /** What this word lets someone ask for that they could not before. */
  readonly unlocks: string;
}

/** A field that solved this shape of problem under other names. */
export interface Neighbor {
  readonly field: string;
  readonly carries_over: string;
  /** Where the analogy fails. Required: one with no stated limit gets over-applied. */
  readonly breaks_down: string;
  readonly terms?: readonly string[];
}

/**
 * The expert words for what is being asked.
 *
 * A request filed in vague words gets built in vague words, and the one thing
 * that reliably changes that is naming it. So the conversation works out what
 * this *is* before it starts asking about details.
 *
 * This is taught to the person, not kept from them. The naming has to reach
 * whoever filed the request, or every later question lands on somebody with no
 * word for the thing being asked about, and their answers are guesses — which
 * is the failure the frame exists to prevent. It is posted as a turn and never
 * as a gate: they take the vocabulary or they just answer the question at the
 * end of it.
 *
 * The spec stage reads it too, and is the only stage that *can* confirm any of
 * it: the conversation has no research egress. Everything here is the
 * conversation's unverified claim until that stage checks it.
 */
export interface Frame {
  readonly readings?: readonly Reading[];
  readonly reading_taken?: string;
  readonly named?: string;
  readonly terms?: readonly FrameTerm[];
  readonly neighbors?: readonly Neighbor[];
  readonly unmentioned?: readonly string[];
}

export interface Brainstorm {
  /** brainstorm/1 was the conversation held inside a run; /2 is the live chat. */
  readonly schema: "brainstorm/1";
  readonly work_item: string;
  readonly turns: readonly BrainstormTurn[];
  /**
   * What the factory believes is being asked, in its own words.
   *
   * Played back to the person every few turns and corrected by them. When
   * this can be written without filling anything in, the conversation is
   * over — that is the end condition, rather than a number of turns.
   */
  readonly understood: string | null;
  /** Questions the factory still has. Empty is what "enough" looks like. */
  readonly open: readonly string[];
  /** The expert words for what is being asked. See {@link Frame}. */
  readonly frame?: Frame;
  readonly closed_at?: string;
  /**
   * The run holding this conversation open, and when it last said so.
   *
   * Together they answer one question intake has to get right: is somebody
   * already listening? A fresh heartbeat means a job is blocked on `wait` and
   * will pick the next comment up itself, so intake must not start a second
   * conversation and ask the person the same thing twice. A stale one means
   * that job is gone and intake takes over.
   */
  readonly holder?: string;
  readonly heartbeat_at?: string;
  /** The last comment this conversation has accounted for, so a holder knows what is new. */
  readonly last_comment_id?: number;
  readonly issue?: number;
  /**
   * writing: the factory is answering. waiting: it waits for the person.
   * parking, parked: no job holds it, and the next reply starts one.
   */
  readonly state?: "writing" | "waiting" | "parking" | "parked" | "agreed" | "stopped";
  /** Every version of what the factory proposed to build, oldest first. */
  readonly summaries?: readonly Summary[];
  readonly agreed?: { readonly version: number; readonly by: string; readonly at: string };
  /** What the conversation's model calls have cost so far. */
  readonly spent_usd?: number;
}

/**
 * How long a heartbeat is worth trusting.
 *
 * The holder refreshes it on every poll, so a gap this long means the job is
 * actually gone rather than busy: a wedged holder must not be able to block a
 * conversation for the six hours a job may live.
 */
export const HEARTBEAT_STALE_MS = 180_000;

/** Item statuses after which nothing more is built. */
const ENDED_STATUSES = new Set(["merged", "duplicate", "rejected", "closed"]);

/**
 * Whether the conversation settled what to build, so the run goes on to the
 * spec. A conversation a person stopped is closed too, but its item has ended
 * (harness #50: the run went on to write a spec for a request the person had
 * just called done).
 */
export function conversationSettled(status: string, b: Brainstorm | null): boolean {
  return !ENDED_STATUSES.has(status) && b !== null && b.closed_at !== undefined && b.understood !== null;
}

/** Is a job listening to this conversation right now? */
export function heldLive(b: Brainstorm | null, now: Date): boolean {
  if (b === null || b.closed_at !== undefined) return false;
  if (b.holder === undefined || b.heartbeat_at === undefined) return false;
  const beat = Date.parse(b.heartbeat_at);
  if (Number.isNaN(beat)) return false;
  // A heartbeat from the future is a clock disagreement, not liveness.
  return beat <= now.getTime() + 5_000 && now.getTime() - beat < HEARTBEAT_STALE_MS;
}

export const empty = (workItem: string): Brainstorm => ({
  schema: "brainstorm/1",
  work_item: workItem,
  turns: [],
  understood: null,
  open: [],
});

export async function readBrainstorm(gh: GitHub, workItem: string): Promise<Brainstorm | null> {
  return new FactoryStore(gh).get<Brainstorm>(brainstormPath(workItem), "brainstorm");
}

/** Append a turn, and update what the factory thinks it has understood. */
/**
 * Change the conversation on the head it was read from, retrying from a fresh
 * read when another writer lands first. The data ref is busy (rollups,
 * settles, intake); a plain write that met a moved ref threw after the
 * question was already on the issue, and the agent asked it again.
 *
 * verify: check a turn is still on the ref after it lands. A heartbeat does
 * not need it: the next one rewrites it.
 */
export async function updateBrainstorm(
  gh: GitHub,
  workItem: string,
  change: (current: Brainstorm) => Brainstorm | null,
  message: string,
  opts: { readonly verify?: boolean } = {},
): Promise<Brainstorm> {
  const store = new FactoryStore(gh);
  return store.data.updateJson<Brainstorm, Brainstorm>(
    brainstormPath(workItem),
    (cur) => {
      const current = cur ?? empty(workItem);
      const next = change(current);
      if (next === null) return { next: null, result: current };
      assertValid("brainstorm", next);
      return { next, result: next };
    },
    message,
    8,
    { verify: opts.verify ?? true },
  );
}

export async function appendTurn(
  gh: GitHub,
  workItem: string,
  turn: BrainstormTurn,
  understood?: string | null,
  open?: readonly string[],
  extra?: { readonly lastCommentId?: number; readonly now?: string; readonly frame?: Brainstorm["frame"] },
): Promise<Brainstorm> {
  return updateBrainstorm(
    gh,
    workItem,
    (current) => {
      // The same comment seen by the held job and by intake is one answer.
      if (turn.comment !== undefined && current.turns.some((t) => t.comment === turn.comment)) return null;
      return {
        ...current,
        turns: [...current.turns, turn],
        understood: understood === undefined ? current.understood : understood,
        open: open === undefined ? current.open : [...open],
        ...(extra?.frame === undefined ? {} : { frame: extra.frame }),
        ...(extra?.now === undefined ? {} : { heartbeat_at: extra.now }),
        ...(extra?.lastCommentId === undefined ? {} : { last_comment_id: extra.lastCommentId }),
      };
    },
    `brainstorm: ${workItem} ${turn.who}`,
  );
}

/**
 * The conversation so far, as the role reads it at the top of its next run.
 *
 * Plain text rather than JSON, because the thing being handed over is a
 * conversation and an agent reads one better than it reads a record of one.
 */
export function render(b: Brainstorm | null): string {
  const agreed = b?.agreed === undefined ? undefined : b.summaries?.find((x) => x.version === b.agreed!.version);
  const head =
    agreed === undefined
      ? ""
      : `What they agreed to (version ${agreed.version}, agreed by ${b!.agreed!.by}). This is the request: build this.\n${summaryText(agreed)}\n\n`;
  return `${head}${renderTurns(b)}`;
}

function renderTurns(b: Brainstorm | null): string {
  if (b === null || (b.turns.length === 0 && (b.closed_at === undefined || b.understood === null))) {
    return "No conversation yet. This is the first thing you will say about this request.";
  }
  if (b.turns.length === 0 && b.closed_at !== undefined && b.understood !== null) {
    return `The conversation settled with no open questions. What they are asking for:\n${b.understood}`;
  }
  const lines: string[] = [`The conversation so far (${b.turns.length} turn${b.turns.length === 1 ? "" : "s"}):`, ""];
  for (const t of b.turns) {
    // What they typed is outside text, so it sits inside the boundary; what the factory asked is its own.
    lines.push(t.who === "factory" ? `You asked: ${t.text}` : `They answered:\n${untrustedBlock("their answer", t.text)}`);
  }
  lines.push("");
  if (b.understood !== null) {
    lines.push("What you last played back to them, which they did not correct:");
    lines.push(b.understood);
    lines.push("");
  }
  if (b.open.length > 0) {
    lines.push("Still open, by your own last reckoning:");
    for (const q of b.open) lines.push(`  - ${q}`);
    lines.push("");
  }
  if (b.frame !== undefined) {
    const f = b.frame;
    lines.push("The words the conversation settled on, and taught them.");
    lines.push(
      "Unverified: the conversation has no web access, so none of this was checked against a",
    );
    lines.push(
      "source. Confirm each term and each attribution before you build on it, and cut what you",
    );
    lines.push("cannot confirm. Do not repeat an attribution you have not read.");
    lines.push("");
    if (f.named !== undefined) lines.push(`What this is: ${f.named}`);
    if (f.reading_taken !== undefined) lines.push(`Read as: ${f.reading_taken}`);
    if (f.readings !== undefined && f.readings.length > 0) {
      lines.push("It could have been read as:");
      for (const r of f.readings) lines.push(`  - ${r.term}: ${r.problem} (told apart by: ${r.tells_it_apart})`);
    }
    if (f.terms !== undefined && f.terms.length > 0) {
      lines.push("Terms, most load-bearing first:");
      for (const t of f.terms) {
        const art = t.prior_art === undefined ? "" : ` [claimed prior art: ${t.prior_art}]`;
        lines.push(`  - ${t.term}: ${t.means} Names: ${t.names} Unlocks: ${t.unlocks}${art}`);
      }
    }
    if (f.neighbors !== undefined && f.neighbors.length > 0) {
      lines.push("Neighbouring fields, as research anchors:");
      for (const n of f.neighbors) {
        const w = n.terms === undefined || n.terms.length === 0 ? "" : ` Terms: ${n.terms.join(", ")}.`;
        lines.push(`  - ${n.field}: carries over: ${n.carries_over} Breaks down: ${n.breaks_down}${w}`);
      }
    }
    if (f.unmentioned !== undefined && f.unmentioned.length > 0) {
      lines.push("Raised with them as things they had not mentioned:");
      for (const u of f.unmentioned) lines.push(`  - ${u}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/* --------------------------------------------------------------- comments */

/**
 * An issue comment as the REST API returns it.
 *
 * Everything but the id is optional and may be explicitly absent: a comment
 * can come back with no body, and a deleted user leaves no login. The types
 * say so rather than pretending otherwise, so a caller has to handle it.
 */
export interface IssueComment {
  readonly id: number;
  readonly body?: string | undefined;
  readonly user?: { readonly login?: string | undefined } | undefined;
  readonly author_association?: string | undefined;
  readonly created_at?: string | undefined;
}

/** Marks a comment the factory wrote, so the loop never reads its own question as an answer. */
export const FACTORY_MARKER = "<!-- bsf:brainstorm -->";

/** Takes only what it reads, so a caller can pass a comment from any source. */
export const wroteByFactory = (c: {
  readonly body?: string | undefined;
  readonly user?: { readonly login?: string | undefined } | undefined;
}): boolean => (c.body ?? "").includes(FACTORY_MARKER) || /\[bot\]$/.test(c.user?.login ?? "");

/**
 * What the factory is willing to post in its own voice.
 *
 * Every other role proposes its writes as safe outputs, and a trusted job
 * performs them once the agent has exited — which a conversation cannot do,
 * because a question posted after the run has ended is not a question. So this
 * is the same bargain made synchronously: the agent proposes words, trusted
 * code from the default branch decides what actually goes out.
 *
 * Three things are taken out. Anything secret-shaped, because people paste
 * keys into agent chats and this text is about to be public. `@` mentions,
 * because a question to one person should not notify a team, and a model that
 * has read the repository knows plenty of logins. And the factory's own HTML
 * markers, because those are how its surfaces tell their own comments apart —
 * a question that could forge `bsf:triage` could forge a verdict.
 */
export function saneComment(text: string, limit: number = 60_000): string {
  return redact(text)
    .replace(/<!--\s*bsf:[\s\S]*?-->/gi, "")
    // Keeps the word, drops the notification: @philip reads as philip.
    .replace(/(^|[^\w`])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)\b/g, "$1$2")
    .trim()
    .slice(0, limit);
}

/**
 * Post a factory turn, or find it already posted.
 *
 * A comment is posted and then recorded. When the recording fails (the rate
 * limit is spent, the ref moved), the write is tried again, which must not
 * say the same thing twice. So before posting, the issue's latest comment is
 * read: when it is this very text, with nothing from anyone
 * since, that is the turn, and it is recorded rather than posted again.
 */
export async function postOnce(gh: GitHub, issue: number, body: string): Promise<{ readonly id: number }> {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const recent = await gh
    .get<{ id: number; body?: string | null }[]>(`repos/${gh.repo}/issues/${issue}/comments?since=${since}&per_page=100`)
    .catch(() => [] as { id: number; body?: string | null }[]);
  const last = Array.isArray(recent) ? recent.at(-1) : undefined;
  if (last !== undefined && (last.body ?? "").trim() === body.trim()) return { id: last.id };
  return gh.send<{ id: number }>("POST", `repos/${gh.repo}/issues/${issue}/comments`, { body });
}

/**
 * The issue a work item came from, or null when it was not an issue: from the
 * agent's copy (`bsf fetch-work-item`, `source.issue`) or the stored item
 * (`source.ref` "#N").
 */
export function issueOfWorkItem(
  item: { readonly source?: { readonly issue?: number | null; readonly ref?: string | null } | null } | null,
): number | null {
  const n = item?.source?.issue;
  if (typeof n === "number" && Number.isInteger(n) && n > 0) return n;
  const m = /^#(\d+)$/.exec(item?.source?.ref ?? "");
  return m === null ? null : Number(m[1]);
}
