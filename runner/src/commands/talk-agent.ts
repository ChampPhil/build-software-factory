/**
 * `bsf talk run --issue N`: the conversation about a request, held as a live
 * chat in a plain Actions job, outside the pipeline.
 *
 * The job reads the issue, answers as comments that grow while they are
 * written, waits for replies, and ends when the person agrees to a summary
 * (which starts the build), says to stop, or goes quiet (it parks, and their
 * next reply starts a new job where this one left off).
 *
 * What it does is decided from the state of the request, never from which
 * event started it: an in-conversation request with something unanswered. So
 * events that arrive together, are replaced in the queue or arrive late all
 * come to the same thing.
 */
import { PROMISE_MAX_CHARS } from "@bsf/shared";
import type Anthropic from "@anthropic-ai/sdk";
import { effectiveAssociation, type GitHub } from "../lib/github.js";
import { priceRequest } from "../lib/prices.js";
import { judgeReadable, sendBack } from "../lib/readable.js";
import type { Complete } from "./chief-of-staff.js";
import { FactoryStore, workItemPath } from "../lib/store.js";
import { diskRepo, loadContext, type LoadedContext } from "../lib/picture.js";
import type { Association, Policy } from "../lib/types.js";
import {
  FACTORY_MARKER,
  empty,
  heldLive,
  postOnce,
  readBrainstorm,
  saneComment,
  updateBrainstorm,
  wroteByFactory,
  type Brainstorm,
  type BrainstormTurn,
  type IssueComment,
} from "./brainstorm.js";
import { detectRequestKind, type IncomingEvent } from "./intake.js";
import { mangledRetry, retryRequested } from "./intake-run.js";
import { setStatus } from "./live.js";
import { redact } from "./mine.js";
import { isTrustedActor } from "./policy.js";
import { stopRequest } from "./stop.js";
import { agree } from "./talk-agree.js";
import { agreeCommand, summaryComment, summaryText, type Summary } from "./talk-agreement.js";
import { TalkComment, realClock, type CommentClock, type TalkStep } from "./talk-comment.js";
import { TALK_TOOLS, requestMessage, systemPrompt, type OpenWorkLine } from "./talk-prompt.js";
import { describeTool, runRepoTool } from "./talk-tools.js";
import { ifBroken } from "../lib/factory-fault.js";

export interface ModelHooks {
  readonly text: (delta: string) => void;
  readonly thought: (delta: string) => void;
}

/** One streamed model request. */
export type AskModel = (params: Anthropic.MessageStreamParams, hooks: ModelHooks) => Promise<Anthropic.Message>;

export const askAnthropic =
  (client: Anthropic): AskModel =>
  async (params, hooks) => {
    const stream = client.messages.stream(params);
    stream.on("text", (delta) => hooks.text(delta));
    stream.on("thinking", (delta) => hooks.thought(delta));
    return stream.finalMessage();
  };

export interface TalkMoney {
  /** Hold up to `maxUsd` for this job. */
  readonly reserve: (maxUsd: number) => Promise<{ readonly ok: boolean; readonly allowanceUsd: number; readonly reason: string }>;
}

export interface TalkReport {
  readonly workItem: string | null;
  readonly kind: "skipped" | "parked" | "agreed" | "duplicate" | "stopped" | "refused" | "left" | "failed";
  readonly why: string;
  /** What this job's model calls cost, and what they used. */
  readonly spentUsd: number;
  readonly tokens: { readonly in: number; readonly out: number; readonly cached: number };
  /** Everything it showed while writing, for the finished run's page. */
  readonly activity: readonly (TalkStep & { readonly at: string })[];
  /** True once money was held, so it must be settled. */
  readonly held: boolean;
  /** The last thing asked or proposed, in a line. */
  readonly last: string | null;
}

export interface TalkOptions {
  readonly gh: GitHub;
  readonly policy: Policy;
  readonly issue: number;
  /** `issue_comment` when a comment started the job: a comment never opens a request. */
  readonly eventName: string;
  readonly ask: AskModel;
  readonly money: TalkMoney;
  readonly root: string;
  readonly model: string;
  readonly effort: "low" | "medium" | "high" | "xhigh" | "max";
  readonly idleMs: number;
  /** The conversation's whole allowance, across every job that holds it. */
  readonly limitUsd: number;
  readonly holder: string;
  readonly maxRuns: number;
  readonly runningRuns: () => Promise<number>;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  readonly clock?: CommentClock;
  readonly log?: (line: string) => void;
  readonly pollMs?: number;
  readonly itemWaitMs?: number;
  /** One cheap model call that judges the plan for the reader. There is no mode without it. */
  readonly judge: Complete;
}

const MAX_REQUESTS_PER_TURN = 30;
const HEARTBEAT_EVERY_MS = 60_000;
/** One job hands over to the next before GitHub's six-hour limit cuts it off. */
export const JOB_MS = 330 * 60_000;
const STATE_EVERY_MS = 15_000;

interface Issue {
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly state: string;
  readonly created_at?: string;
  readonly pull_request?: unknown;
  readonly user?: { readonly login?: string; readonly type?: string };
  readonly author_association?: string;
  readonly labels?: readonly ({ readonly name?: string } | string)[];
}

interface Entry {
  readonly work_item: string;
  readonly status: string;
  readonly pipeline: string;
}

class Conversation {
  private convo: Brainstorm | null = null;
  private entry: Entry | null = null;
  private readonly messages: Anthropic.MessageParam[] = [];
  private readonly system: string;
  private lastSeen = 0;
  private since: string;
  private etag: string | undefined;
  private readonly seen = new Map<string, string>();
  private spentBefore = 0;
  private spent = 0;
  private allowance = 0;
  private held = false;
  private readonly tokens = { in: 0, out: 0, cached: 0 };
  private readonly activity: (TalkStep & { at: string })[] = [];
  private last: string | null = null;
  private readonly trustCache = new Map<string, boolean>();
  private openWork: readonly OpenWorkLine[] = [];
  private begun = 0;
  /** The message for a reply just heard, on the page before the reply is filed. */
  private queued: TalkComment | undefined;
  private readonly log: (line: string) => void;

