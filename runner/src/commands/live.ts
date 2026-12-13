/**
 * `bsf live`: what a running agent is doing, published while it does it.
 *
 * A role's agent step was a black box until it ended. This runs beside it on
 * the runner (started by a pre-agent step, stopped by a post-step) and reads
 * the two files gh-aw writes as the agent works: the stream log, for what it
 * is doing, and the API proxy's usage log, for exactly what it has spent. It
 * publishes them to one check run per step (`factory/live: <role>`), which
 * the dashboard reads and GitHub shows on the PR, and keeps one status comment
 * on the request's issue up to date.
 *
 * Writes are throttled: at most one every 30 seconds, only when something
 * changed, with a heartbeat every two minutes, so a step stays far under
 * GitHub's content-write limits even with several agents at once.
 */
import { awfCost } from "../lib/awf-cost.js";
import { activityFrom, type Activity, BUDGET_DONE } from "../lib/stream-events.js";
import { redact } from "./mine.js";
import { rateLimited } from "../lib/github.js";
import { limit, LIMITS } from "../lib/limits.js";
import { ifBroken } from "../lib/factory-fault.js";

export const LIVE_CHECK_PREFIX = "factory/live: ";
export const STATUS_MARK = (workItem: string): string => `<!-- bsf:status:${workItem} -->`;

const PR_LINE_OPEN = "<!-- bsf:live-pr -->";
const PR_LINE_CLOSE = "<!-- /bsf:live-pr -->";

/**
 * A pull request body with the "In progress" line set (or, with null, taken
 * out). The line sits under the report's marker, or first when there is none;
 * anything else in the body is kept as it was. The report's own render
 * replaces the whole body, so the line never outlives the step.
 */
export function withProgressLine(body: string, line: string | null): string {
  const open = body.indexOf(PR_LINE_OPEN);
  const close = body.indexOf(PR_LINE_CLOSE, open);
  let rest = body;
  if (open >= 0 && close >= 0) rest = (body.slice(0, open) + body.slice(close + PR_LINE_CLOSE.length)).replace(/^\n+/, "").replace(/\n{3,}/g, "\n\n");
  if (line === null) return rest;
  const block = `${PR_LINE_OPEN}\n> **In progress.** ${line}\n${PR_LINE_CLOSE}\n`;
  const marker = /^<!-- bsf:pr-report v1 -->\n/;
  return marker.test(rest) ? rest.replace(marker, (m) => `${m}${block}`) : `${block}\n${rest}`;
}
export const PUBLISH_EVERY_MS = LIMITS.progress_publish_seconds.default * 1000;
export const HEARTBEAT_MS = LIMITS.progress_heartbeat_seconds.default * 1000;
export const COMMENT_EVERY_MS = LIMITS.progress_comment_seconds.default * 1000;
/** How many lines a check shows. */
export const FEED_LINES = 12;
/** How many lines a step keeps, and so how many its record shows once it has ended. */
export const KEPT_LINES = 2000;

const ROLE_NAMES: Readonly<Record<string, string>> = {
  triage: "Triage",
  reproduce: "Reproduce",
  talk: "Conversation",
  brainstorm: "Conversation",
  spec: "Spec",
  builder: "Builder",
  verifier: "Verifier",
  briefer: "Briefer",
  garden: "Nightly audit",
  hardener: "Hardener",
  scorer: "Scorer",
  setup: "Setup",
  walkthrough: "Walkthrough",
  gate: "Checks",
  merge: "Merge",
};

export interface LiveLine extends Activity {
  /** ISO time it was seen. */
  readonly at: string;
}

export interface BuilderPhase {
  readonly name: "triage" | "spec" | "build";
  readonly at: string;
  readonly spendAtStart: number | null;
}

export interface LiveState {
  readonly builderPhases?: readonly BuilderPhase[];
  readonly role: string;
  readonly workItem: string | null;
  readonly startedAt: string;
  readonly lines: readonly LiveLine[];
  readonly spentUsd: number | null;
  readonly capUsd: number | null;
  readonly attempt: number;
  readonly finished: "success" | "neutral" | null;
  readonly heartbeatAt: string;
  /**
   * The agent said it is done. Its job is not: it still saves the work and
   * hands on, so the step is never called finished from this alone (#120 read
   * "Builder (finished)" for 34 minutes while its job ran).
   */
  readonly agentDone?: boolean;
  /** The pipeline's steps in order, from the plan that runs it; null when not known. */
  readonly plan?: readonly string[] | null;
}

