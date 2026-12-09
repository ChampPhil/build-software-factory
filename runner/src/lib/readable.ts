import type { Complete } from "../commands/chief-of-staff.js";
import { factoryBroke } from "./factory-fault.js";
import { hardToFollow, rewroteToRead } from "./messages.js";

/**
 * Text a model wrote, judged for its reader before anyone sees it, and made to
 * fit its limit by being written again, never cut (fix 9, parts B and C).
 *
 * Two cheap model calls. There is no mode without the model: a step that has
 * none is stopped before it gets here. Nothing here ever shortens a text by
 * dropping words.
 */

/** The one question every model-written text is asked. */
export const READER_QUESTION = "Would the person understand this on first reading, starting from what they see?";

export interface Judged {
  readonly ok: boolean;
  /** When not ok: the reason, in plain words, written to the text's writer. */
  readonly reason: string;
}

const JUDGE_SYSTEM = [
  "You judge one piece of text that an automated software factory will show a person.",
  `Ask one question: ${READER_QUESTION}`,
  "Answer no when the text starts from the factory's insides (a setting, an environment variable, a table, a file or function name, a commit id, a check name) instead of from what the person sees or can do. Answer no when it uses jargon, needs another document to be understood, or says what was done instead of what the person gets.",
  "Answer yes for plain text that starts from the ground, even when it is imperfect.",
  'Reply with JSON only: {"ok": boolean, "reason": string}. "reason" is one plain sentence written to the writer, saying what to change. Empty when ok.',
].join("\n");

/** Read a judge's reply. Null when it is not a complete answer. */
export function parseJudged(text: string): Judged | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (typeof raw["ok"] !== "boolean") return null;
    const reason = typeof raw["reason"] === "string" ? raw["reason"].trim() : "";
    if (!raw["ok"] && reason === "") return null;
    return { ok: raw["ok"], reason };
  } catch {
    return null;
  }
}

/**
 * Whether a person would understand a text on first reading.
 *
 * The question is only ever asked of the text and what kind of text it is, never of the
 * run's secrets. Fails open: with no model, or when it cannot be reached or
 * answers badly, the text is shown, because holding back a summary is worse
 * than showing one that is imperfect.
 *
 * @param complete - one model call
 * @param kind - what the text is, for the judge ("the summary of a pull request")
 * @param text - the text
 */
export async function judgeReadable(complete: Complete, kind: string, text: string): Promise<Judged> {
  if (text.trim() === "") return { ok: true, reason: "" };
  const done = await complete(JUDGE_SYSTEM, `This is ${kind}:\n\n${text}`).catch((e: unknown) => ({ text: "", error: e instanceof Error ? e.message : String(e) }));
  if (done === null || done.error !== undefined) {
    factoryBroke(`the check that ${kind} reads clearly could not run (${done?.error ?? "no answer from the model"}). It is shown as written.`);
    return { ok: true, reason: "" };
  }
  const read = parseJudged(done.text);
  if (read === null) factoryBroke(`the check that ${kind} reads clearly gave an answer the factory could not read. It is shown as written.`);
  return read ?? { ok: true, reason: "" };
}

/** The sentence a writer is sent back with when its text did not pass. */
export function sendBack(what: string, reason: string): string {
  return `${what} is hard to read on first sight: ${reason} Write it again, starting from what the person sees.`;
}

/**
 * Lines of text judged for the reader, sent back once with the reason when they did not pass.
 *
 * Returns the lines to show, and a plain note when the lines were written again
 * or are still hard to read. Never blocks and never drops a word: when the
 * second try is no better, the first is kept and the note says so.
 *
 * @param complete - the judge's model call
 * @param rewriter - writes the lines again
 * @param kind - what the lines are, for the judge
 * @param what - the lines' name in a sentence, such as "The summary"
 * @param lines - the lines as written
 */
