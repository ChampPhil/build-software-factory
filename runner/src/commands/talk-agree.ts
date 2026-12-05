import { RefMoved } from "../lib/dataref.js";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, LEDGER, json, workItemPath, type Ledger } from "../lib/store.js";
import { readBrainstorm, updateBrainstorm } from "./brainstorm.js";
import { setStatus } from "./live.js";
import { summaryText, type Summary } from "./talk-agreement.js";

/**
 * A person agreed to a summary. This is the only way a request that was talked
 * through starts to be built, and both who may hear the agreement (the
 * conversation job and intake) come here, so it is safe to call twice: one
 * caller moves the item and starts the run, the other finds it done.
 */

export interface AgreeOptions {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly version: number;
  readonly by: string;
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
  const convo = await readBrainstorm(gh, o.workItem);
  const latest: Summary | undefined = convo?.summaries?.at(-1);
  if (latest === undefined) return { kind: "stale", latest: null };
  if (convo!.agreed === undefined) {
    if (latest.version !== o.version) return { kind: "stale", latest: latest.version };
    await updateBrainstorm(
      gh,
      o.workItem,
      (c) => {
        if (c.agreed !== undefined) return null;
        const { holder: _h, heartbeat_at: _b, ...rest } = c;
        return {
          ...rest,
          agreed: { version: o.version, by: o.by, at: o.now },
          state: "agreed",
          understood: summaryText(latest),
          open: [],
          closed_at: o.now,
        };
      },
      `talk: ${o.workItem} agreed to v${o.version}`,
    );
  }

  const duplicateOf = latest.duplicate_of;
  const moved = await moveItem(gh, o.workItem, duplicateOf === undefined ? "queued" : "duplicate", duplicateOf, o.now);
  if (moved === null) return { kind: "already" };

  const issue = Number(/^#(\d+)$/.exec(moved.source?.ref ?? "")?.[1] ?? 0);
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
    dispatched = await gh.dispatchWorkflow(o.runWorkflow ?? "factory-run.yml", o.ref, { work_item: o.workItem }).then(
      () => true,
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

/**
 * Take an item out of its conversation, on the commit it was read from. Null
 * when it is not in one any more, so only one caller goes on.
 */
async function moveItem(gh: GitHub, workItem: string, status: "queued" | "duplicate", of: string | undefined, now: string): Promise<Item | null> {
  const store = new FactoryStore(gh);
  for (let attempt = 0; ; attempt++) {
    const head = await store.data.pin();
    try {
      const item = await store.get<Item>(workItemPath(workItem), "work-item");
      if (item === null || !WAITING.has(item.status)) return null;
      const next: Item = {
        ...item,
        status,
        ...(of === undefined ? {} : { related: [...new Set([...(item.related ?? []), of])], closed_at: now }),
      };
      const ledger = await store.ledger(now);
      const open = ledger.open.map((x) => (x.work_item === workItem ? { ...x, status } : x));
      const nextLedger: Ledger =
        status === "queued"
          ? { ...ledger, updated_at: now, open }
          : {
              ...ledger,
              updated_at: now,
              open: open.filter((x) => x.work_item !== workItem),
              recent: [...ledger.recent.filter((r) => r.work_item !== workItem), { work_item: workItem, status }],
            };
      await store.data.commit(
        [
          { path: workItemPath(workItem), content: json(next) },
          { path: LEDGER, content: json(nextLedger) },
        ],
        `talk: ${workItem} ${status}`,
        head,
      );
      return next;
    } catch (e) {
      if (!(e instanceof RefMoved) || attempt >= 6) throw e;
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    } finally {
      store.data.unpin();
    }
  }
}