/**
 * Everything one step showed while it ran, kept on the data ref once it ends:
 * `activity/<actions run>/<role>-<attempt>.json`. The check shows the last few
 * lines and the live record is deleted with the run, so without this the page
 * of a finished run had nothing of what a person had been watching.
 */
export interface ActivityDoc {
  readonly builder_phases?: readonly BuilderPhase[];
  readonly schema: "activity/1";
  readonly actions_run: number;
  readonly role: string;
  readonly attempt: number;
  readonly work_item: string | null;
  readonly check_id: number | null;
  readonly run_url: string | null;
  readonly started_at: string;
  readonly ended_at: string;
  readonly finished: "success" | "neutral" | null;
  readonly spent_usd: number | null;
  readonly lines: readonly LiveLine[];
}

export function activityDoc(s: LiveState, o: { readonly actionsRun: number; readonly checkId: number | null; readonly runUrl: string | null; readonly now: Date }): ActivityDoc {
  return {
    schema: "activity/1",
    actions_run: o.actionsRun,
    role: s.role,
    attempt: s.attempt,
    work_item: s.workItem,
    check_id: o.checkId,
    run_url: o.runUrl,
    started_at: s.startedAt,
    ended_at: o.now.toISOString(),
    finished: s.finished,
    spent_usd: s.spentUsd,
    ...(s.builderPhases === undefined ? {} : { builder_phases: s.builderPhases }),
    lines: s.lines.slice(-KEPT_LINES),
  };
}

export const activityDir = (actionsRun: number | string): string => `activity/${actionsRun}/`;

/** Where a step's activity goes: `<role>-<attempt>.json`, numbered when two steps of a role share an attempt. */
export function activityPath(actionsRun: number, role: string, attempt: number, existing: readonly string[]): string {
  const base = `${activityDir(actionsRun)}${role}-${attempt}`;
  for (let n = 1; ; n++) {
    const p = n === 1 ? `${base}.json` : `${base}-${n}.json`;
    if (!existing.includes(p)) return p;
  }
}

/** The machine-readable block the dashboard parses out of the check's summary. */
export interface LivePayload {
  readonly builder_phases?: readonly BuilderPhase[];
  readonly schema: "live-progress/1";
  readonly role: string;
  readonly work_item: string | null;
  readonly started_at: string;
  readonly heartbeat_at: string;
  readonly spent_usd: number | null;
  readonly cap_usd: number | null;
  readonly attempt: number;
  readonly finished: "success" | "neutral" | null;
  readonly lines: readonly { readonly at: string; readonly kind: string; readonly text: string; readonly tool?: string }[];
}

/** Secret values the sandbox registered, and the generic patterns. Long values first. */
export function redactor(values: readonly string[]): (text: string) => string {
  const vs = [...new Set(values)].filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const v of vs) out = out.split(v).join("[redacted]");
    return redact(out);
  };
}

export function roleName(role: string): string {
  return ROLE_NAMES[role] ?? role.charAt(0).toUpperCase() + role.slice(1);
}

export function elapsed(fromIso: string, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(fromIso)) / 1000));
  const m = Math.floor(s / 60);
  return m === 0 ? `${s}s` : m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** `Builder: running tests, $0.84 of $2.50, 6m 10s` */
export function liveTitle(s: LiveState, now: Date): string {
  const last = [...s.lines].reverse().find((l) => l.kind === "tool" || l.kind === "result" || l.kind === "done" || l.kind === "phase");
  const doing = s.finished !== null ? (s.finished === "success" ? "finished" : "stopped") : last === undefined ? "starting" : last.text.charAt(0).toLowerCase() + last.text.slice(1);
  const spend = s.spentUsd === null ? null : s.capUsd === null ? usd(s.spentUsd) : `${usd(s.spentUsd)} of ${usd(s.capUsd)}`;
  const t = [`${roleName(s.role)}: ${doing}`, spend, elapsed(s.startedAt, now)].filter((x): x is string => x !== null).join(", ");
  return t.length <= 240 ? t : `${t.slice(0, 239)}…`;
}

