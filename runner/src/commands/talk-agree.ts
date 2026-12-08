import { dispatchRun } from "./dispatch-run.js";
import type { Change } from "../lib/dataref.js";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, LEDGER, json, workItemPath, type Ledger } from "../lib/store.js";
import { assertValid } from "../lib/schema.js";
import { brainstormPath, type Brainstorm } from "./brainstorm.js";
import { setStatus } from "./live.js";
import { summaryAgreed, summaryText, type Summary } from "./talk-agreement.js";

/**
 * A person agreed to a summary. This is the only way a request that was talked
 * through starts to be built, and both who may hear the agreement (the
 * conversation job, through its one recorder) comes here. It is safe to call
 * twice: one caller moves the item and starts the run, the other finds it done.
 */

export interface AgreeOptions {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly version: number;
  readonly by: string;
  /** When the agreeing reply was written: it must come after the version it agrees to was posted. */
  readonly saidAt?: string;
  readonly now: string;
  readonly runWorkflow?: string;
  readonly ref?: string;
  /** Run slots in all, and how many are taken; with no slot free the item waits in the queue. */
  readonly maxRuns?: number;
  /** May still be being counted: it is only needed once the agreement is written. */
  readonly running?: number | Promise<number>;
}

export type AgreeResult =
  | { readonly kind: "agreed"; readonly dispatched: boolean }
  | { readonly kind: "duplicate"; readonly of: string }
  /** Someone else got here first, or the item has moved on. */
  | { readonly kind: "already" }
  /** The version agreed to is not the newest one. */
  | { readonly kind: "stale"; readonly latest: number | null };

interface Item {
  readonly id: string;
  status: string;
  readonly source?: { readonly ref?: string | null };
  readonly related?: readonly string[];
  readonly [k: string]: unknown;
}

/** Statuses from which agreeing may still start the work. */
const WAITING = new Set(["in_conversation", "needs_info"]);

export async function agree(o: AgreeOptions): Promise<AgreeResult> {
  const { gh } = o;
  // The agreement and the item leaving its conversation are one commit: a
  // person is waiting on it, and neither means anything without the other.
  const taken = await take(o);
  if (taken.kind !== "taken") return taken;
  const { moved, latest } = taken;
  const issue = Number(/^#(\d+)$/.exec(moved.source?.ref ?? "")?.[1] ?? 0);

  const duplicateOf = latest.duplicate_of;
  if (duplicateOf !== undefined) {
    if (issue > 0) {
      await setStatus(gh, issue, o.workItem, `Done: closed as a duplicate of \`${duplicateOf}\`.`, new Date(o.now));
      await gh.send("PATCH", `repos/${gh.repo}/issues/${issue}`, { state: "closed", state_reason: "not_planned" }).catch(() => undefined);
    }
    return { kind: "duplicate", of: duplicateOf };
  }

  const free = o.maxRuns === undefined || ((await o.running) ?? 0) < o.maxRuns;
  let dispatched = false;
  if (free) {
    // A dispatch that fails leaves the item queued, where the rollup finds it.
    dispatched = await dispatchRun({ gh, workItem: o.workItem, ...(o.runWorkflow === undefined ? {} : { workflow: o.runWorkflow }), ...(o.ref === undefined ? {} : { ref: o.ref }), now: o.now }).then(
      (r) => r.sent,
      () => false,
    );
  }
  if (issue > 0) {
    await setStatus(
      gh,
      issue,
      o.workItem,
      dispatched ? `Agreed (v${o.version}, by ${o.by}). Starting the build.` : `Agreed (v${o.version}, by ${o.by}). Queued; the build starts when a run is free.`,
      new Date(o.now),
    );
    await gh.send("DELETE", `repos/${gh.repo}/issues/${issue}/labels/${encodeURIComponent("factory:needs-info")}`).catch(() => undefined);
  }
  return { kind: "agreed", dispatched };
}

type Taken = { readonly kind: "taken"; readonly moved: Item; readonly latest: Summary } | Extract<AgreeResult, { kind: "stale" | "already" }>;

/**
 * Record the agreement and take the item out of its conversation. `already`
 * when it is not in one any more, so only one caller goes on.
 */
async function take(o: AgreeOptions): Promise<Taken> {
  const store = new FactoryStore(o.gh);
  return store.data.updateAll<Taken>(async () => {
    const convo = await store.get<Brainstorm>(brainstormPath(o.workItem), "brainstorm");
    const latest: Summary | undefined = convo?.summaries?.at(-1);
    if (convo === null || latest === undefined) return { changes: null, result: { kind: "stale", latest: null } };
    const changes: Change[] = [];
    if (convo.agreed === undefined) {
      if (latest.version !== o.version) return { changes: null, result: { kind: "stale", latest: latest.version } };
      if (o.saidAt !== undefined && Date.parse(o.saidAt) <= Date.parse(latest.at)) return { changes: null, result: { kind: "stale", latest: latest.version } };
      const { holder: _h, heartbeat_at: _b, ...rest } = convo;
      const agreed: Brainstorm = {
        ...rest,
        agreed: { version: o.version, by: o.by, at: o.now },
        state: "agreed",
        understood: summaryText(latest),
        open: [],
        closed_at: o.now,
      };
      assertValid("brainstorm", agreed);
      changes.push({ path: brainstormPath(o.workItem), content: json(agreed) });
    }
    const item = await store.get<Item>(workItemPath(o.workItem), "work-item");
    if (item === null || !WAITING.has(item.status)) return { changes: changes.length === 0 ? null : changes, result: { kind: "already" } };
    const of = latest.duplicate_of;
    const status = of === undefined ? "queued" : "duplicate";
    // The agreed promises go on the work item: the one list every later step reads and the verifier answers.
    const promises = (latest.promises ?? []).filter((p) => p.trim() !== "");
    const moved: Item = {
      ...item,
      status,
      ...(promises.length === 0 ? {} : { promises }),
      ...(of === undefined ? { agreed: summaryAgreed(latest) } : {}),
      ...(of === undefined ? {} : { related: [...new Set([...(item.related ?? []), of])], closed_at: o.now }),
    };
    const ledger = await store.ledger(o.now);
    const open = ledger.open.map((x) => (x.work_item === o.workItem ? { ...x, status } : x));
    const next: Ledger =
      status === "queued"
        ? { ...ledger, updated_at: o.now, open }
        : {
            ...ledger,
            updated_at: o.now,
            open: open.filter((x) => x.work_item !== o.workItem),
            recent: [...ledger.recent.filter((r) => r.work_item !== o.workItem), { work_item: o.workItem, status }],
          };
    assertValid("work-item", moved);
    assertValid("ledger", next);
    changes.push({ path: workItemPath(o.workItem), content: json(moved) }, { path: LEDGER, content: json(next) });
    return { changes, result: { kind: "taken", moved, latest } };
  }, `talk: ${o.workItem} agreed to v${o.version}`);
}
