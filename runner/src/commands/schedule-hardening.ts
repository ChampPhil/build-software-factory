import { createHash } from "node:crypto";
import { workItemId } from "../lib/ids.js";
import { FactoryStore, LEDGER, json, workItemPath, readHookSaid, type Ledger, type HookSaidRecord } from "../lib/store.js";
import { effectiveAssociation, type GitHub } from "../lib/github.js";
import type { Association, Policy } from "../lib/types.js";
import { isTrustedActor } from "./policy.js";
import { hardeningBreaker, type RunSummary } from "./rollup.js";
import { redact } from "./mine.js";

/**
 * Hardening runs on a schedule, reads everything captured since its last run,
 * and decides in batch what is a correction, a practice, a repeat or noise
 * (FEEDBACK_V3 cause 2). Nothing a person says starts a paid run by itself.
 *
 * What was captured comes from two places: `human_corrections` on the runs
 * themselves (written by intake, for a review comment, a change request or a
 * push on a factory PR) and `hooks/said.json` on the data ref (written by the
 * correction hook on someone's own machine, which only ever records — it never
 * opens a run or a PR itself). This reads both, and files at most ONE
 * hardening item for the corrections, PR feedback, pushes and explicit hardening requests. It files nothing when
 * nothing is new, when hardening already has an open item, when the breaker
 * has tripped, or when two days have not passed.
 */
export const SCHEDULE_STATE = "schedule/hardening.json";
export const SCHEDULE_EVERY_MS = 48 * 3600_000;

interface State {
  readonly schema: "hardening-schedule/1";
  readonly last_filed_at: string;
  readonly through: string;
  /** The latest text reviewed for each explicit issue that is still open. */
  readonly issues?: Readonly<Record<string, string>>;
}

export interface Captured {
  /** Absent for a captured statement that is not evidence for any run, such as something said to the hook. */
  readonly run?: string;
  readonly at: string;
  readonly by: string;
  readonly kind: string;
  readonly text: string;
  readonly url?: string;
}

