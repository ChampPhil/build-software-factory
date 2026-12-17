import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { budgetAllowance, type RunDoc, type WorkItemDoc } from "@bsf/shared";
import { hasHarnessAuth, resolveHarness, runHarnessSession } from "../harness/index.js";
import type { GitHub } from "../lib/github.js";
import { ulid } from "../lib/ids.js";
import { LivePublisher } from "../live/live-publisher.js";
import { FactoryStore, loadFactoryConfig, loadPolicyConfig } from "../state/store.js";
import type { WorkRunResult } from "../work/run-result.js";
import { redactValues } from "../lib/redact.js";
import { plainReason } from "../work/reasons.js";
import { BOOT_STAGES, describeStage, type BootStage } from "./boot.js";
import { CHAT_BUSY, repairingSentence, type FailureFacts } from "./repair-text.js";
import { MAX_REPAIR_ATTEMPTS, REPAIR_TITLE, runSandboxRepair, sayInChat, stopOriginal, updateItem, type RepairOutcome } from "./repair.js";
import { parseSandboxSecretsEnv } from "./supervisor.js";

const MARKER = "bsf:sandbox-failure";

export interface RepairMarker extends FailureFacts {
  /** The piece of work waiting for this fix, and the mode to start it in again. */
  readonly original: { readonly itemId: string; readonly mode: string } | null;
}

/** Writes a failure into the text of a work item, so the fixing run can read exactly what broke. */
export function encodeFailureMarker(m: RepairMarker): string {
  const payload = Buffer.from(JSON.stringify({ stage: m.stage, subject: m.subject ?? null, detail: m.detail, original: m.original }), "utf8").toString("base64");
  return `<!-- ${MARKER} ${payload} -->`;
}

export function decodeFailureMarker(text: string): RepairMarker | null {
  const m = new RegExp(`<!-- ${MARKER} ([A-Za-z0-9+/=]+) -->`).exec(text);
  if (!m?.[1]) return null;
  try {
    const raw = JSON.parse(Buffer.from(m[1], "base64").toString("utf8")) as { stage?: unknown; subject?: unknown; detail?: unknown; original?: { itemId?: unknown; mode?: unknown } | null };
    if (typeof raw.stage !== "string" || !BOOT_STAGES.includes(raw.stage as BootStage) || typeof raw.detail !== "string") return null;
    const o = raw.original;
    return {
      stage: raw.stage as BootStage,
      detail: raw.detail,
      ...(typeof raw.subject === "string" ? { subject: raw.subject } : {}),
      original: o && typeof o.itemId === "string" && typeof o.mode === "string" ? { itemId: o.itemId, mode: o.mode } : null,
    };
  } catch {
    return null;
  }
}

/**
 * Starts the run that fixes the sandbox, as a work item of its own, unless one is already
 * going (the same "already active" check hardening uses). Returns false when one was already going.
 * The work that hit the failure is parked and carries on after the fix.
 */