export function payloadOf(s: LiveState): LivePayload {
  return {
    schema: "live-progress/1",
    role: s.role,
    work_item: s.workItem,
    started_at: s.startedAt,
    heartbeat_at: s.heartbeatAt,
    spent_usd: s.spentUsd,
    ...(s.builderPhases === undefined ? {} : { builder_phases: s.builderPhases }),
    cap_usd: s.capUsd,
    attempt: s.attempt,
    finished: s.finished,
    lines: s.lines.slice(-FEED_LINES).map((l) => ({ at: l.at, kind: l.kind, text: l.text, ...(l.tool === undefined ? {} : { tool: l.tool }) })),
  };
}

const MARK_OPEN = "<!-- bsf:live ";
const MARK_CLOSE = " -->";

/** The check's summary: the payload for machines, then the feed for people. */
export function liveSummary(s: LiveState, now: Date): string {
  const p = payloadOf(s);
  const feed = p.lines.length === 0 ? "_Nothing yet._" : [...p.lines].reverse().map((l) => `- \`${l.at.slice(11, 19)}\` ${l.text.replace(/`/g, "'")}`).join("\n");
  return [
    `${MARK_OPEN}${JSON.stringify(p).replace(/--/g, "\\u002d\\u002d")}${MARK_CLOSE}`,
    `**${liveTitle(s, now)}**`,
    "",
    feed,
    "",
    `Attempt ${s.attempt}. Last heartbeat ${s.heartbeatAt.slice(11, 19)} UTC.`,
  ].join("\n");
}

/** The payload back out of a check's summary, or null. */
export function parseLiveSummary(summary: string | null | undefined): LivePayload | null {
  if (summary === null || summary === undefined) return null;
  const i = summary.indexOf(MARK_OPEN);
  const j = summary.indexOf(MARK_CLOSE, i + MARK_OPEN.length);
  if (i < 0 || j < 0) return null;
  try {
    const p = JSON.parse(summary.slice(i + MARK_OPEN.length, j)) as LivePayload;
    return p.schema === "live-progress/1" ? p : null;
  } catch {
    return null;
  }
}

/** The issue's status comment. Edited in place, so it notifies nobody. */
export function statusComment(s: LiveState, links: { readonly dashboard?: string; readonly run?: string }, now: Date): string {
  const last = [...s.lines].reverse().slice(0, 3).map((l) => `> ${l.text}`);
  const spend = s.spentUsd === null ? "" : ` · ${usd(s.spentUsd)} so far`;
  const linkLine = [links.dashboard === undefined ? null : `[Dashboard](${links.dashboard})`, links.run === undefined ? null : `[Run](${links.run})`]
    .filter((x): x is string => x !== null)
    .join(" · ");
  const stopped = s.finished === "neutral" ? (s.lines.some((l) => l.kind === "done" && l.text.startsWith(BUDGET_DONE)) ? " (stopped on budget)" : " (stopped)") : "";
  // This reporter watches the agent. Its job goes on after the agent is done, so the step is never "finished" here.
  const wrapping = stopped === "" && (s.agentDone === true || s.finished === "success") ? ", saving its work and handing on" : "";
  const plan = s.plan === null || s.plan === undefined || !s.plan.includes(s.role) ? null : `Steps: ${s.plan.map((r) => (r === s.role ? `**${roleName(r)}**` : roleName(r))).join(" → ")}`;
  return [
    STATUS_MARK(s.workItem ?? ""),
    `**Now:** ${roleName(s.role)}${stopped}${wrapping} · ${elapsed(s.startedAt, now)}${spend}`,
    ...(plan === null ? [] : [plan]),
    ...(last.length === 0 ? [] : ["", ...last]),
    ...(linkLine === "" ? [] : ["", linkLine]),
    "",
    `<sub>Updated ${now.toISOString().slice(11, 16)} UTC. This comment is kept up to date while the factory works.</sub>`,
  ].join("\n");
}

/** The status comment between and after steps: one headline, saying what is true now. */
export function standingComment(workItem: string, headline: string, now: Date, run?: string): string {
  return [
    STATUS_MARK(workItem),
    `**Now:** ${headline}`,
    ...(run === undefined ? [] : ["", `[Run](${run})`]),
    "",
    `<sub>Updated ${now.toISOString().slice(11, 16)} UTC. This comment is kept up to date while the factory works.</sub>`,
  ].join("\n");
}

/**
 * Put a headline on a request's status comment, creating it if there is none.
 * It only shows, so a failure to write it is swallowed.
 */
export async function setStatus(
  gh: { readonly repo: string; get<T>(path: string): Promise<T>; send<T>(method: "POST" | "PATCH", path: string, body: unknown): Promise<T> },
  issue: number,
  workItem: string,
  headline: string,
  now: Date,
): Promise<void> {
  try {
    const body = standingComment(workItem, headline.length > 700 ? `${headline.slice(0, 699)}…` : headline, now);
    const mark = STATUS_MARK(workItem);
    const found = (await gh.get<{ id: number; body?: string }[]>(`repos/${gh.repo}/issues/${issue}/comments?per_page=100`)).find((c) => (c.body ?? "").startsWith(mark));
    if (found === undefined) await gh.send("POST", `repos/${gh.repo}/issues/${issue}/comments`, { body });
    else await gh.send("PATCH", `repos/${gh.repo}/issues/comments/${found.id}`, { body });
  } catch {
    /* the request carries on without its headline */
  }
}

/** Whether to write now: something changed and 30s passed, or the heartbeat is due. */
export function shouldPublish(o: { readonly changed: boolean; readonly lastAt: number | null; readonly now: number; readonly every?: number; readonly heartbeat?: number }): boolean {
  if (o.lastAt === null) return true;
  const since = o.now - o.lastAt;
  if (o.changed && since >= (o.every ?? limit("progress_publish_seconds") * 1000)) return true;
  return since >= (o.heartbeat ?? limit("progress_heartbeat_seconds") * 1000);
}

/** What the reporter needs from the outside: files and GitHub. */
export interface LiveIO {
  /** Bytes of the stream log after `offset`, and the new offset. */
  readonly readLog: (offset: number) => { readonly text: string; readonly offset: number };
  readonly readUsage: () => string;
  /** Tell the agent where it stands: what the step has spent and what it may spend, in dollars. Called when the spending changes. */
  readonly writeLimits?: (spentUsd: number, capUsd: number) => void;
  /** Lines of the phases file after `offset` (`bsf sandbox start` and the like write it). */
  readonly readBuilderPhases?: () => readonly Pick<BuilderPhase, "name" | "at">[];
  readonly readPhases?: (offset: number) => { readonly text: string; readonly offset: number };
  readonly createCheck: (title: string, summary: string) => Promise<number>;
  readonly updateCheck: (id: number, title: string, summary: string, conclusion?: "success" | "neutral") => Promise<void>;
  /** Create or edit the status comment; returns its id, or null while there is no issue to comment on yet. */
  readonly upsertComment?: (id: number | null, body: string) => Promise<number | null>;
  readonly now: () => Date;
  readonly log?: (line: string) => void;
}

/** The reporter's loop, one tick at a time, so it can be driven by a test. */
export class LiveReporter {
  private state: LiveState;
  private offset = 0;
  private phaseOffset = 0;
  private checkId: number | null = null;
  private commentId: number | null = null;
  private lastPublish: number | null = null;
  private lastComment: number | null = null;
  private dirty = true;
  private readonly clean: (t: string) => string;

  constructor(
    private readonly io: LiveIO,
    init: { readonly role: string; readonly workItem: string | null; readonly capUsd: number | null; readonly attempt: number; readonly redactValues?: readonly string[]; readonly links?: { readonly dashboard?: string; readonly run?: string }; readonly plan?: () => readonly string[] | null },
  ) {
    const now = io.now().toISOString();
    this.state = { role: init.role, workItem: init.workItem, startedAt: now, lines: [], spentUsd: null, capUsd: init.capUsd, attempt: init.attempt, finished: null, heartbeatAt: now };
    this.clean = redactor(init.redactValues ?? []);
    if (init.capUsd !== null) io.writeLimits?.(0, init.capUsd);
    this.links = init.links ?? {};
    this.planOf = init.plan ?? (() => null);
  }

  private readonly planOf: () => readonly string[] | null;

  private readonly links: { readonly dashboard?: string; readonly run?: string };

  get current(): LiveState {
    return this.state;
  }

  get check(): number | null {
    return this.checkId;
  }

  /** Read what is new. Returns whether anything changed. */
  read(): boolean {
    const { text, offset } = this.io.readLog(this.offset);
    this.offset = offset;
    const at = this.io.now().toISOString();
    const phases: LiveLine[] = [];
    if (this.io.readPhases !== undefined) {
      const read = this.io.readPhases(this.phaseOffset);
      this.phaseOffset = read.offset;
      for (const line of read.text.split("\n")) {
        try {
          const o = JSON.parse(line) as { at?: string; phase?: string };
          if (typeof o.phase === "string") phases.push({ kind: "phase", text: this.clean(o.phase), at: typeof o.at === "string" ? o.at : at });
        } catch {
          /* a partial line */
        }
      }
    }
    const builderPhases = [...(this.state.builderPhases ?? [])];
    for (const entry of this.io.readBuilderPhases?.() ?? []) {
      const index = ["triage", "spec", "build"].indexOf(entry.name);
      const last = builderPhases.at(-1);
      if (last !== undefined && index <= ["triage", "spec", "build"].indexOf(last.name)) continue;
      builderPhases.push({ ...entry, spendAtStart: this.state.spentUsd });
      phases.push({ kind: "phase", text: entry.name[0]!.toUpperCase() + entry.name.slice(1), at: entry.at });
    }
    const fresh = [...phases, ...activityFrom(text).map((a) => ({ ...a, text: this.clean(a.text), at }))];
    const spent = awfCost(this.io.readUsage())?.usd ?? null;
    let changed = fresh.length > 0;
    let finished = this.state.finished;
    let agentDone = this.state.agentDone === true;
    const done = fresh.find((l) => l.kind === "done");
    // The agent finishing is recorded as that; only a stop is a conclusion of its own.
    if (done !== undefined && finished === null) {
      if (done.text === "Finished") agentDone = true;
      else finished = "neutral";
    }
    if (spent !== null && spent !== this.state.spentUsd) {
      changed = true;
      if (this.state.capUsd !== null) this.io.writeLimits?.(spent, this.state.capUsd);
    }
    if (changed) {
      this.state = {
        ...this.state,
        lines: [...this.state.lines, ...fresh].slice(-KEPT_LINES),
        spentUsd: spent ?? this.state.spentUsd,
        finished,
        agentDone,
        ...(builderPhases.length === 0 ? {} : { builderPhases }),
      };
      this.dirty = true;
    }
    return changed;
  }

  /** Publish if due. */
  async tick(): Promise<void> {
    this.read();
    const now = this.io.now();
    if (this.checkId === null) {
      this.state = { ...this.state, heartbeatAt: now.toISOString() };
      this.checkId = await this.io.createCheck(liveTitle(this.state, now), liveSummary(this.state, now));
      this.lastPublish = now.getTime();
      this.dirty = false;
    } else if (shouldPublish({ changed: this.dirty, lastAt: this.lastPublish, now: now.getTime() })) {
      this.state = { ...this.state, heartbeatAt: now.toISOString() };
      await this.io.updateCheck(this.checkId, liveTitle(this.state, now), liveSummary(this.state, now));
      this.lastPublish = now.getTime();
      this.dirty = false;
    }
    await this.comment(false);
  }

  private async comment(force: boolean): Promise<void> {
    if (this.io.upsertComment === undefined || this.state.workItem === null) return;
    if (this.state.plan === undefined || this.state.plan === null) {
      let plan: readonly string[] | null = null;
      try {
        plan = this.planOf();
      } catch {
        plan = null;
      }
      this.state = { ...this.state, plan };
    }
    const now = this.io.now();
    if (!force && this.lastComment !== null && now.getTime() - this.lastComment < limit("progress_comment_seconds") * 1000) return;
    this.commentId = await this.io.upsertComment(this.commentId, statusComment(this.state, this.links, now));
    this.lastComment = now.getTime();
  }

  /** The last read, the final line and the conclusion. */
  async finish(outcome?: "success" | "neutral"): Promise<LiveState> {
    this.read();
    const finished = outcome ?? this.state.finished ?? (this.state.agentDone === true ? "success" : "neutral");
    const now = this.io.now();
    this.state = { ...this.state, finished, heartbeatAt: now.toISOString() };
    if (this.checkId === null) this.checkId = await this.io.createCheck(liveTitle(this.state, now), liveSummary(this.state, now));
    await this.io.updateCheck(this.checkId, liveTitle(this.state, now), liveSummary(this.state, now), finished);
    await this.comment(true).catch(() => undefined);
    return this.state;
  }
}

/** The step summary: the step's timeline, spend and result. */
export function stepSummary(s: LiveState, now: Date): string {
  const rows = s.lines.filter((l) => l.kind !== "say").slice(-40).map((l) => `| ${l.at.slice(11, 19)} | ${l.text.replace(/\|/g, "\\|")} |`);
  return [
    `### ${roleName(s.role)}: ${s.finished === "success" ? "finished" : "stopped"} after ${elapsed(s.startedAt, now)}`,
    "",
    s.spentUsd === null ? "No model spend was recorded." : `Spent ${usd(s.spentUsd)}${s.capUsd === null ? "" : ` of its ${usd(s.capUsd)} cap`}.`,
    "",
    ...(rows.length === 0 ? ["Nothing was recorded."] : ["| Time (UTC) | What it did |", "|---|---|", ...rows]),
    "",
  ].join("\n");
}