export async function readableLines(
  complete: Complete,
  rewriter: Rewriter,
  kind: string,
  what: string,
  lines: readonly string[],
): Promise<{ readonly lines: readonly string[]; readonly note: string | null }> {
  const first = await judgeReadable(complete, kind, lines.join("\n"));
  if (first.ok) return { lines, note: null };
  const again = await rewriter.clearer(lines, first.reason, what);
  if (again === null) return { lines, note: hardToFollow(what, first.reason) };
  const second = await judgeReadable(complete, kind, again.join("\n"));
  return second.ok ? { lines: again, note: rewroteToRead(what) } : { lines, note: hardToFollow(what, first.reason) };
}

/** What rewrites a text so it fits. Each returns null when it cannot. */
export interface Rewriter {
  /** The same meaning in at most `max` characters. */
  readonly shorter: (text: string, max: number, what: string) => Promise<string | null>;
  /** The same lines joined into at most `max` lines. */
  readonly fewer: (lines: readonly string[], max: number, what: string) => Promise<string[] | null>;
  /** The same lines written again from what the person sees, given why they were hard to read. */
  readonly clearer: (lines: readonly string[], reason: string, what: string) => Promise<string[] | null>;
}

const CLEARER_SYSTEM = [
  "You rewrite lines of text that a person found hard to read on first sight. You are told why.",
  "Start from what the person sees or can do. Use short, ordinary words. One idea per sentence. No internal names, no setting names, no file names, no ids.",
  "Keep every fact, and keep the same number of lines or fewer. Never add a fact that is not in the lines.",
  'Reply with JSON only: {"lines": string[]}.',
].join("\n");

function readLines(text: string, max: number): string[] | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const raw = JSON.parse(text.slice(start, end + 1)) as { lines?: unknown };
    const out = Array.isArray(raw.lines) ? raw.lines.filter((l): l is string => typeof l === "string" && l.trim() !== "").map((l) => l.trim()) : [];
    return out.length > 0 && out.length <= max ? out : null;
  } catch {
    return null;
  }
}

const SHORTER_SYSTEM = [
  "You rewrite one text so it is shorter. Keep every fact and the meaning. Keep the plain, ordinary words.",
  "Reply with the rewritten text only: no quotes, no preface.",
].join("\n");

const FEWER_SYSTEM = [
  "You join lines of text so there are fewer of them. Keep every fact. Join lines that say related things; keep each line one short plain sentence or two.",
  'Reply with JSON only: {"lines": string[]}.',
].join("\n");

/** At most this many tries per text: a rewrite that is still too long is asked once more, then given up on. */
const TRIES = 2;

/**
 * A rewriter backed by one cheap model call.
 *
 * @param complete - one model call
 */
export function modelRewriter(complete: Complete): Rewriter {
  return {
    async shorter(text, max, what) {
      let current = text;
      for (let i = 0; i < TRIES; i++) {
        const done = await complete(SHORTER_SYSTEM, `${what} is ${current.length} characters. The limit is ${max}. Rewrite it in at most ${Math.floor(max * 0.9)} characters.\n\n${current}`).catch(() => null);
        if (done === null || done.error !== undefined) return null;
        const out = done.text.trim();
        if (out === "") return null;
        if (out.length <= max) return out;
        current = out;
      }
      return null;
    },
    async fewer(lines, max, what) {
      const done = await complete(FEWER_SYSTEM, `${what} has ${lines.length} lines. The limit is ${max}. Join them into at most ${max} lines.\n\n${JSON.stringify(lines)}`).catch(() => null);
      if (done === null || done.error !== undefined) return null;
      return readLines(done.text, max);
    },
    async clearer(lines, reason, what) {
      const done = await complete(CLEARER_SYSTEM, `${what} was hard to read. Why: ${reason}\n\n${JSON.stringify(lines)}`).catch(() => null);
      if (done === null || done.error !== undefined) return null;
      return readLines(done.text, lines.length);
    },
  };
}
