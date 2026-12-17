import type { FactoryConfig, HarnessDriverId, WorkItemDoc } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import type { FactoryStore } from "../state/store.js";
import { sayInChat } from "../sandbox/repair.js";
import { dispatchOrQueue, SLOT_WAIT_NOTE } from "./dispatch.js";
import { dueAt, stopReason } from "./pause.js";

/** A resume that was sent but never began is tried again after this long. */
const RESUME_STALE_MS = 30 * 60_000;

/** A paused item: waiting on a usage limit, with its session, branch and pull request kept. */
export function isPaused(item: WorkItemDoc): item is WorkItemDoc & { readonly paused: NonNullable<WorkItemDoc["paused"]> } {
  return item.status === "queued" && item.paused !== undefined;
}

export interface ResumeResult {
  readonly resumed: readonly string[];
  readonly stopped: readonly string[];
  readonly waiting: number;
}

/**
 * The hourly job. Does nothing (and says so in a moment) when nothing is paused. Otherwise it starts every paused item
 * whose time has come, in resume mode, which carries on the saved session. An item paused for more than a day, or one the
 * limit stopped too many times, stops here with one plain message.
 */
export async function resumePausedItems(opts: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly config: Pick<FactoryConfig, "limits">;
  readonly defaultBranch: string;
  readonly driver: HarnessDriverId;
  readonly now?: Date;
}): Promise<ResumeResult> {
  const now = opts.now ?? new Date();
  const state = await opts.store.readState();
  const paused = state.open_items.filter(isPaused);
  if (paused.length === 0) return { resumed: [], stopped: [], waiting: 0 };
  const resumed: string[] = [];
  const stopped: string[] = [];
  let waiting = 0;
  for (const item of paused) {
    // Held for a free slot: the queue starts it. Sent but not begun yet: give it time.
    if (item.waiting === SLOT_WAIT_NOTE) { waiting += 1; continue; }
    if (item.waiting === null && now.getTime() - Date.parse(item.updated_at) < RESUME_STALE_MS) { waiting += 1; continue; }
    const stop = stopReason(opts.driver, item.paused.hits, item.paused.first_hit_at, now);
    if (stop !== null) {
      const { paused: _gone, ...rest } = item;
      await opts.store.saveWorkAndRun({ ...rest, status: "blocked", waiting: null, blocked_reason: stop, updated_at: now.toISOString() });
      await sayInChat(opts.store, item.chat_id, `**${item.title}**: ${stop}`);
      stopped.push(item.id);
      continue;
    }
    if (dueAt(item) > now.getTime()) { waiting += 1; continue; }
    const started: WorkItemDoc = { ...item, waiting: null, dispatch_mode: "resume", updated_at: now.toISOString() };
    await opts.store.saveWorkAndRun(started);
    await dispatchOrQueue({ gh: opts.gh, store: opts.store, config: opts.config, item: started, ref: opts.defaultBranch, mode: "resume" });
    resumed.push(item.id);
  }
  return { resumed, stopped, waiting };
}