/**
 * The commit a step's live check goes on. In a workflow a pull request started,
 * `GITHUB_SHA` is the test merge commit, so the verifier's feed was on a commit
 * no one looks at: it belongs on the pull request's head.
 */
export function liveCommit(env: Readonly<Record<string, string | undefined>>, readFile: (path: string) => string): string {
  const path = env["GITHUB_EVENT_PATH"];
  if (path !== undefined) {
    try {
      const head = (JSON.parse(readFile(path)) as { pull_request?: { head?: { sha?: string } } }).pull_request?.head?.sha;
      if (typeof head === "string" && head !== "") return head;
    } catch {
      /* no event to read */
    }
  }
  return env["GITHUB_SHA"] ?? "";
}

/** What `bsf watch` needs to read. */
export interface WatchIO {
  /** The live record of the item's running run, or null when nothing runs. */
  readonly liveRecord: () => Promise<{ readonly step: string; readonly detail?: string | null; readonly progress?: { readonly check_id: number } } | null>;
  readonly check: (id: number) => Promise<{ readonly status: string; readonly conclusion: string | null; readonly output?: { readonly title?: string | null; readonly summary?: string | null } } | null>;
  /** The conversation on the issue so far, line by line. */
  readonly conversation?: () => Promise<readonly { readonly key: string; readonly text: string }[]>;
  /** Where the request stands while no step is running. */
  readonly standing: () => Promise<Standing>;
  /** The check runs on the open pull request's head, once it waits on them. */
  readonly pullChecks?: () => Promise<readonly PullCheck[]>;
  readonly print: (line: string) => void;
  readonly sleep: (ms: number) => Promise<void>;
}

