import type { FactoryConfig, WorkItemDoc } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import type { FactoryStore } from "../state/store.js";
import { plainReason } from "./reasons.js";

/** What a person sees on a request that is waiting for a free place to run. */
export const SLOT_WAIT_NOTE = "Waiting for a free slot. It starts by itself as soon as another run finishes.";

export type DispatchMode = "standard" | "tournament" | "pr-revision" | "resume";

/** A run that has not updated for this long has crashed; it must not hold a slot forever. */
const RUNNING_STALE_MS = 3 * 60 * 60_000;
/** A request that was sent to start but never began is not holding a slot after this long. */
const STARTING_STALE_MS = 15 * 60_000;

/** How many runs are going now, or were just sent to start. `exceptId` is the request asking. */
export function activeRunCount(items: readonly WorkItemDoc[], now: Date, exceptId?: string): number {
  return items.filter((i) => {
    if (i.id === exceptId) return false;
    const age = now.getTime() - Date.parse(i.updated_at);
    if (i.status === "running") return !(age > RUNNING_STALE_MS);
    if (i.status === "queued" && i.waiting === null) return !(age > STARTING_STALE_MS);
    return false;
  }).length;
}

async function send(gh: GitHub, ref: string, item: WorkItemDoc, mode: DispatchMode): Promise<void> {
  await gh.send("POST", `repos/${gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref, inputs: { work_item: item.id, pipeline: item.pipeline, mode },
  });
}

/**
 * Start a saved request now, or hold it when `limits.concurrency.max_runs` runs are already going.
 * A held request stays queued, says why, and is started by `startQueuedRuns` when a run ends.
 */
export async function dispatchOrQueue(opts: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly config: Pick<FactoryConfig, "limits">;
  readonly item: WorkItemDoc;
  readonly ref: string;
  readonly mode: DispatchMode;
}): Promise<"started" | "queued"> {
  const now = new Date();
  const state = await opts.store.readState();
  if (activeRunCount(state.open_items, now, opts.item.id) >= opts.config.limits.concurrency.max_runs) {
    await opts.store.saveWorkAndRun({
      ...opts.item, status: "queued", waiting: SLOT_WAIT_NOTE, dispatch_mode: opts.mode, updated_at: now.toISOString(),
    });
    return "queued";
  }
  await send(opts.gh, opts.ref, opts.item, opts.mode);
  return "started";
}

/** Start held requests, oldest first, while there are free slots. Returns the ids it started. */
export async function startQueuedRuns(opts: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly config: Pick<FactoryConfig, "limits">;
  readonly defaultBranch?: string;
}): Promise<readonly string[]> {
  const state = await opts.store.readState();
  const held = state.open_items
    .filter((i) => i.status === "queued" && i.waiting === SLOT_WAIT_NOTE)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  if (held.length === 0) return [];
  const ref = opts.defaultBranch ?? (await opts.gh.get<{ default_branch: string }>(`repos/${opts.gh.repo}`)).default_branch;
  let active = activeRunCount(state.open_items, new Date());
  const started: string[] = [];
  for (const item of held) {
    if (active >= opts.config.limits.concurrency.max_runs) break;
    const { dispatch_mode, ...rest } = item;
    const mode: DispatchMode = dispatch_mode ?? (item.candidates === 2 ? "tournament" : "standard");
    await opts.store.saveWorkAndRun({ ...rest, waiting: null, updated_at: new Date().toISOString() });
    try {
      await send(opts.gh, ref, item, mode);
    } catch (err) {
      const why = plainReason(err, [], { fallbackCause: "GitHub would not start the run" });
      await opts.store.saveWorkAndRun({ ...rest, status: "escalated", waiting: null, blocked_reason: `The run could not be started. ${why.reason}`, ...(why.detail ? { blocked_detail: why.detail } : {}), updated_at: new Date().toISOString() });
      continue;
    }
    active += 1;
    started.push(item.id);
  }
  return started;
}
