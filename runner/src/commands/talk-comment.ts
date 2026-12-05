import type { GitHub } from "../lib/github.js";
import { FACTORY_MARKER, saneComment } from "./brainstorm.js";

/**
 * One message from the factory, as an issue comment written while it happens.
 *
 * The comment is created at the first thing there is to show and edited as the
 * message grows: what the factory is looking at, then what it says. Edits are
 * spaced out (a PATCH costs five of the 900 secondary points GitHub allows a
 * minute), and a message is never cut: past one comment's size it continues in
 * the next.
 */

export interface TalkStep {
  readonly kind: "tool" | "thought";
  readonly text: string;
}

export const EDIT_EVERY_MS = 1500;
/** GitHub refuses a comment past 65,536 characters; the data lines need room. */
export const PART_LIMIT = 55_000;
const KEPT_STEPS = 120;
const STEP_TEXT = 280;

export const DATA_OPEN = "<!-- bsf:talk-data ";
export const MORE_MARK = "<!-- bsf:talk-more -->";
export const TEXT_OPEN = "<!-- bsf:talk-text -->";
export const TEXT_CLOSE = "<!-- /bsf:talk-text -->";

const embed = (v: unknown): string => JSON.stringify(v).replace(/--/g, "\\u002d\\u002d");
const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
};

/** Split at a line break near the limit, so no line is broken when it need not be. */
export function parts(text: string, limit: number = PART_LIMIT): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const at = rest.lastIndexOf("\n", limit);
    const cut = at > limit / 2 ? at : limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  out.push(rest);
  return out;
}

function looked(steps: readonly TalkStep[]): string {
  const tools = steps.filter((s) => s.kind === "tool").length;
  return tools === 0 ? "How I got there" : `Looked at ${tools} thing${tools === 1 ? "" : "s"}`;
}

const stepLine = (s: TalkStep): string => (s.kind === "tool" ? s.text : `_${s.text.replace(/_/g, "\\_")}_`);

/** The comment bodies for a message, as it stands. */
export function renderTalk(m: { readonly steps: readonly TalkStep[]; readonly text: string; readonly done: boolean }): string[] {
  const steps = m.steps.slice(-KEPT_STEPS).map((s) => ({ kind: s.kind, text: saneComment(oneLine(s.text, STEP_TEXT)) }));
  const [first = "", ...more] = parts(saneComment(m.text, 1_000_000));
  const head = [FACTORY_MARKER, `${DATA_OPEN}${embed({ v: 1, state: m.done ? "done" : "writing", steps })} -->`];
  if (steps.length > 0) {
    head.push(
      ...(m.done
        ? ["<details>", `<summary>${looked(steps)}</summary>`, "", ...steps.map((s) => `- ${stepLine(s)}`), "", "</details>", ""]
        : ["> **Looking**", ...steps.slice(-6).map((s) => `> - ${stepLine(s)}`), ""]),
    );
  }
  const shown = first !== "" ? `${first}${m.done || more.length > 0 ? "" : " ▍"}` : m.done ? "" : "_Writing…_";
  const bodies = [[...head, TEXT_OPEN, shown, TEXT_CLOSE].join("\n")];
  for (const [i, chunk] of more.entries()) {
    bodies.push([FACTORY_MARKER, MORE_MARK, TEXT_OPEN, `${chunk}${m.done || i < more.length - 1 ? "" : " ▍"}`, TEXT_CLOSE].join("\n"));
  }
  return bodies;
}

export interface CommentClock {
  readonly now: () => number;
  /** Run `fn` after `ms`; returns a canceller. */
  readonly later: (fn: () => void, ms: number) => () => void;
}

export const realClock: CommentClock = {
  now: () => Date.now(),
  later: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export class TalkComment {
  readonly steps: TalkStep[] = [];
  private body = "";
  private thought = "";
  private done = false;
  private readonly posted: { id: number; body: string }[] = [];
  private chain: Promise<void> = Promise.resolve();
  private lastWrite = Number.NEGATIVE_INFINITY;
  private cancel: (() => void) | null = null;

  constructor(
    private readonly gh: Pick<GitHub, "repo" | "send">,
    private readonly issue: number,
    private readonly clock: CommentClock = realClock,
    private readonly log: (line: string) => void = () => {},
  ) {}

  get id(): number | null {
    return this.posted[0]?.id ?? null;
  }

  /** The id of the last comment of this message. */
  get lastId(): number | null {
    return this.posted.at(-1)?.id ?? null;
  }

  get text(): string {
    return this.body;
  }

  /** Something it is looking at. */
  looking(text: string): void {
    this.settleThought();
    this.steps.push({ kind: "tool", text });
    this.changed();
  }

  /** A piece of its reasoning summary; consecutive pieces are one thought. */
  thinking(delta: string): void {
    if (this.thought === "") this.steps.push({ kind: "thought", text: "" });
    this.thought += delta;
    this.steps[this.steps.length - 1] = { kind: "thought", text: oneLine(this.thought, STEP_TEXT) };
    if (this.thought.trim() !== "") this.changed();
  }

  write(delta: string): void {
    this.settleThought();
    this.body += delta;
    this.changed();
  }

  /** Words from a new model request start their own paragraph. */
  paragraph(): void {
    this.settleThought();
    if (this.body !== "" && !this.body.endsWith("\n\n")) this.body = `${this.body.replace(/\n+$/, "")}\n\n`;
  }

  /** Write the message as finished. Resolves once GitHub has it. */
  async finish(fallback = ""): Promise<void> {
    this.settleThought();
    if (this.body.trim() === "") this.body = fallback;
    this.body = this.body.trim();
    this.done = true;
    this.cancel?.();
    this.cancel = null;
    if (this.posted.length === 0 && this.body === "" && this.steps.length === 0) return;
    await this.push();
    // A throttled or failed edit must not leave the message reading as unfinished.
    if (this.unsent()) await this.push();
    if (this.unsent()) throw new Error("the reply could not be written to the issue");
  }

  private unsent(): boolean {
    const want = renderTalk({ steps: this.steps, text: this.body, done: this.done });
    return want.some((b, i) => this.posted[i]?.body !== b);
  }

  private settleThought(): void {
    this.thought = "";
  }

  private changed(): void {
    if (this.done || this.cancel !== null) return;
    const wait = this.lastWrite + EDIT_EVERY_MS - this.clock.now();
    if (wait <= 0) {
      this.lastWrite = this.clock.now();
      void this.push();
      return;
    }
    this.cancel = this.clock.later(() => {
      this.cancel = null;
      this.lastWrite = this.clock.now();
      void this.push();
    }, wait);
  }

  /** One write at a time, each of the message as it is when its turn comes. */
  private push(): Promise<void> {
    this.chain = this.chain.then(async () => {
      const want = renderTalk({ steps: this.steps, text: this.body, done: this.done });
      try {
        for (const [i, body] of want.entries()) {
          const have = this.posted[i];
          if (have === undefined) {
            const r = await this.gh.send<{ id: number }>("POST", `repos/${this.gh.repo}/issues/${this.issue}/comments`, { body });
            this.posted.push({ id: r.id, body });
          } else if (have.body !== body) {
            await this.gh.send("PATCH", `repos/${this.gh.repo}/issues/comments/${have.id}`, { body });
            have.body = body;
          }
        }
      } catch (e) {
        this.log(`could not update the reply: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    return this.chain;
  }
}