export interface Standing {
  readonly line: string;
  /** Nothing more will happen without a new request: a PR is ready, or it is over. */
  readonly done: boolean;
}

/** A check run on a pull request's head, as `bsf watch` reads it. */
export interface PullCheck {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly output?: { readonly title?: string | null; readonly summary?: string | null } | null;
}

/** The newest run of each name: a check run again replaces what it said before. */
function newest(checks: readonly PullCheck[]): PullCheck[] {
  const by = new Map<string, PullCheck>();
  for (const c of [...checks].sort((a, b) => a.id - b.id)) by.set(c.name, c);
  return [...by.values()];
}

const FAILED = new Set(["failure", "timed_out", "action_required", "startup_failure"]);

/**
 * What a pull request's checks add up to. `passed` needs `factory/gates` to
 * have reported and nothing to be running; the live feeds are not verdicts.
 */
export function checksOutcome(checks: readonly PullCheck[]): { readonly state: "passed" | "pending" | "failed"; readonly failed: readonly string[]; readonly running: boolean } {
  const judged = newest(checks).filter((c) => !c.name.startsWith(LIVE_CHECK_PREFIX));
  const bad = judged.filter((c) => c.status === "completed" && (FAILED.has(c.conclusion ?? "") || (c.name.startsWith("factory/") && c.conclusion === "cancelled")));
  const ours = bad.filter((c) => c.name.startsWith("factory/"));
  // A workflow's own jobs fail along with the gate they ran: the gates name it.
  const named = (ours.length > 0 ? ours : bad).map((c) => {
    const gates = c.name === "factory/gates" ? [...(c.output?.summary ?? "").matchAll(/^(\w+): planned, .* FAILED$/gm)].map((m) => (m[1] === "agent" ? "agent verification" : m[1]!)) : [];
    return gates.length === 0 ? c.name : `${c.name} (${gates.join(", ")})`;
  });
  const running = judged.some((c) => c.status !== "completed");
  const reported = judged.some((c) => c.name === "factory/gates" && c.status === "completed");
  return { state: bad.length > 0 ? "failed" : running || !reported ? "pending" : "passed", failed: named.sort(), running };
}

