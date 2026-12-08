import type { GitHub } from "../lib/github.js";
import type { Who } from "./explain-failure.js";
import { FactoryStore, LEDGER, json, workItemPath } from "../lib/store.js";

/**
 * The blocked state (FEEDBACK_V3 cause 3): a request held for a reason, with
 * the one action that clears it. A held run used to end green and the item
 * stayed `queued`, so rollups started it again about once a minute.
 */
export interface Blocked {
  readonly kind: "settings" | "person" | "base_red" | "budget" | "other";
  /** Who can clear it: kind keeps its frozen set, so this says more. */
  readonly who?: Who;
  readonly reason: string;
  readonly action: string;
  readonly since: string;
  readonly ref?: string | null;
}

/** Set (or with null clear) the block on an item. Returns true when the item changed. */
export async function setBlocked(gh: GitHub, workItem: string, blocked: Omit<Blocked, "since"> | null, now: string): Promise<boolean> {
  const store = new FactoryStore(gh);
  const item = await store.get<Record<string, unknown> & { blocked?: Blocked }>(workItemPath(workItem), "work-item");
  if (item === null) return false;
  if (blocked === null) {
    if (item.blocked === undefined) return false;
    const { blocked: _b, ...rest } = item;
    await store.put([{ path: workItemPath(workItem), content: json(rest) }], `${workItem}: no longer blocked`);
    return true;
  }
  // Unchanged: the same reason keeps its original start, and nothing is written.
  if (item.blocked !== undefined && item.blocked.kind === blocked.kind && item.blocked.reason === blocked.reason) return false;
  await store.put([{ path: workItemPath(workItem), content: json({ ...item, blocked: { ...blocked, since: now } }) }], `${workItem}: blocked (${blocked.kind})`);
  return true;
}

export const blockedWords = (b: Blocked): string => `Blocked: ${b.reason}. To continue: ${b.action}`;
export { LEDGER };
