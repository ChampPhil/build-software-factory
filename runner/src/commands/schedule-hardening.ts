import { createHash } from "node:crypto";
import { workItemId } from "../lib/ids.js";
import { FactoryStore, LEDGER, json, workItemPath, readHookSaid, type Ledger, type HookSaidRecord } from "../lib/store.js";
import type { GitHub } from "../lib/github.js";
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
 * hardening item for everything new across both. It files nothing when
 * nothing is new, when hardening already has an open item, when the breaker
 * has tripped, or when a day has not passed.
 */
export const SCHEDULE_STATE = "schedule/hardening.json";
export const SCHEDULE_EVERY_MS = 24 * 3600_000;

interface State {
  readonly schema: "hardening-schedule/1";
  readonly last_filed_at: string;
  readonly through: string;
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
}): Promise<ScheduleResult> {
  const store = new FactoryStore(o.gh);
  if (o.openHardening) return { filed: null, why: "a hardening item is already open" };
  if (hardeningBreaker(o.runs).tripped && o.force !== true) return { filed: null, why: "hardening is paused: runs in a row produced no merged change" };
  // A schedule record that cannot be read stops the step: reading it as "never filed" would file hardening again.
  const state = await store.data.readJson<State>(SCHEDULE_STATE);
  if (o.force !== true && state !== null && Date.parse(o.now) - Date.parse(state.last_filed_at) < SCHEDULE_EVERY_MS) {
    return { filed: null, why: "hardening ran less than a day ago" };
  }
  const hookSaid = await readHookSaid(store);
  const fresh = capturedSince(o.runs, hookSaid, state?.through ?? null);
  if (fresh.length === 0) return { filed: null, why: "nothing new was captured" };

  const id = workItemId(Date.parse(o.now) || Date.now());
  const ledger = await store.ledger(o.now);
  const through = fresh[fresh.length - 1]!.at;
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
    { path: SCHEDULE_STATE, content: json({ schema: "hardening-schedule/1", last_filed_at: o.now, through } satisfies State) },
  ], `hardening: scheduled review of ${fresh.length} captured statement(s)`);
  return { filed: id, why: `${fresh.length} captured` };
}