/** What the pull request's checks have shown so far: the verifier's feed, and each factory verdict. */
function checkLines(checks: readonly PullCheck[]): { readonly lines: readonly { readonly key: string; readonly text: string }[]; readonly head: string | null } {
  const lines: { key: string; text: string }[] = [];
  let head: string | null = null;
  for (const c of newest(checks)) {
    if (c.name.startsWith(LIVE_CHECK_PREFIX)) {
      for (const l of parseLiveSummary(c.output?.summary)?.lines ?? []) lines.push({ key: `${l.at}|${l.text}`, text: `${l.at.slice(11, 19)}  ${l.text}` });
      if (c.status !== "completed") head = c.output?.title ?? c.name;
    } else if (c.name.startsWith("factory/") && c.status === "completed") {
      const result = c.conclusion === "success" ? "passed" : c.conclusion === "failure" ? "failed" : (c.conclusion ?? "done").replace(/_/g, " ");
      const title = c.output?.title ?? "";
      const detail = c.name === "factory/gates" ? (c.output?.summary ?? "").split("\n").filter((l) => l.trim() !== "").map((l) => `\n    ${l.trim()}`).join("") : "";
      lines.push({ key: `check:${c.id}:${c.conclusion}:${title}`, text: `  ${c.name}: ${result}${title === "" ? "" : `. ${title}`}${detail}` });
    }
  }
  return { lines, head };
}