export async function startSandboxRepair(opts: {
  readonly gh: Pick<GitHub, "repo" | "send">;
  readonly store: Pick<FactoryStore, "readState" | "readWorkItem" | "saveWorkAndRun" | "readChat" | "saveChat">;
  readonly defaultBranch: string;
  readonly failure: FailureFacts;
  readonly original: { readonly itemId: string; readonly mode: string } | null;
  /** How many tries the repair gets, for what the person is told. */
  readonly tries?: number;
}): Promise<{ readonly started: boolean; readonly repairItemId?: string }> {
  const state = await opts.store.readState();
  const active = state.open_items.some((i) => i.title === REPAIR_TITLE && (i.status === "queued" || i.status === "running"));
  if (active) {
    if (opts.original) {
      const item = await updateItem(opts.store, opts.original.itemId, () => ({ status: "blocked", waiting: null, blocked_reason: CHAT_BUSY }));
      if (item) await sayInChat(opts.store, item.chat_id, CHAT_BUSY);
    }
    return { started: false };
  }
  const now = new Date().toISOString();
  const id = `wi_${ulid()}`;
  const item: WorkItemDoc = {
    schema: "work-item/2", id, pipeline: "gardening", status: "queued", title: REPAIR_TITLE,
    issue: null, pr: null, branch: null,
    spec_markdown: [
      `The sandbox does not start. It stopped ${describeStage(opts.failure.stage)}.`,
      "Fix the recipe in `.factory/sandbox/` so it starts again.",
      "",
      encodeFailureMarker({ ...opts.failure, original: opts.original }),
    ].join("\n"),
    spec_version: 1, agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
  };
  await opts.store.saveWorkAndRun(item);
  if (opts.original) {
    const of = Math.max(1, Math.min(MAX_REPAIR_ATTEMPTS, opts.tries ?? MAX_REPAIR_ATTEMPTS));
    const sentence = repairingSentence(opts.failure, 1, of);
    const orig = await updateItem(opts.store, opts.original.itemId, () => ({
      status: "queued", waiting: sentence, blocked_reason: null, repair: { state: "fixing", attempt: 1, of },
    }));
    if (orig) await sayInChat(opts.store, orig.chat_id, sentence);
  }
  await opts.gh.send("POST", `repos/${opts.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
    ref: opts.defaultBranch, inputs: { work_item: id, pipeline: "gardening", mode: "sandbox-repair" },
  });
  return { started: true, repairItemId: id };
}

function gitOut(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface RepairItemOptions {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly workItemId: string;
  readonly anthropicApiKey?: string | undefined;
  readonly sandboxEnvRaw?: string | undefined;
  readonly actionsRunId?: number | null | undefined;
}

function itemPatch(outcome: RepairOutcome): Partial<WorkItemDoc> {
  switch (outcome.kind) {
    case "fixed": return { status: "merged", pr: outcome.pr, blocked_reason: null, waiting: null };
    case "gave_up": return { status: "escalated", blocked_reason: outcome.message, waiting: null };
  }
}

/**
 * The run of a work item whose whole job is to fix the sandbox. The daily check makes these
 * when the machine will not start, so no person has to be waiting for the fix.
 */
export async function runSandboxRepairItem(opts: RepairItemOptions): Promise<WorkRunResult> {
  const startedAt = new Date();
  const runId = `run_${ulid()}`;
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const item = await store.readWorkItem(opts.workItemId);
  if (!item) throw new Error(`Work item ${opts.workItemId} not found on refs/factory/data.`);
  const marker = decodeFailureMarker(item.spec_markdown);
  const failure = marker;
  if (!marker || !failure) throw new Error("This fix has no record of what broke, so it cannot start.");

  const harness = resolveHarness(config, process.env, opts.anthropicApiKey);
  const metered = harness.billingMode === "api";
  const budget = await store.readBudget(startedAt);
  const allowanceUsd = metered
    ? budgetAllowance({ monthlyCapUsd: config.budget.monthly_usd, monthlySpentUsd: budget.spent_usd, perItemCapUsd: config.budget.per_item_usd, itemSpentUsd: item.spent_usd, hardStopPct: config.budget.product_work_hard_stop_pct, pipeline: item.pipeline })
    : config.budget.per_item_usd;

  const finish = async (patch: Partial<WorkItemDoc>, outcome: RunDoc["outcome"], spent: number): Promise<WorkRunResult> => {
    const endedAt = new Date();
    const run: RunDoc = {
      schema: "run/2", id: runId, work_item: item.id, pipeline: item.pipeline, mode: "sandbox-repair",
      pr: (patch.pr ?? item.pr) ?? null, issue: item.issue, head_sha: null, actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
      cost_usd: Math.round(spent * 100) / 100, outcome,
      gates: { static: "skip", formal: "skip", prose: "skip", verifier: "skip" },
      attempts: [], sandbox_edits: [], harness_driver: harness.driver, billing_mode: harness.billingMode,
    };
    await store.recordSpend(spent, endedAt).catch(() => undefined);
    await store.saveWorkAndRun({ ...item, ...patch, spent_usd: Math.round((item.spent_usd + spent) * 100) / 100, attempts: item.attempts + 1, updated_at: endedAt.toISOString() }, run);
    return run;
  };

  // However this run ends, the request waiting on it must not be left saying "fixing".
  const waitingOn = { store, original: marker.original };
  if (!hasHarnessAuth(harness)) {
    const reason = `The factory has no login for the coding tool it is set to use, so it cannot fix the sandbox. One thing to do: connect the tool again, then reply here to try again.`;
    await stopOriginal(waitingOn, "blocked", reason);
    return await finish({ status: "blocked", blocked_reason: reason }, "blocked", 0);
  }
  await store.saveWorkAndRun({ ...item, status: "running", updated_at: startedAt.toISOString() });

  // The live steps belong to the request that is waiting, so they show where the person is looking.
  const live = new LivePublisher({ gh: opts.gh, id: runId, kind: "work", pipeline: item.pipeline, workItem: marker.original?.itemId ?? item.id, budgetUsd: allowanceUsd, checkRunId: null, actionsRunId: opts.actionsRunId ?? null, billingMode: harness.billingMode });
  live.setStage("Reading why the sandbox failed", undefined, undefined, "sandbox");
  await live.flush();
  const scratchRoot = join(tmpdir(), `bsf-repair-${runId}`);
  mkdirSync(scratchRoot, { recursive: true });
  const sandboxSecrets = parseSandboxSecretsEnv(opts.sandboxEnvRaw ?? process.env["FACTORY_SANDBOX_ENV"]);
  const secrets = [harness.authSecret, ...Object.values(sandboxSecrets)].filter(Boolean);
  try {
    const outcome = await runSandboxRepair({
      gh: opts.gh,
      store,
      repoDir: opts.repoDir,
      baseBranch: gitOut(opts.repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]),
      baseSha: gitOut(opts.repoDir, ["rev-parse", "HEAD"]),
      failure: { stage: failure.stage, subject: failure.subject, detail: failure.detail },
      original: marker.original,
      config,
      policy,
      sandboxSecrets,
      forbiddenSecrets: secrets,
      allowanceUsd,
      metered,
      scratchRoot,
      runAgent: (o) => runHarnessSession(harness, { ...o, onLiveEvent: (ev, s) => live.pushLine(ev, s) }),
      onStage: (sentence) => { live.setStage(redactValues(sentence, secrets)); void live.flush(); },
    });
    return await finish(itemPatch(outcome), outcome.kind === "gave_up" ? "failed" : "passed", outcome.spentUsd);
  } catch (err) {
    const why = plainReason(err, secrets, { fallbackCause: "The fix for the sandbox stopped on an error" });
    const reason = `The fix for the sandbox stopped on an error. ${why.reason}`;
    await stopOriginal(waitingOn, "escalated", reason).catch(() => undefined);
    await finish({ status: "escalated", blocked_reason: reason, ...(why.detail ? { blocked_detail: why.detail } : {}) }, "failed", 0).catch(() => undefined);
    throw err;
  } finally {
    await live.close();
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}