/** Pure: the captured statements newer than `since`, oldest first. */
export function capturedSince(
  runs: readonly { readonly id: string; readonly human_corrections?: readonly { at: string; by: string; kind: string; text: string; url?: string }[] }[],
  hookSaid: readonly HookSaidRecord[],
  since: string | null,
): readonly Captured[] {
  const out: Captured[] = [];
  for (const r of runs) {
    for (const c of r.human_corrections ?? []) {
      if (since !== null && Date.parse(c.at) <= Date.parse(since)) continue;
      out.push({ run: r.id, at: c.at, by: c.by, kind: c.kind, text: c.text, ...(c.url === undefined ? {} : { url: c.url }) });
    }
  }
  for (const h of hookSaid) {
    if (since !== null && Date.parse(h.at) <= Date.parse(since)) continue;
    const text = h.priorTurn === undefined ? h.text : `${h.text}\n\n(said right after the agent's own last turn: ${h.priorTurn})`;
    out.push({ at: h.at, by: h.who, kind: `${h.agent} local session`, text });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

export function scheduledBody(c: readonly Captured[]): string {
  return [
    `${c.length} statement${c.length === 1 ? "" : "s"} from people since the last hardening review. Decide in batch what is a correction, a practice, a repeated complaint or noise; repetition across statements is the evidence. Say what each led to.`,
    "",
    ...c.map(
      (x) =>
        `- ${x.at.slice(0, 10)} ${x.kind.replace(/_/g, " ")}${x.run === undefined ? "" : ` (run ${x.run})`}${x.url === undefined ? "" : ` ${x.url}`}: ${redact(x.text).replace(/\s+/g, " ")}`,
    ),
  ].join("\n");
}

interface PrComment {
  readonly body?: string | null;
  readonly html_url?: string;
  readonly updated_at?: string;
  readonly user?: { readonly login: string; readonly type?: string } | null;
}

export async function recentPrComments(gh: GitHub, since: string): Promise<readonly Captured[]> {
  const query = `since=${encodeURIComponent(since)}&per_page=100`;
  const [conversation, inline] = await Promise.all([
    gh.get<PrComment[]>(`repos/${gh.repo}/issues/comments?${query}`, { paginate: true }),
    gh.get<PrComment[]>(`repos/${gh.repo}/pulls/comments?${query}`, { paginate: true }),
  ]);
  return [...conversation, ...inline].flatMap((comment) => {
    const { body, html_url: url, updated_at: at, user } = comment;
    if (!body?.trim() || !url || !at || !user || !/\/pull\/\d+[#/]/.test(url) || user.type === "Bot" || user.login.endsWith("[bot]")) return [];
    return [{ at, by: user.login, kind: "pull request comment", text: redact(body), url }];
  });
}

interface RepositoryEvent {
  readonly type: string;
  readonly created_at: string;
  readonly actor: { readonly login: string };
  readonly payload: { readonly ref?: string; readonly before?: string; readonly head?: string };
}

interface ComparedPush {
  readonly commits?: readonly { readonly commit: { readonly message: string } }[];
  readonly files?: readonly { readonly filename: string }[];
}

/** Read pushes on factory branches, including branches that have no open pull request. */
export async function recentFactoryPushes(gh: GitHub, since: string): Promise<readonly Captured[]> {
  const events = await gh.get<RepositoryEvent[]>(`repos/${gh.repo}/events?per_page=100`, { paginate: true });
  const pushes = events.filter(({ type, created_at, actor, payload }) =>
    type === "PushEvent" && Date.parse(created_at) > Date.parse(since) &&
    !actor.login.endsWith("[bot]") && /^refs\/heads\/factory[/-]/.test(payload.ref ?? "") &&
    /^[0-9a-f]{40}$/.test(payload.head ?? "") && !/^0+$/.test(payload.head ?? ""),
  );
  const captures: Captured[] = [];
  for (const { created_at: at, actor, payload } of pushes) {
    const head = payload.head!;
    const before = payload.before ?? "";
    const compare = /^[0-9a-f]{40}$/.test(before) && !/^0+$/.test(before);
    const branch = payload.ref!.slice("refs/heads/".length);
    const base = `repos/${gh.repo}`;
    const push = await (compare
      ? gh.get<ComparedPush>(`${base}/compare/${before}...${head}`)
      : gh.get<{ commit: { message: string }; files?: ComparedPush["files"] }>(`${base}/commits/${head}`)
          .then((commit) => ({ commits: [commit], files: commit.files })))
      .catch(() => null);
    const messages = push?.commits?.map(({ commit }) => commit.message.split("\n", 1)[0] ?? "").filter(Boolean) ?? [];
    const files = push?.files?.slice(0, 12).map(({ filename }) => filename) ?? [];
    const text = redact([`Pushed to ${branch}.`, ...messages, ...(files.length === 0 ? [] : [`Files changed: ${files.join(", ")}`])].join(" ")).slice(0, 1_000);
    const url = `https://github.com/${gh.repo}/${compare ? `compare/${before}...${head}` : `commit/${head}`}`;
    captures.push({ at, by: actor.login, kind: "human push", text, url });
  }
  return captures;
}

interface HardeningIssue {
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly html_url: string;
  readonly updated_at: string;
  readonly author_association: string;
  readonly user?: { readonly login: string; readonly type?: string } | null;
  readonly pull_request?: unknown;
}

/** Include trusted open requests even if they predate the review cursor. */
export async function scheduledIssues(
  gh: GitHub, policy: Policy, previous: Readonly<Record<string, string>>,
): Promise<{ readonly captured: Captured[]; readonly fingerprints: Record<string, string> }> {
  const label = encodeURIComponent(policy.trust.harden_label ?? "factory:harden");
  const issues = await gh.get<HardeningIssue[]>(`repos/${gh.repo}/issues?state=open&labels=${label}&per_page=100`, { paginate: true });
  const captured: Captured[] = [];
  const fingerprints: Record<string, string> = {};
  for (const issue of issues) {
    const author = issue.user;
    if (issue.pull_request !== undefined || author == null || author.type === "Bot") continue;
    const association = await effectiveAssociation(gh, author.login, issue.author_association, policy.trust.associations);
    if (!isTrustedActor(policy, author.login, association as Association)) continue;
    const text = redact([issue.title, issue.body ?? ""].join("\n\n").trim());
    const fingerprint = createHash("sha256").update(text).digest("hex");
    fingerprints[issue.number] = fingerprint;
    if (previous[issue.number] === fingerprint) continue;
    captured.push({ at: issue.updated_at, by: author.login, kind: "hardening request", text, url: issue.html_url });
  }
  return { captured, fingerprints };
}

export interface ScheduleResult {
  readonly filed: string | null;
  readonly why: string;
}

export async function scheduleHardening(o: {
  readonly gh: GitHub;
  readonly now: string;
  readonly runs: readonly (RunSummary & { readonly human_corrections?: readonly { at: string; by: string; kind: string; text: string; url?: string }[] })[];
  readonly openHardening: boolean;
  /** "Run now" on the dashboard skips the wait. */
  readonly force?: boolean;
  readonly includeRepositoryComments?: boolean;
  readonly policy?: Policy;
}): Promise<ScheduleResult> {
  const store = new FactoryStore(o.gh);
  if (o.openHardening) return { filed: null, why: "a hardening item is already open" };
  if (hardeningBreaker(o.runs).tripped && o.force !== true) return { filed: null, why: "hardening is paused: runs in a row produced no merged change" };
  // A schedule record that cannot be read stops the step: reading it as "never filed" would file hardening again.
  const state = await store.data.readJson<State>(SCHEDULE_STATE);
  if (o.force !== true && state !== null && Date.parse(o.now) - Date.parse(state.last_filed_at) < SCHEDULE_EVERY_MS) {
    return { filed: null, why: "hardening ran less than two days ago" };
  }
  const hookSaid = await readHookSaid(store);
  const captured = capturedSince(o.runs, hookSaid, state?.through ?? null);
  const since = state?.through ?? new Date(Date.parse(o.now) - SCHEDULE_EVERY_MS).toISOString();
  const [comments, pushes, issues] = await Promise.all([
    o.includeRepositoryComments === true ? recentPrComments(o.gh, since) : [],
    o.includeRepositoryComments === true ? recentFactoryPushes(o.gh, since).catch(() => []) : [],
    o.policy === undefined ? { captured: [], fingerprints: state?.issues ?? {} } : scheduledIssues(o.gh, o.policy, state?.issues ?? {}),
  ]);
  const seen = new Set<string>();
  const chronological = [...captured, ...comments, ...pushes]
    .filter((entry) => state === null || Date.parse(entry.at) > Date.parse(state.through))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const fresh = [...issues.captured, ...chronological].filter((entry) => {
    const key = entry.url ?? `${entry.at}|${entry.by}|${entry.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (fresh.length === 0) return { filed: null, why: "nothing new was captured" };

  const id = workItemId(Date.parse(o.now) || Date.now());
  const ledger = await store.ledger(o.now);
  const through = chronological.at(-1)?.at ?? since;
  const fp = `sha256:${createHash("sha256").update(`scheduled-hardening\n${fresh.map((c) => `${c.at}|${c.by}|${c.text}`).join("\n")}`).digest("hex")}`;
  const item = {
    schema: "work-item/1" as const, id, created_at: o.now,
    source: { kind: "review", ref: null, actor: "factory", via: null },
    trigger_class: "self" as const, pipeline: "hardening" as const,
    title: `Review ${fresh.length} captured statement${fresh.length === 1 ? "" : "s"}`,
    body: scheduledBody(fresh), priority: "normal" as const, fingerprint: fp, status: "queued" as const,
    runs: [], found_in: [...new Set(fresh.flatMap((c) => (c.run === undefined ? [] : [c.run])))], pr: null, parent: null, related: [], spec: null,
  };
  const nextLedger: Ledger = {
    ...ledger, updated_at: o.now,
    open: [...ledger.open, { work_item: id, pipeline: "hardening", status: "queued", priority: "normal", created_at: o.now, fingerprint: fp } as never],
  };
  await store.put([
    { path: workItemPath(id), content: json(item) },
    { path: LEDGER, content: json(nextLedger) },
    { path: SCHEDULE_STATE, content: json({ schema: "hardening-schedule/1", last_filed_at: o.now, through, issues: issues.fingerprints } satisfies State) },
  ], `hardening: scheduled review of ${fresh.length} captured statement(s)`);
  return { filed: id, why: `${fresh.length} captured` };
}