/** Where a request stands, from its ledger entry, its pull request and its checks. */
export function standingOf(o: {
  readonly status: string;
  readonly pr: number | null;
  readonly pull: { readonly draft: boolean; readonly state: string; readonly merged: boolean } | null;
  /** The checks on the pull request's head. Without them nothing is called ready. */
  readonly checks?: readonly PullCheck[];
  /** A run still waits on the gates, and decides what happens after them. */
  readonly parked?: boolean;
}): Standing {
  const pr = o.pr === null ? "" : `PR #${o.pr}`;
  if (o.pull?.merged === true || o.status === "merged") return { line: pr === "" ? "Merged." : `${pr} merged.`, done: true };
  if (o.status === "rejected" || o.status === "duplicate") return { line: o.status === "duplicate" ? "Closed as a duplicate." : "Closed without a change.", done: true };
  if (o.pull !== null && o.pull.state !== "open") return { line: `${pr} was closed.`, done: true };
  if (o.pr !== null && (o.status === "in_review" || o.status === "escalated")) {
    const c = checksOutcome(o.checks ?? []);
    // Final only once nothing is running and no run is left to act on it.
    if (c.state === "failed") return { line: `${pr}: checks failed: ${c.failed.join(", ")}`, done: !c.running && o.parked !== true };
    if (o.status === "in_review") {
      if (c.state === "passed" && o.pull?.draft === false) return { line: `${pr} is ready for review.`, done: true };
      return { line: c.state === "passed" ? `${pr}: its checks passed; it is still a draft.` : `${pr}: waiting for its checks.`, done: false };
    }
  }
  if (o.status === "in_review") return { line: "Waiting for review.", done: false };
  if (o.status === "in_conversation") return { line: "Talking it through: reply on the issue or the dashboard.", done: false };
  if (o.status === "needs_info") return { line: "Waiting on you: answer on the issue or the dashboard.", done: false };
  if (o.status === "waiting_trust") return { line: "Waiting for a maintainer to let it start.", done: false };
  if (o.status === "escalated") return { line: "Stopped and waiting for a person. Fix what it asks for, then comment /retry.", done: false };
  if (o.status === "queued") return { line: "Queued: it starts when a run slot is free.", done: false };
  return { line: "Between steps.", done: false };
}