  constructor(
    private readonly o: TalkOptions,
    private readonly issue: Issue,
    context?: LoadedContext,
  ) {
    this.log = o.log ?? (() => {});
    this.system = systemPrompt(o.root, o.gh.repo, context, o.policy);
    this.since = issue.created_at ?? new Date(0).toISOString();
  }

  private labels(): string[] {
    return (this.issue.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter((n) => n !== "");
  }

  private async trusted(login: string, association: string, bot: boolean): Promise<boolean> {
    if (bot) return false;
    const key = `${login} ${association}`;
    let known = this.trustCache.get(key);
    if (known === undefined) {
      const a = await effectiveAssociation(this.o.gh, login, association, this.o.policy.trust.associations);
      known = isTrustedActor(this.o.policy, login, a as Association);
      this.trustCache.set(key, known);
    }
    return known;
  }

  private async findEntry(): Promise<Entry | null> {
    const ledger = await new FactoryStore(this.o.gh).ledger(this.o.now().toISOString());
    const ref = `#${this.o.issue}`;
    const mine = ledger.open.filter((x) => x.source_ref === ref);
    const found = mine.find((x) => x.status === "in_conversation") ?? mine.at(-1);
    return found === undefined ? null : { work_item: found.work_item, status: found.status, pipeline: found.pipeline };
  }

  /** Intake records the request while this job starts; wait for it. */
  private async waitForEntry(): Promise<Entry | null> {
    const until = this.o.now().getTime() + (this.o.itemWaitMs ?? 90_000);
    for (;;) {
      const e = await this.findEntry().catch(ifBroken("the request's record", null, "It looks again."));
      if (e !== null || this.o.now().getTime() >= until) return e;
      await this.o.sleep(3000);
    }
  }

  private report(kind: TalkReport["kind"], why: string): TalkReport {
    return {
      workItem: this.entry?.work_item ?? null,
      kind,
      why,
      spentUsd: Math.round(this.spent * 10_000) / 10_000,
      tokens: this.tokens,
      activity: this.activity,
      held: this.held,
      last: this.last,
    };
  }

  private async status(headline: string): Promise<void> {
    if (this.entry === null) return;
    await setStatus(this.o.gh, this.o.issue, this.entry.work_item, headline, this.o.now());
  }

  private async say(text: string): Promise<void> {
    await postOnce(this.o.gh, this.o.issue, `${FACTORY_MARKER}\n${saneComment(text)}`).catch((e: unknown) =>
      this.log(`could not comment: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  /* ------------------------------------------------------------- the record */

  private async record(change: (c: Brainstorm) => Brainstorm, message: string): Promise<void> {
    if (this.entry === null) return;
    const known = this.convo;
    // A write GitHub dropped is made again later, over everything written
    // since. Applying this change a second time would put the record back to
    // what it was now (one such replay took the newest summary off it, and the
    // old one was agreed to), so a replay only restores what this job knows.
    let landed = false;
    this.convo = await updateBrainstorm(
      this.o.gh,
      this.entry.work_item,
      (c) => (landed ? remadeRecord(c, this.convo!, this.o.holder) : change({ ...restoreDropped(c, known), schema: "brainstorm/1", issue: this.o.issue })),
      `talk: ${this.entry.work_item} ${message}`,
    );
    landed = true;
  }

  private held_(c: Brainstorm, state: NonNullable<Brainstorm["state"]>): Brainstorm {
    return { ...c, state, holder: this.o.holder, heartbeat_at: this.o.now().toISOString() };
  }

  private addTurns(turns: readonly BrainstormTurn[], state: NonNullable<Brainstorm["state"]>, extra: Partial<Brainstorm> = {}): Promise<void> {
    return this.record((c) => {
      const fresh = turns.filter((t) => t.comment === undefined || !c.turns.some((x) => x.comment === t.comment && x.who === t.who));
      return {
        ...this.held_(c, state),
        ...extra,
        ...(extra.summaries === undefined ? {} : { summaries: bothSummaries(c.summaries, extra.summaries) }),
        turns: [...c.turns, ...fresh],
        last_comment_id: Math.max(c.last_comment_id ?? 0, this.lastSeen),
        spent_usd: Math.round((this.spentBefore + this.spent) * 10_000) / 10_000,
      };
    }, "turn");
  }

  private async release(state: NonNullable<Brainstorm["state"]>): Promise<void> {
    await this.record((c) => {
      const { holder: _h, heartbeat_at: _b, ...rest } = c;
      return { ...rest, state, spent_usd: Math.round((this.spentBefore + this.spent) * 10_000) / 10_000, last_comment_id: Math.max(c.last_comment_id ?? 0, this.lastSeen) };
    }, state);
  }

  /* ----------------------------------------------------------- the messages */

  private push(role: "user" | "assistant", content: string): void {
    const prev = this.messages.at(-1);
    // Two replies in a row are one turn of theirs.
    if (prev !== undefined && prev.role === role && typeof prev.content === "string") prev.content = `${prev.content}\n\n${content}`;
    else if (prev !== undefined && prev.role === role && Array.isArray(prev.content)) prev.content = [...prev.content, { type: "text", text: content }];
    else this.messages.push({ role, content });
  }

  private async restore(): Promise<void> {
    const author = this.issue.user?.login ?? "someone";
    const trusted = await this.trusted(author, this.issue.author_association ?? "NONE", this.issue.user?.type === "Bot");
    this.push(
      "user",
      requestMessage({
        issue: this.o.issue,
        title: this.issue.title,
        body: this.issue.body ?? "",
        author,
        trusted,
        kind: this.kind(),
        open: this.openWork,
      }),
    );
    for (const t of this.convo?.turns ?? []) {
      this.push(t.who === "factory" ? "assistant" : "user", t.who === "factory" ? t.text : `${t.login ?? "They"} replied:\n${t.text}`);
    }
  }

  private kind(): string | undefined {
    const event: IncomingEvent = {
      id: 0,
      kind: "issue_opened",
      at: this.since,
      actor: this.issue.user?.login ?? "someone",
      actor_association: (this.issue.author_association ?? "NONE") as Association,
      title: this.issue.title,
      body: this.issue.body ?? "",
      labels: this.labels(),
    };
    return detectRequestKind(event, this.o.policy.trust.harden_label ?? "factory:harden");
  }

  private async otherWork(): Promise<readonly OpenWorkLine[]> {
    const store = new FactoryStore(this.o.gh);
    const ledger = await store.ledger(this.o.now().toISOString());
    // Work whose issue a person has closed is on its way out, not open.
    const issues = await this.o.gh.get<{ number: number }[]>(`repos/${this.o.gh.repo}/issues?state=open&per_page=100`).catch(ifBroken("the open issues", null, "Work whose issue was closed may be listed as open."));
    const open = issues === null ? null : new Set(issues.map((i) => `#${i.number}`));
    const others = ledger.open
      .filter((x) => x.source_ref !== `#${this.o.issue}`)
      .filter((x) => open === null || !/^#\d+$/.test(x.source_ref ?? "") || open.has(x.source_ref!))
      .slice(-15);
    const lines = await Promise.all(
      others.map(async (x) => {
        const doc = await store.get<{ title?: string; body?: string }>(workItemPath(x.work_item), "work-item").catch(ifBroken("an open request's record", null, "It is listed without its title or text."));
        return { id: x.work_item, title: doc?.title ?? "(untitled)", ref: x.source_ref ?? "no issue", about: (doc?.body ?? "").trim() };
      }),
    );
    return lines;
  }

  /* ----------------------------------------------------------------- replies */

  /** Whether the newest comment is a trusted person's /retry: a request starting again. */
  private async restartAsked(): Promise<boolean> {
    const list = (await this.comments(false).catch(ifBroken("the comments on the request", null, "A restart is not noticed."))) ?? [];
    const newest = [...list].sort((a, b) => b.id - a.id).find((c) => !wroteByFactory(c));
    if (newest === undefined) return false;
    const body = newest.body ?? "";
    if (!retryRequested(body) && !mangledRetry(body)) return false;
    return this.trusted(newest.user?.login ?? "", newest.author_association ?? "NONE", false);
  }

  private async comments(etag: boolean): Promise<IssueComment[] | null> {
    const path = `repos/${this.o.gh.repo}/issues/${this.o.issue}/comments?per_page=100&since=${encodeURIComponent(this.since)}`;
    const res = await this.o.gh.getConditional<IssueComment[]>(path, etag ? this.etag : undefined);
    if (res.etag !== undefined) this.etag = res.etag;
    return res.status === 200 && res.body !== undefined ? res.body : null;
  }

  /** Trusted people's comments this conversation has not taken in, oldest first. */
  private async fresh(list: readonly IssueComment[]): Promise<IssueComment[]> {
    const out: IssueComment[] = [];
    for (const c of [...list].sort((a, b) => a.id - b.id)) {
      if (c.id <= this.lastSeen || wroteByFactory(c)) continue;
      const body = (c.body ?? "").trim();
      if (body === "") continue;
      // Other commands are intake's to act on.
      if (body.startsWith("/") && !/^\/(agree|retry)\b/i.test(body)) continue;
      if (!(await this.trusted(c.user?.login ?? "", c.author_association ?? "NONE", false))) continue;
      out.push(c);
    }
    return out;
  }

  /**
   * Take replies in. Returns a report when one of them ended the conversation,
   * and whether anything now needs an answer.
   */
  private async hear(replies: readonly IssueComment[]): Promise<{ readonly end: TalkReport | null; readonly answer: boolean }> {
    let answer = false;
    // The Agree button's exact `/agree` is recorded without a model call. Every
    // other reply, a plain "yes" or a mangled command included, is read by the
    // model, which calls record_agreement; both go through the same checks.
    if (replies.some((c) => agreeCommand(c.body ?? "") === null)) this.queued ??= this.newComment();
    for (const c of replies) {
      this.lastSeen = Math.max(this.lastSeen, c.id);
      const body = (c.body ?? "").trim();
      const login = c.user?.login ?? "someone";
      if (/^\/retry\b/i.test(body)) {
        answer = true;
        continue;
      }
      const command = agreeCommand(body);
      if (command !== null) {
        const said: BrainstormTurn = { at: c.created_at ?? this.o.now().toISOString(), who: "person", text: body, comment: c.id, login };
        const r = await this.recordAgreement(command.version, said);
        if (r.end !== null) return { end: r.end, answer: false };
        await this.say(r.why);
        continue;
      }
      const text = redact(body);
      await this.addTurns([{ at: c.created_at ?? this.o.now().toISOString(), who: "person", text, comment: c.id, login }], "writing");
      this.push("user", `${login} replied:\n${text}`);
      answer = true;
    }
    return { end: null, answer };
  }

  /**
   * Why an agreement cannot be recorded, or null when it can. The three hard
   * facts: it is the newest version, the reply came after that version was
   * posted, and it came from a trusted person (every reply reaching here has
   * passed `fresh`, which drops anyone else's).
   */
  private agreementRefusal(version: number | null, said: BrainstormTurn | undefined): string | null {
    const latest = this.convo?.summaries?.at(-1);
    if (latest === undefined) return "There is nothing to agree to yet. I'll post the promises as soon as it is clear what to build.";
    if (version !== null && version !== latest.version) return `That was v${version}, and the newest is v${latest.version}. Agree to the newest, or tell me what's wrong with it.`;
    if (said === undefined || said.who !== "person") return "No reply from the person is on record to agree with.";
    if (Date.parse(said.at) <= Date.parse(latest.at)) return `That reply was written before v${latest.version} was posted. Read v${latest.version}, then agree to it.`;
    return null;
  }

  /**
   * The one place an agreement is recorded, for the Agree button and for the
   * model's record_agreement alike. Code says what happened, after it happened.
   */
  private async recordAgreement(version: number | null, said: BrainstormTurn): Promise<{ readonly end: TalkReport | null; readonly why: string }> {
    const refused = this.agreementRefusal(version, said);
    if (refused !== null) return { end: null, why: refused };
    const latest = this.convo!.summaries!.at(-1)!;
    await this.record(
      (cur) => (cur.turns.some((t) => t.comment === said.comment && t.who === "person") ? cur : { ...cur, turns: [...cur.turns, said], last_comment_id: Math.max(cur.last_comment_id ?? 0, said.comment ?? 0) }),
      "agreement heard",
    );
    const running = this.o.runningRuns().catch(ifBroken("how many runs are going", 0, "It counts none, so more runs may start than are allowed."));
    const r = await agree({ gh: this.o.gh, workItem: this.entry!.work_item, version: latest.version, by: said.login ?? "someone", saidAt: said.at, now: this.o.now().toISOString(), maxRuns: this.o.maxRuns, running });
    if (r.kind === "stale") return { end: null, why: r.latest === null ? "There is nothing to agree to yet." : `The newest version is v${r.latest}. Agree to it, or tell me what's wrong.` };
    const sentence =
      r.kind === "duplicate"
        ? `Agreed. This is closed as a duplicate of \`${r.of}\`.`
        : r.kind === "already"
          ? "This was already agreed to. The build has it."
          : r.dispatched
            ? `Agreed to v${latest.version}. The build is starting.`
            : `Agreed to v${latest.version}. It is queued, and the build starts when a run is free.`;
    if (this.queued !== undefined) await this.take().finish(sentence);
    else await this.say(sentence);
    return { end: this.report(r.kind === "duplicate" ? "duplicate" : "agreed", `agreed to v${latest.version}`), why: sentence };
  }

  /** What is true now, given to the model on every turn so it never states otherwise. */
  private stateLine(): string {
    const latest = this.convo?.summaries?.at(-1);
    if (latest === undefined) return "[State: no promises have been posted yet. Nothing is agreed.]";
    return `[State: promises v${latest.version} were posted at ${latest.at}. Not agreed yet. Only record_agreement can record an agreement; never say anything is agreed, started or built.]`;
  }

  /**
   * Intake can take a minute to record a new request. A reply posted meanwhile
   * is shown as being read at once; it is answered when the record is there.
   */
  private async seenMeanwhile<T>(work: Promise<T>): Promise<T> {
    let settled = false;
    const done = work.finally(() => {
      settled = true;
    });
    const quiet = done.catch(() => undefined);
    while (!settled) {
      await Promise.race([quiet, this.o.sleep(this.o.pollMs ?? 2000)]);
      if (settled || this.queued !== undefined) continue;
      const list = await this.comments(false).catch(() => null);
      const replies = list === null ? [] : await this.fresh(list).catch(() => []);
      const waiting = replies.some((c) => agreeCommand(c.body ?? "") === null);
      if (waiting && !settled) this.queued = this.newComment();
    }
    return done;
  }

  /* ------------------------------------------------------------------ a turn */

  private price(m: Anthropic.Message): void {
    const u = m.usage;
    const split = u.cache_creation;
    const write5 = split?.ephemeral_5m_input_tokens ?? u.cache_creation_input_tokens ?? 0;
    const write1h = split?.ephemeral_1h_input_tokens ?? 0;
    const read = u.cache_read_input_tokens ?? 0;
    this.spent += priceRequest(this.o.model, { tokensIn: u.input_tokens, tokensOut: u.output_tokens, cacheRead: read, cacheWrite: write5, cacheWrite1h: write1h }) ?? 0;
    this.tokens.in += u.input_tokens + write5 + write1h;
    this.tokens.out += u.output_tokens;
    this.tokens.cached += read;
  }

  private async request(comment: TalkComment): Promise<Anthropic.Message> {
    const params: Anthropic.MessageStreamParams = {
      model: this.o.model,
      max_tokens: 16_000,
      system: [{ type: "text", text: this.system, cache_control: { type: "ephemeral" } }],
      cache_control: { type: "ephemeral" },
      tools: TALK_TOOLS as unknown as Anthropic.Tool[],
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: this.o.effort },
      messages: this.messages,
    };
    let first = true;
    return this.o.ask(params, {
      text: (d) => {
        if (first) comment.paragraph();
        first = false;
        comment.write(d);
      },
      thought: (d) => comment.thinking(d),
    });
  }

  /** Answer whatever is unanswered. */
  private newComment(): TalkComment {
    const comment = new TalkComment(this.o.gh, this.o.issue, this.o.clock ?? realClock, this.log);
    comment.looking("Reading the request");
    return comment;
  }

  /**
   * Say who is writing, in the record and on the status comment. For a new
   * request this is also where intake's work item arrives. Returns why the
   * conversation is not this job's, when it is not.
   */
  private async claim(pending: Promise<Entry | null> | null): Promise<{ readonly why: string; readonly say: string } | null> {
    if (pending !== null) {
      this.entry = await pending;
      if (this.entry === null) return { why: "intake did not open a conversation for this issue", say: "I couldn't find this request in the factory's records. Reply /retry to start it." };
      if (this.entry.status !== "in_conversation") return { why: `the request is ${this.entry.status}`, say: "This request is already being handled." };
      this.convo = (await readBrainstorm(this.o.gh, this.entry.work_item)) ?? empty(this.entry.work_item);
      if (heldLive(this.convo, this.o.now()) && this.convo.holder !== this.o.holder) return { why: "another job is holding this conversation", say: "This request is already being handled." };
    }
    await this.record((c) => this.held_(c, "writing"), "writing");
    await this.status("Talking it through. Writing a reply.");
    return null;
  }

  private take(): TalkComment {
    const comment = this.queued ?? this.newComment();
    this.queued = undefined;
    return comment;
  }

  private async turn(comment: TalkComment = this.take(), pending: Promise<Entry | null> | null = null): Promise<TalkReport | null> {
    // A retry with nothing new said still needs the turn to be theirs.
    if (this.messages.at(-1)?.role === "assistant") this.messages.push({ role: "user", content: "(They asked you to carry on.)" });
    this.push("user", this.stateLine());
    let proposal: Omit<Summary, "version" | "at" | "comment"> | null = null;
    let proposalSentBack = false;
    let agreeing: number | null = null;
    let stop: { kind: "done" | "unwanted"; reason: string } | null = null;
    let note = "";
    // The model reads while the record is written: neither waits for the other.
    let notOurs = false;
    const claimed = this.claim(pending).then((left) => {
      notOurs = left !== null;
      return left;
    });
    claimed.catch(() => undefined);

    for (let n = 0; ; n++) {
      if (notOurs) break;
      if (this.spent >= this.allowance) {
        note = `I've used this conversation's allowance ($${this.o.limitUsd.toFixed(2)}). An owner can raise \`limits.brainstorm_usd\` and reply /retry.`;
        break;
      }
      if (n >= MAX_REQUESTS_PER_TURN) {
        note = "I read a lot and still have not got to a reply. Reply /retry and I'll carry on from here.";
        break;
      }
      const m = await this.request(comment);
      this.price(m);
      this.messages.push({ role: "assistant", content: m.content });
      if (m.stop_reason === "refusal") {
        note = "I can't help with that as it is put. Tell me what you are trying to get done.";
        break;
      }
      if (m.stop_reason === "pause_turn") continue;
      const calls = m.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (calls.length === 0) break;
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of calls) {
        // A call cut off by the length limit has half its arguments.
        if (m.stop_reason === "max_tokens") {
          results.push({ type: "tool_result", tool_use_id: call.id, content: "your reply was cut off before this call was complete; make it again", is_error: true });
          continue;
        }
        const input = (typeof call.input === "object" && call.input !== null ? call.input : {}) as Record<string, unknown>;
        let content: string;
        let isError = false;
        if (call.name === "propose_promises") {
          const read = readProposal(input);
          // Fix 9: the person reads this, so it is asked whether they would understand it on first
          // reading. Not understood: it goes back to the writer once, with the reason.
          const asked = read === null || proposalSentBack
            ? { ok: true, reason: "" }
            : await judgeReadable(this.o.judge, "the plan for a request, shown to the person who asked for it: what will be built and the promises it is checked against", [read.build, ...read.promises].join("\n"));
          const tooLong = read === null ? [] : promiseProblems(read.promises);
          if (read === null) [content, isError] = ["build must be a sentence, promises a non-empty list of sentences, decisions and left_out lists of strings", true];
          else if (tooLong.length > 0) [content, isError] = [`Not posted. ${tooLong.join(" ")} Write one promise per outcome a person can see, in at most ${PROMISE_MAX_CHARS} characters; name the different ways inside that promise. There is no limit on how many promises there are, and the long detail goes in the details field.`, true];
          else if (!asked.ok) {
            proposalSentBack = true;
            [content, isError] = [`Not posted. ${sendBack("This plan", asked.reason)} Keep the long detail in the details field.`, true];
          } else {
            proposal = read;
            content = "Posted below your message for them to agree to. Add at most one sentence.";
          }
        } else if (call.name === "record_agreement") {
          const version = typeof input["version"] === "number" ? input["version"] : null;
          const said = [...(this.convo?.turns ?? [])].reverse().find((t) => t.who === "person");
          const refused = this.agreementRefusal(version, said);
          if (refused !== null) [content, isError] = [`Not recorded: ${refused} Tell them that in your words.`, true];
          else {
            agreeing = version;
            content = "Recorded. The factory tells them the build has started. Write nothing more.";
          }
        } else if (call.name === "stop_request") {
          const kind = input["kind"] === "done" ? "done" : input["kind"] === "unwanted" ? "unwanted" : null;
          if (kind === null) [content, isError] = ["kind is done or unwanted", true];
          else {
            stop = { kind, reason: (typeof input["reason"] === "string" ? input["reason"] : "") };
            content = "The request will be closed after your message. Say goodbye in one sentence, or nothing.";
          }
        } else if (call.name === "mark_duplicate") {
          const of = typeof input["of"] === "string" ? input["of"] : "";
          const other = this.openWork.find((w) => w.id === of);
          if (other === undefined) [content, isError] = ["that is not one of the open work items listed", true];
          else {
            proposal = { build: `This asks for the same thing as ${other.ref} ("${other.title}"). ${typeof input["why"] === "string" ? input["why"] : ""}`.trim(), promises: [], decisions: [], left_out: [], duplicate_of: of };
            content = "Posted below your message for them to confirm.";
          }
        } else {
          comment.looking(describeTool(call.name, input));
          const r = runRepoTool(this.o.root, call.name, input);
          [content, isError] = [r.content, r.isError];
        }
        results.push({ type: "tool_result", tool_use_id: call.id, content, ...(isError ? { is_error: true } : {}) });
      }
      this.messages.push({ role: "user", content: results });
      if (agreeing !== null) break;
    }

    if (agreeing !== null) {
      const left = pending === null ? await claimed : await this.seenMeanwhile(claimed);
      if (left === null) {
        const said = [...(this.convo?.turns ?? [])].reverse().find((t) => t.who === "person")!;
        this.queued = comment;
        const r = await this.recordAgreement(agreeing, said);
        if (r.end !== null) return r.end;
        await this.addTurns([{ at: this.o.now().toISOString(), who: "factory", text: r.why }], "waiting");
        return null;
      }
    }

    if (note !== "") comment.paragraph();
    if (note !== "") comment.write(note);
    // The message is whole as soon as it is written; filing it can follow.
    await comment.finish(proposal === null ? (stop === null ? "I have nothing to add yet. Tell me more, or reply /retry." : "") : "Here is what I'd build, as promises.");
    const left = pending === null ? await claimed : await this.seenMeanwhile(claimed);
    if (left !== null) {
      await (this.queued === undefined ? this.say(left.say) : this.take().finish(left.say));
      return this.report("left", left.why);
    }
    const at = this.o.now().toISOString();
    const steps = comment.steps.filter((s) => s.text !== "Reading the request");
    this.activity.push(...comment.steps.map((s) => ({ ...s, at })));
    const turns: BrainstormTurn[] = [
      { at, who: "factory", text: comment.text, ...(comment.id === null ? {} : { comment: comment.id }), ...(steps.length === 0 ? {} : { activity: steps.slice(-60) }) },
    ];
    this.last = comment.text.split("\n").find((l) => l.includes("?")) ?? comment.text.split("\n")[0] ?? null;

    if (proposal !== null && stop === null) {
      const summary: Summary = { ...proposal, version: (this.convo?.summaries?.at(-1)?.version ?? 0) + 1, at };
      const posted = await postOnce(this.o.gh, this.o.issue, summaryComment(this.entry!.work_item, sane(summary), FACTORY_MARKER));
      this.last = `proposed v${summary.version}: ${summary.build}`;
      turns.push({ at, who: "factory", text: `Proposed summary v${summary.version}:\n${summaryText(summary)}`, comment: posted.id });
      await this.addTurns(turns, "waiting", { summaries: [...(this.convo?.summaries ?? []), { ...sane(summary), comment: posted.id }], open: [], understood: summaryText(summary) });
    } else {
      await this.addTurns(turns, "waiting");
    }
    // What is kept for the next request has to be complete: an answer after
    // their last word, and no tool call left without its result.
    const tail = this.messages.at(-1)!;
    if (tail.role === "user") this.messages.push({ role: "assistant", content: note === "" ? "(Waiting for their reply.)" : note });
    else if (Array.isArray(tail.content) && tail.content.some((b) => b.type === "tool_use")) tail.content = note === "" ? "(Waiting for their reply.)" : note;

    if (stop !== null) {
      if (this.queued !== undefined) await this.take().finish("This request is being closed.");
      await this.release("stopped");
      await this.record((c) => ({ ...c, closed_at: at }), "closed");
      const by = [...(this.convo?.turns ?? [])].reverse().find((t) => t.who === "person")?.login ?? this.issue.user?.login ?? "someone";
      await stopRequest({ gh: this.o.gh, workItem: this.entry!.work_item, issue: this.o.issue, why: stop.kind, actor: by, now: at, ...(Number(this.o.holder) > 0 ? { keepRun: Number(this.o.holder) } : {}) });
      await this.status(stop.kind === "done" ? "Stopped: it is already done." : "Stopped, as you asked.");
      return this.report("stopped", stop.reason);
    }
    await this.status(
      this.spent >= this.allowance
        ? "Stopped: the conversation's allowance is spent."
        : proposal !== null
          ? "Waiting on you: agree to the summary, or say what's wrong."
          : "Waiting on you.",
    );
    return null;
  }

  /* ----------------------------------------------------------------- waiting */

  private async waitForReplies(): Promise<TalkReport | null> {
    const started = this.o.now().getTime();
    let beat = started;
    let looked = started;
    for (;;) {
      const list = await this.comments(true).catch((e: unknown) => {
        this.log(`could not read replies: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      });
      if (list !== null) {
        const replies = await this.fresh(list);
        if (replies.length > 0) {
          const h = await this.hear(replies);
          if (h.end !== null) return h.end;
          if (h.answer) return null;
        }
      }
      const now = this.o.now().getTime();
      if (now - looked >= STATE_EVERY_MS) {
        looked = now;
        const gone = await this.gone().catch(() => null);
        if (gone !== null) return gone;
      }
      if (now - started >= this.o.idleMs || this.old()) return this.park();
      if (now - beat >= HEARTBEAT_EVERY_MS) {
        beat = now;
        await this.record((c) => this.held_(c, "waiting"), "heartbeat").catch(() => undefined);
      }
      await this.o.sleep(this.o.pollMs ?? 2000);
    }
  }

  /** Near the end of what one Actions job may run. */
  private old(): boolean {
    return this.o.now().getTime() - this.begun >= JOB_MS;
  }

  /**
   * Whether the issue or the factory's records have changed since the last
   * look. An unchanged answer costs none of the hour's requests, and a
   * conversation looks several times a minute for as long as it waits.
   */
  private async moved(): Promise<boolean> {
    let moved = false;
    for (const path of [`repos/${this.o.gh.repo}/issues/${this.o.issue}`, `repos/${this.o.gh.repo}/git/ref/factory/data`]) {
      const res = await this.o.gh.getConditional<unknown>(path, this.seen.get(path));
      if (res.etag !== undefined) this.seen.set(path, res.etag);
      if (res.status !== 304) moved = true;
    }
    return moved;
  }

  /** The request ended some other way: closed, dropped, or agreed to elsewhere. */
  private async gone(): Promise<TalkReport | null> {
    if (!(await this.moved().catch(() => true))) return null;
    const issue = await this.o.gh.get<Issue>(`repos/${this.o.gh.repo}/issues/${this.o.issue}`);
    const item = await new FactoryStore(this.o.gh).get<{ status: string }>(workItemPath(this.entry!.work_item), "work-item");
    if (issue.state === "open" && item?.status === "in_conversation") return null;
    const convo = await readBrainstorm(this.o.gh, this.entry!.work_item).catch(ifBroken("the conversation record", null, "An agreement recorded in it is not noticed."));
    if (convo?.agreed !== undefined) return this.report("agreed", "agreed to while this job waited");
    await this.release("stopped").catch(() => undefined);
    return this.report("left", issue.state !== "open" ? "the issue was closed" : `the request is ${item?.status ?? "gone"}`);
  }

  /**
   * Stop holding the conversation, without losing a reply that crosses the
   * moment. First say nobody is holding it, then look once more: a reply
   * posted before the look is answered here, and one posted after it finds no
   * holder and starts the next job.
   */
  private async park(): Promise<TalkReport | null> {
    await this.release("parking");
    const replies = await this.fresh((await this.comments(false)) ?? []);
    if (replies.length > 0 && this.old()) {
      await this.release("parked");
      await this.o.gh.dispatchWorkflow("factory-talk.yml", undefined, { issue: String(this.o.issue) });
      return this.report("parked", "this job reached its time limit; the next one answers");
    }
    if (replies.length > 0) {
      await this.record((c) => this.held_(c, "writing"), "resumed");
      const h = await this.hear(replies);
      if (h.end !== null) return h.end;
      if (h.answer) return null;
      await this.release("parking");
    }
    await this.release("parked");
    await this.status("Paused. Your reply wakes it, in about half a minute.");
    return this.report("parked", "nobody replied for a while");
  }

  /* --------------------------------------------------------------------- run */

  async run(): Promise<TalkReport> {
    this.begun = this.o.now().getTime();
    const found = await this.findEntry();
    const kind = this.kind();
    if (found === null) {
      // A comment that starts the request again (/retry, after a closed PR or a
      // dropped request) is answered at once, like a new issue: intake opens
      // the request alongside, and this job learns it on the way. Waiting for
      // intake to start this job again made the person wait 84 s (#120).
      if (this.o.eventName === "issue_comment" && !((kind === "feature" || kind === "bug") && (await this.restartAsked()))) {
        return this.report("skipped", "no request is open for this issue");
      }
      if (kind === "tidy" || kind === "harden") return this.report("skipped", `a ${kind} request is not talked through`);
      const author = this.issue.user?.login ?? "";
      if (!(await this.trusted(author, this.issue.author_association ?? "NONE", this.issue.user?.type === "Bot"))) {
        return this.report("skipped", "the author is not trusted yet; nothing starts until the request is admitted");
      }
    } else {
      this.entry = found;
      if (found.status !== "in_conversation") return this.report("skipped", `the request is ${found.status}`);
    }

    // A feature or a bug is certainly a conversation, so it starts at once and
    // learns its work item on the way. Anything else waits to be routed.
    let pending: Promise<Entry | null> | null = null;
    if (this.entry === null) {
      if (kind === "feature" || kind === "bug") pending = this.waitForEntry();
      else {
        this.entry = await this.waitForEntry();
        if (this.entry === null || this.entry.status !== "in_conversation") {
          return this.report("skipped", this.entry === null ? "intake recorded no request for this issue" : `the request is ${this.entry.status}`);
        }
      }
    }

    if (this.entry !== null) this.convo = await readBrainstorm(this.o.gh, this.entry.work_item);
    if (heldLive(this.convo, this.o.now()) && this.convo!.holder !== this.o.holder) return this.report("skipped", "another job is holding this conversation");
    this.lastSeen = this.convo?.last_comment_id ?? 0;
    this.spentBefore = this.convo?.spent_usd ?? 0;
    const lastTurn = this.convo?.turns.at(-1);
    if (lastTurn !== undefined) this.since = new Date(Date.parse(lastTurn.at) - 10 * 60_000).toISOString();

    // Agreed, but the build was never started: finish that.
    if (this.convo?.agreed !== undefined) {
      const running = await this.o.runningRuns().catch(ifBroken("how many runs are going", 0, "It counts none, so more runs may start than are allowed."));
      await agree({ gh: this.o.gh, workItem: this.entry!.work_item, version: this.convo.agreed.version, by: this.convo.agreed.by, now: this.o.now().toISOString(), maxRuns: this.o.maxRuns, running });
      return this.report("agreed", "the agreement was already recorded");
    }

    this.openWork = await this.otherWork().catch(ifBroken("the other open requests", [], "The agent is told of none."));
    await this.restore();
    const replies = await this.fresh((await this.comments(false)) ?? []);
    const unanswered = lastTurn === undefined || lastTurn.who === "person";
    let answer = unanswered;
    if (this.entry !== null && replies.length > 0) {
      const h = await this.hear(replies);
      if (h.end !== null) return h.end;
      answer = answer || h.answer;
    }
    if (!answer) return this.report("skipped", "nothing is waiting for an answer");

    const remaining = Math.round((this.o.limitUsd - this.spentBefore) * 100) / 100;
    if (remaining < 0.01) {
      await this.take().finish(`This conversation has used its allowance ($${this.o.limitUsd.toFixed(2)}). An owner can raise \`limits.brainstorm_usd\`, then reply /retry.`);
      await this.status("Stopped: the conversation's allowance is spent.");
      return this.report("refused", "the conversation's allowance is spent");
    }
    // On the page before the money is held and the request is on record.
    const first = this.take();
    const hold = await this.o.money.reserve(remaining);
    if (!hold.ok) {
      await first.finish(`I can't start: ${hold.reason}. The monthly budget is on the dashboard's Factory page; reply /retry after raising it.`);
      await this.status(`Stopped: over budget. ${hold.reason}.`);
      return this.report("refused", hold.reason);
    }
    this.held = true;
    this.allowance = hold.allowanceUsd;

    try {
      let comment: TalkComment | undefined = first;
      for (;;) {
        const ended = await this.turn(comment, pending);
        comment = undefined;
        pending = null;
        if (ended !== null) return ended;
        if (this.spent >= this.allowance) {
          await this.release("parked");
          return this.report("parked", "the allowance is spent");
        }
        const after = await this.waitForReplies();
        if (after !== null) return after;
      }
    } catch (e) {
      const why = redact(e instanceof Error ? e.message : String(e)).slice(0, 300);
      await this.say(`Something on the factory's side broke while I was answering (${why}). This is a factory problem, not something you need to answer. Reply /retry and I'll pick it up from here.`);
      await this.release("parked").catch(() => undefined);
      await this.status("Stopped: a factory problem. Reply /retry to carry on.");
      return this.report("failed", why);
    }
  }
}

function sane(s: Summary): Summary {
  return {
    ...s,
    // Nothing is cut for length: detail is placed, never dropped.
    build: saneComment(s.build, Infinity),
    promises: s.promises.map((d) => saneComment(d, Infinity)).filter((d) => d !== ""),
    decisions: s.decisions.map((d) => saneComment(d, Infinity)).filter((d) => d !== ""),
    left_out: s.left_out.map((d) => saneComment(d, Infinity)).filter((d) => d !== ""),
    ...(s.details === undefined || s.details.trim() === "" ? {} : { details: saneComment(s.details, Infinity) }),
  };
}

/** Summaries of both, one per version, in order; nothing already recorded is removed. */
function bothSummaries(a: Brainstorm["summaries"], b: Brainstorm["summaries"]): NonNullable<Brainstorm["summaries"]> {
  const by = new Map([...(b ?? []), ...(a ?? [])].map((s) => [s.version, s]));
  return [...by.values()].sort((x, y) => x.version - y.version);
}

/**
 * The record as read, with whatever this job already wrote put back. GitHub can
 * drop a write that landed, and the check that makes it again comes later than
 * a quick reply: read in between, the record has lost the first summary, and
 * the next one was numbered v1 again.
 */
export function restoreDropped(read: Brainstorm, known: Brainstorm | null | undefined): Brainstorm {
  if (known === null || known === undefined) return read;
  const key = (t: BrainstormTurn): string => `${t.who} ${t.comment ?? `${t.at} ${t.text}`}`;
  const have = new Set(read.turns.map(key));
  const missing = known.turns.filter((t) => !have.has(key(t)));
  const lostSummaries = (known.summaries ?? []).some((s) => !(read.summaries ?? []).some((r) => r.version === s.version));
  if (missing.length === 0 && !lostSummaries) return read;
  const summaries = lostSummaries ? bothSummaries(read.summaries, known.summaries) : read.summaries;
  const newer = (known.summaries?.at(-1)?.version ?? 0) > (read.summaries?.at(-1)?.version ?? 0);
  return {
    ...read,
    turns: [...read.turns, ...missing].sort((x, y) => x.at.localeCompare(y.at)),
    ...(summaries === undefined ? {} : { summaries }),
    ...(lostSummaries && newer && known.understood !== undefined ? { understood: known.understood } : {}),
  };
}

/**
 * What a write made again puts on the record: what this job knows now, added to
 * what is there. Nothing is taken off, an agreed or closed record keeps its
 * state, and so does one another job holds. Null when nothing is missing.
 */
export function remadeRecord(read: Brainstorm, mine: Brainstorm, holder: string): Brainstorm | null {
  let next: Brainstorm = restoreDropped(read, mine);
  const settled = read.agreed !== undefined || read.closed_at !== undefined;
  if (!settled && (read.holder === undefined || read.holder === holder)) {
    const { holder: _h, heartbeat_at: _b, ...rest } = next;
    next = {
      ...rest,
      ...(mine.state === undefined ? {} : { state: mine.state }),
      ...(mine.holder === undefined ? {} : { holder: mine.holder }),
      ...(mine.heartbeat_at === undefined ? {} : { heartbeat_at: mine.heartbeat_at }),
      ...(mine.closed_at === undefined ? {} : { closed_at: mine.closed_at }),
    };
  }
  const seen = Math.max(read.last_comment_id ?? 0, mine.last_comment_id ?? 0);
  const spent = Math.max(read.spent_usd ?? 0, mine.spent_usd ?? 0);
  next = {
    ...next,
    ...(seen === 0 ? {} : { last_comment_id: seen }),
    ...(spent === 0 ? {} : { spent_usd: spent }),
  };
  const same = (x: Brainstorm): string => JSON.stringify(Object.entries(x).sort(([p], [q]) => p.localeCompare(q)));
  return same(next) === same(read) ? null : next;
}

/** Promises that are too long to be one outcome. */
export function promiseProblems(promises: readonly string[]): readonly string[] {
  return promises.flatMap((p, i) => (p.length > PROMISE_MAX_CHARS ? [`Promise ${i + 1} is ${p.length} characters; the most is ${PROMISE_MAX_CHARS}.`] : []));
}

function readProposal(input: Readonly<Record<string, unknown>>): Omit<Summary, "version" | "at" | "comment"> | null {
  const build = typeof input["build"] === "string" ? input["build"].trim() : "";
  const list = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v.map((x) => x.trim()).filter((x) => x !== "") : null);
  const promises = list(input["promises"]);
  const decisions = list(input["decisions"]);
  const leftOut = list(input["left_out"]);
  const details = typeof input["details"] === "string" ? input["details"].trim() : "";
  return build === "" || promises === null || promises.length === 0 || decisions === null || leftOut === null
    ? null
    : { build, promises, decisions, left_out: leftOut, ...(details === "" ? {} : { details }) };
}

export async function runTalk(o: TalkOptions): Promise<TalkReport> {
  const issue = await o.gh.get<Issue>(`repos/${o.gh.repo}/issues/${o.issue}`);
  const skipped = (why: string): TalkReport => ({ workItem: null, kind: "skipped", why, spentUsd: 0, tokens: { in: 0, out: 0, cached: 0 }, activity: [], held: false, last: null });
  if (issue.pull_request !== undefined) return skipped("a pull request is not a request");
  if (issue.state !== "open") return skipped("the issue is closed");
  // One loader for every pipeline: the agent's picture with the owners' corrections on top.
  const context = await loadContext({ data: (p) => new FactoryStore(o.gh).data.read(p), repo: diskRepo(o.root) }, o.now().toISOString()).catch(ifBroken("the picture of the product", undefined, "The conversation starts without it."));
  return new Conversation(o, issue, context).run();
}
