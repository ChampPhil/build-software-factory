import {
  describeOperation,
  operationMarker,
  operationNeedsClick,
  type ChatOperation,
  type RunDoc,
  type StateDoc,
} from "@bsf/shared";
import { GitHubHttpError, type GitHubClient } from "./github";
import type { LiveFile } from "./types";

/**
 * Carrying out what the Chief of Staff proposed. This runs in the person's own browser with their own GitHub
 * sign-in, the same calls the Requests and Runs tabs make, so the chat can never do more than those tabs allow.
 */

export interface OperationWorld {
  readonly client: GitHubClient;
  readonly state: StateDoc | null;
  readonly live: readonly LiveFile[];
}

/** Something the person should hear in plain words, not a failure of the page. */
export class OperationRefused extends Error {}

/**
 * Why an action did not go through, as a sentence. GitHub's own sentence is used when it gives one for a request it
 * refused as invalid or not allowed ("Can not approve your own pull request" is clearer than any wording of ours).
 */
export function failureWords(err: unknown): string {
  if (err instanceof OperationRefused) return err.message;
  if (err instanceof GitHubHttpError) {
    if (err.status === 422 || err.status === 405 || err.status === 409) {
      try {
        const m = (JSON.parse(err.body) as { message?: unknown }).message;
        if (typeof m === "string" && m.trim() !== "" && m.length < 200) return `GitHub said no: ${m.trim().replace(/\.$/, "")}.`;
      } catch { /* not JSON: use the general words below */ }
    }
    return err.human;
  }
  return "That did not work. Try again in a moment.";
}

/** A turn's actions are named by the turn and their place in it, so the same one is never done twice. */
export const operationId = (turnId: string, index: number): string => `${turnId}:${index}`;

/** Which request an action is about, if it names one. */
export function operationRequestId(op: ChatOperation): string | null {
  return "work_item" in op ? op.work_item : null;
}

/** The sentence on the card. It names the request by its title when the state knows it. */
export function operationSentence(op: ChatOperation, state: StateDoc | null): string {
  const id = operationRequestId(op);
  const title = id === null ? undefined : state?.open_items.find((i) => i.id === id)?.title ?? state?.recent_runs.find((r) => r.work_item === id)?.title;
  return describeOperation(op, title);
}

/** The button's word for an action that waits for a tap. */
export function operationVerb(op: ChatOperation): string {
  switch (op.op) {
    case "approve_pr": return "Approve";
    case "merge_pr": return "Merge";
    case "stop_run": return "Stop it";
    case "drop_request": return "Drop it";
    case "retry_request": return "Start again";
    case "resume_request": return "Carry on now";
    case "rerun_checks": return "Run again";
    default: return "Do it";
  }
}

/** An action that cannot be taken back. The card says so before the tap. */
export function operationIsFinal(op: ChatOperation): boolean {
  return op.op === "merge_pr" || op.op === "drop_request" || op.op === "stop_run";
}

export function runsWithoutClick(op: ChatOperation): boolean {
  return !operationNeedsClick(op);
}

/** The Actions run behind a request's newest work (the one still going when `running`), or null when there is none. */
async function actionsRunOf(world: OperationWorld, workItem: string, running: boolean): Promise<number | null> {
  const live = world.live.find((l) => l.work_item === workItem && l.actions_run !== undefined);
  if (running && live?.actions_run !== undefined) return live.actions_run;
  const runs = (world.state?.recent_runs ?? []).filter((r) => r.work_item === workItem && (!running || r.outcome === "running"));
  const newest = runs[0];
  if (newest === undefined) return null;
  const doc = await world.client.fileFromRef<RunDoc>(`runs/${newest.id}.json`).catch(() => null);
  return doc?.actions_run_id ?? null;
}

/**
 * Do one action. Returns what happened in plain words. Throws OperationRefused when there is nothing to do, so the
 * card can say why, and any other error when GitHub refuses.
 */
export async function runOperation(id: string, op: ChatOperation, world: OperationWorld): Promise<string> {
  const { client } = world;
  const marker = operationMarker(id);
  switch (op.op) {
    case "comment": {
      const seen = await client.issueComments(op.number).catch(() => []);
      if (seen.some((c) => c.body.includes(marker))) return `Already posted on #${op.number}.`;
      await client.comment(op.number, `${op.body}\n\n${marker}`);
      return `Posted on #${op.number}.`;
    }
    case "request_changes": {
      const seen = await client.pullReviews(op.pr).catch(() => []);
      if (seen.some((r) => (r.body ?? "").includes(marker))) return `Already asked for changes on #${op.pr}.`;
      await client.requestChanges(op.pr, `${op.body}\n\n${marker}`);
      return `Asked for changes on #${op.pr}. The factory picks them up.`;
    }
    case "steer": {
      await client.writeInboxEnvelope({ id: `inb_${id.replace(/[^0-9A-Za-z]/g, "").slice(-24)}`, kind: "steer", run_id: op.run_id, actor: "owner", note: op.note, at: new Date().toISOString() });
      return "Sent. The running work reads it at its next step.";
    }
    case "approve_pr":
      await client.approvePull(op.pr, op.body);
      return `Approved #${op.pr}.`;
    case "merge_pr":
      await client.mergePull(op.pr, op.method ?? "squash");
      return `Merged #${op.pr}.`;
    case "stop_run": {
      const run = await actionsRunOf(world, op.work_item, true);
      if (run === null) throw new OperationRefused("Nothing is running for that request right now.");
      await client.cancelWorkflowRun(run);
      return "Stopping. What it used so far still counts.";
    }
    case "drop_request":
      await client.dropRequests([op.work_item], op.why);
      return "Dropping it. The work stops and its pull request closes.";
    case "retry_request":
      await client.retryRequest(op.work_item);
      return "Started again.";
    case "resume_request": {
      const item = world.state?.open_items.find((i) => i.id === op.work_item);
      if (item === undefined) throw new OperationRefused("That request is not waiting any more.");
      await client.resumeRequest(op.work_item, item.pipeline);
      return "Carrying on now.";
    }
    case "rerun_checks": {
      const run = await actionsRunOf(world, op.work_item, false);
      if (run === null) throw new OperationRefused("There is no finished run to check again.");
      await client.rerunFailedJobs(run);
      return "Running the failed checks again.";
    }
  }
}

/* ------------------------------------------------- what this browser has done */

const KEY = (repo: string): string => `bsf-chat-ops:${repo}`;

export function readDoneOperations(repo: string): Readonly<Record<string, string>> {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY(repo));
    const v: unknown = raw === null ? {} : JSON.parse(raw);
    return typeof v === "object" && v !== null ? (v as Record<string, string>) : {};
  } catch { return {}; }
}

export function rememberOperation(repo: string, id: string, result: string): void {
  try {
    const all = { ...readDoneOperations(repo), [id]: result };
    // Only the newest few hundred are kept.
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete all[k];
    localStorage.setItem(KEY(repo), JSON.stringify(all));
  } catch { /* A full or blocked store only means the card may offer the action again. */ }
}

/** A turn older than this is history, not a request: nothing in it runs by itself. */
export const FRESH_FOR_MS = 10 * 60_000;