/**
 * Follow a request in the terminal, across its runs: the running step, its
 * phase, feed and spend, and where the request stands between runs. It ends
 * when a pull request is ready or the request is over.
 */
export async function watch(io: WatchIO, opts: { readonly once?: boolean; readonly everyMs?: number; readonly maxTicks?: number } = {}): Promise<number> {
  const seen = new Set<string>();
  let lastHead = "";
  let failures = 0;
  let lastError = "";
  let lastPrinted = "";
  const print = (line: string): void => {
    io.print(line);
    lastPrinted = line;
  };
  const fresh = (lines: readonly { readonly key: string; readonly text: string }[]): void => {
    for (const l of lines) {
      if (seen.has(l.key)) continue;
      seen.add(l.key);
      print(l.text);
    }
  };
  const say = (head: string): void => {
    if (head === lastHead) return;
    print(`== ${head}`);
    lastHead = head;
  };
  for (let tick = 0; tick < (opts.maxTicks ?? Number.POSITIVE_INFINITY); tick++) {
    try {
      const rec = await io.liveRecord();
      if (rec === null) {
        fresh((await io.conversation?.()) ?? []);
        // Read before the standing, so the last word is never older than the lines above it.
        const gates = checkLines((await io.pullChecks?.()) ?? []);
        fresh(gates.lines);
        const at = await io.standing();
        say(!at.done && gates.head !== null ? gates.head : at.line);
        if (at.done) {
          if (lastPrinted !== `== ${at.line}`) print(`== ${at.line}`);
          return 0;
        }
      } else {
        let head = `${roleName(rec.step)}${rec.detail === undefined || rec.detail === null ? "" : ` (${rec.detail})`}`;
        if (rec.progress !== undefined) {
          const c = await io.check(rec.progress.check_id).catch(ifBroken("the check that shows the run's progress", null, "The progress lines are left out."));
          const p = parseLiveSummary(c?.output?.summary);
          if (c?.output?.title !== undefined && c.output.title !== null) head = c.output.title;
          for (const l of p?.lines ?? []) {
            const key = `${l.at}|${l.text}`;
            if (seen.has(key)) continue;
            seen.add(key);
            io.print(`${l.at.slice(11, 19)}  ${l.text}`);
          }
        }
        say(head);
      }
      failures = 0;
      lastError = "";
    } catch (e) {
      // A failed read is a blink, not the end of the request. One that keeps
      // failing is said once and asked less often: retrying every five seconds
      // against a spent request limit kept it spent.
      failures++;
      const said = e instanceof Error ? e.message : String(e);
      const spent = rateLimited(said) !== null;
      const line = spent
        ? "(your GitHub request limit is spent; checking again every few minutes until it resets)"
        : `(could not read GitHub, trying again: ${said})`;
      const key = spent ? line : said.replace(/request ID \S+|timestamp [^.]+/g, "");
      if (key !== lastError) io.print(line);
      lastError = key;
      if (spent) failures = Math.max(failures, 7);
    }
    if (opts.once === true) return 0;
    const every = opts.everyMs ?? (lastHead.startsWith("== Talking") || lastHead.startsWith("Talking") ? 2_000 : 5_000);
    await io.sleep(failures === 0 ? every : Math.min(every * 2 ** Math.min(failures - 1, 10), 5 * 60_000));
  }
  return 0;
}
