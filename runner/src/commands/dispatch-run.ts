import { createHash } from "node:crypto";
import type { GitHub } from "../lib/github.js";
import { FactoryStore } from "../lib/store.js";
import { itemsWithLiveRuns } from "./run-lifecycle.js";
import { attemptPrNumber } from "../lib/attempt-branch.js";
import { stillBlocked } from "./rollup.js";
import { readRepoBlock } from "./explain-failure.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * The one way a factory run is started.
 *
 * Five things used to start runs, each deciding alone from what it had read
 * (rollup, intake, the settings resume, a retry, a revision), and none of them
 * claimed what it sent. One work item was dispatched five times in three
 * minutes, and the settings queue sent a run for an item rejected days
 * before. Now every caller comes here, and a run is sent only when:
 *
 * 1. the item is on the data ref (read again a few times: the record is
 *    written before the dispatch, but a read can lag it by a second),
 * 2. its status is one the caller says may start (queued by default),
 * 3. no live run holds it, and
 * 4. nobody has sent the same dispatch (same item, attempt, reason, PR) in the
 *    last CLAIM_MS. The claim is a compare-and-swap, so two callers racing
 *    cannot both be told yes.
 */

export const CLAIMS_PATH = "dispatch-claims.json";
/** How long an identical dispatch is held back. A run takes longer than this to start its own claim. */
export const CLAIM_MS = 120_000;
const KEEP_MS = 10 * 60_000;

interface Claims {
  readonly schema: "dispatch-claims/1";
  readonly claims: Readonly<Record<string, string>>;
}

export interface DispatchRunInput {
  readonly gh: GitHub;
  readonly workItem: string;
  /** Extra workflow inputs: attempt, reason, pr_number. */
  readonly inputs?: Readonly<Record<string, string>>;
  readonly workflow?: string;
  readonly ref?: string;
  /** Statuses the item may be in. A rebuild or a revision starts from an item that is in review. */
  readonly allow?: readonly string[];
  readonly now?: string;
  /** False for a caller that already dedupes by something the claim cannot see (the conflict scan: one rebuild per main). Status and live-run checks still apply. */
  readonly claim?: boolean;
  /** The settings resume clears a block first, then sends. */
  readonly ignoreBlocked?: boolean;
  /** The caller is itself the live run (a retry or a revision), so its own live record is not a reason to wait. */
  readonly liveOk?: boolean;
  /** Test seam: how many times to read an item that is not there yet. */
  readonly readAttempts?: number;
}

export type DispatchRunResult =
  | { readonly sent: true }
  | { readonly sent: false; readonly why: string };

export function claimKey(workItem: string, inputs: Readonly<Record<string, string>> | undefined): string {
  const i = inputs ?? {};
  const part = ["attempt", "reason", "pr_number"].map((k) => `${k}=${i[k] ?? ""}`).join("&");
  return createHash("sha256").update(`${workItem}\n${part}`).digest("hex").slice(0, 16);
}

export async function dispatchRun(o: DispatchRunInput): Promise<DispatchRunResult> {
  const store = new FactoryStore(o.gh);
  const now = o.now ?? new Date().toISOString();
  const allow = o.allow ?? ["queued"];

  let item: { status: string; blocked?: unknown; pr?: number | null } | null = null;
  const tries = o.readAttempts ?? 4;
  for (let i = 0; i < tries && item === null; i++) {
    item = await store.get<{ status: string; blocked?: unknown; pr?: number | null }>(`work-items/${o.workItem}.json`, "work-item");
    if (item === null && i < tries - 1) await new Promise((r) => setTimeout(r, 750));
  }
  if (item === null) return { sent: false, why: `${o.workItem} is not on the data ref` };
  if (item.blocked !== undefined && o.ignoreBlocked !== true && stillBlocked(item.blocked as { who?: string; since: string }, now)) return { sent: false, why: `${o.workItem} is blocked, so no run is sent until that is cleared` };
  // GitHub is refusing to start jobs for the whole repo: a new run would only fail the same way.
  if (o.liveOk !== true && o.ignoreBlocked !== true && (await readRepoBlock(o.gh)) !== null) return { sent: false, why: "GitHub is not starting jobs for this repo, so no run is sent until a job starts again" };
  if (!allow.includes(item.status)) return { sent: false, why: `${o.workItem} is ${item.status}, so no run is sent for it` };

  if (o.liveOk !== true && (await itemsWithLiveRuns(o.gh, now)).has(o.workItem)) return { sent: false, why: `${o.workItem} already has a run going` };

  // F5: an item that already has a PR (requeued after a run died, or sent back
  // to the queue) continues on it instead of opening another. A conflict
  // rebuild names its PR itself and opens a new one on purpose.
  let inputs = o.inputs;
  if (inputs?.pr_number === undefined && inputs?.reason !== "conflict" && typeof item.pr === "number" && item.pr > 0) {
    const { pr } = await attemptPrNumber(o.gh, { id: o.workItem, pr: item.pr }).catch(ifBroken("the pull request of this attempt", ({ pr: 0 }), "The run starts without naming one."));
    if (pr > 0) inputs = { ...(inputs ?? {}), pr_number: String(pr) };
  }

  const key = claimKey(o.workItem, inputs);
  if (o.claim === false) {
    await o.gh.dispatchWorkflow(o.workflow ?? "factory-run.yml", o.ref, { work_item: o.workItem, ...(inputs ?? {}) });
    return { sent: true };
  }
  const at = Date.parse(now);
  const claimed = await store.data.updateJson<Claims, boolean>(
    CLAIMS_PATH,
    (current) => {
      const kept: Record<string, string> = {};
      for (const [k, v] of Object.entries(current?.claims ?? {})) if (at - Date.parse(v) < KEEP_MS) kept[k] = v;
      const held = kept[key];
      if (held !== undefined && at - Date.parse(held) < CLAIM_MS) return { next: null, result: false };
      kept[key] = now;
      return { next: { schema: "dispatch-claims/1", claims: kept }, result: true };
    },
    `dispatch claim: ${o.workItem}`,
  );
  if (!claimed) return { sent: false, why: `a run for ${o.workItem} was just sent` };

  try {
    await o.gh.dispatchWorkflow(o.workflow ?? "factory-run.yml", o.ref, { work_item: o.workItem, ...(inputs ?? {}) });
  } catch (e) {
    // Nothing was sent, so nothing is claimed: the next caller may try.
    await store.data
      .updateJson<Claims, true>(CLAIMS_PATH, (c) => {
        const { [key]: _gone, ...rest } = c?.claims ?? {};
        return { next: { schema: "dispatch-claims/1", claims: rest }, result: true };
      }, `dispatch claim released: ${o.workItem}`)
      .catch(() => undefined);
    throw e;
  }
  return { sent: true };
}
