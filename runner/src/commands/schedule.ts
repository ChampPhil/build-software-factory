import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { minimatch } from "minimatch";
import type { WorkItemDoc } from "@bsf/shared";
import { isBootError } from "../sandbox/boot.js";
import { startSandboxRepair } from "../sandbox/repair-run.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "../sandbox/supervisor.js";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, loadFactoryConfig } from "../state/store.js";
import { dispatchOrQueue, startQueuedRuns } from "../work/dispatch.js";
import { resumePausedItems } from "../work/resume.js";
import { resolveHarness } from "../harness/index.js";
import { reapStaleLiveRefs } from "../live/live-publisher.js";
import { ulid } from "../lib/ids.js";
import { cronsOf } from "@bsf/shared";
import { refreshPrices } from "../lib/price-refresh.js";
import { runUpgrade } from "./upgrade.js";

export { readTrustedFactoryRepo } from "./official-files.js";

export type ScheduleJob = "garden" | "harden" | "upgrade" | "sandbox" | "resume";

/** What each time in factory-schedule.yml does, by its position: cleanup, hardening, upgrade check, sandbox check, carry on after a usage limit. */
const JOB_BY_POSITION: readonly ScheduleJob[] = ["garden", "harden", "upgrade", "sandbox", "resume"];

/**
 * The job a scheduled time stands for, found by where that time sits in the workflow file and not by
 * its value, so an owner moving the cleanup to another hour never changes what runs. Null when the
 * time is not one of the file's.
 */
export function jobForCron(repoDir: string, cron: string): ScheduleJob | null {
  const wf = join(repoDir, ".github", "workflows", "factory-schedule.yml");
  if (!existsSync(wf)) return null;
  const at = cronsOf(readFileSync(wf, "utf8")).indexOf(cron.trim());
  return at < 0 ? null : (JOB_BY_POSITION[at] ?? null);
}

/**
 * Whether a push changed the sandbox's recipe, or a file its caches are built from. Answers
 * "true" when it cannot tell, so a missing history never hides a break.
 */
export function sandboxFilesTouched(repoDir: string, before: string | undefined): "true" | "false" {
  if (!before || /^0+$/.test(before)) return "true";
  let changed: string[];
  try {
    changed = execFileSync("git", ["diff", "--name-only", before, "HEAD"], { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split(/\r?\n/).filter(Boolean).map((f) => f.replace(/\\/g, "/"));
  } catch {
    return "true";
  }
  let watched: string[] = [];
  try { watched = [...loadSandboxRecipe(repoDir).cache_inputs]; } catch { /* a missing or broken recipe is itself a change worth checking */ return "true"; }
  const patterns = [".factory/sandbox/**", ...watched];
  return changed.some((f) => patterns.some((p) => minimatch(f, p, { dot: true }) || f === p)) ? "true" : "false";
}

/** A machine the daily check can start. The real one is the sandbox supervisor; tests pass a fake. */
export interface SandboxBooter {
  boot(): Promise<void>;
  stop(): Promise<void>;
}

function supervisorBooter(repoDir: string): SandboxBooter {
  const sup = new SandboxSupervisor(repoDir, loadSandboxRecipe(repoDir), parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]));
  return {
    boot: async () => { await sup.runSetup(); await sup.startServices(); await sup.startDaemons(repoDir); },
    stop: async () => { await sup.stopAll(); },
  };
}

/** Starts the sandbox as written. When it will not start, the same repair run that work uses fixes it, with no person waiting. */
async function runSandboxCheck(opts: { readonly gh: GitHub; readonly repoDir: string; readonly defaultBranch: string; readonly sandbox?: SandboxBooter }): Promise<{ readonly status: string; readonly workItemId?: string }> {
  const store = new FactoryStore(opts.gh);
  if (!existsSync(join(opts.repoDir, ".factory", "sandbox", "sandbox.json"))) return { status: "skipped: no sandbox recipe" };
  const machine = opts.sandbox ?? supervisorBooter(opts.repoDir);
  try {
    await machine.boot();
    return { status: "the sandbox starts" };
  } catch (err) {
    if (!isBootError(err)) throw err;
    const r = await startSandboxRepair({
      gh: opts.gh, store, defaultBranch: opts.defaultBranch,
      failure: { stage: err.stage, subject: err.subject, detail: err.detail }, original: null,
    });
    return r.started ? { status: `the sandbox does not start; started a fix (${r.repairItemId})`, workItemId: r.repairItemId! } : { status: "skipped: a fix for the sandbox is already running" };
  } finally {
    await machine.stop().catch(() => undefined);
  }
}

export async function runScheduleJob(opts: { readonly gh: GitHub; readonly repoDir: string; readonly job: ScheduleJob; readonly defaultBranch: string; readonly sandbox?: SandboxBooter }): Promise<{ readonly status: string; readonly workItemId?: string }> {
  // Every scheduled tick starts held requests whose slot has freed. A run that crashed or never started
  // stops counting after a while, so nothing waits forever for a run that will never end.
  await startQueuedRuns({ gh: opts.gh, store: new FactoryStore(opts.gh), config: loadFactoryConfig(opts.repoDir), defaultBranch: opts.defaultBranch }).catch(() => undefined);
  if (opts.job === "sandbox") return await runSandboxCheck(opts);
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  if (opts.job === "resume") {
    // Hourly. One read of the factory's state; when nothing waits for a usage limit, that is all it does.
    const r = await resumePausedItems({ gh: opts.gh, store, config, defaultBranch: opts.defaultBranch, driver: resolveHarness(config, process.env).driver });
    if (r.resumed.length === 0 && r.stopped.length === 0) return { status: r.waiting === 0 ? "skipped: nothing is waiting for a usage limit" : `${r.waiting} waiting for a usage limit to reset` };
    return { status: `carried on ${r.resumed.length}, stopped ${r.stopped.length}, still waiting ${r.waiting}`, ...(r.resumed[0] ? { workItemId: r.resumed[0] } : {}) };
  }
  const state = await store.readState();

  if (opts.job === "upgrade") {
    // The same daily tick keeps the price list current (it never fails the job), then looks for a newer factory.
    const prices = await refreshPrices({ store });
    const upgrade = await runUpgrade({ gh: opts.gh, repoDir: opts.repoDir, defaultBranch: opts.defaultBranch });
    return { ...upgrade, status: `${upgrade.status}; ${prices.status}` };
  }
  if (opts.job === "garden") {
    if (state.open_items.some((i) => i.pipeline === "gardening" && (i.status === "queued" || i.status === "running"))) {
      return { status: "skipped: gardening run already active" };
    }
    const now = new Date().toISOString();
    const id = `wi_${ulid()}`;
    const item: WorkItemDoc = {
      schema: "work-item/2", id, pipeline: "gardening", status: "queued", title: "Scheduled codebase tidy",
      issue: null, pr: null, branch: null,
      spec_markdown: `Inspect up to ${config.limits.files_per_tidy_pr} recently changed files for dead code or guardrail drift and clean them up safely.`,
      spec_version: 1, agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
    };
    await store.saveWorkAndRun(item);
    await dispatchOrQueue({ gh: opts.gh, store, config, item, ref: opts.defaultBranch, mode: "standard" });
    return { status: `dispatched gardening item ${id}`, workItemId: id };
  }

  await reapStaleLiveRefs(opts.gh).catch(() => 0);
  if (state.open_items.some((i) => i.pipeline === "hardening" && (i.status === "queued" || i.status === "running"))) {
    return { status: "skipped: hardening run already active" };
  }
  const now = new Date().toISOString();
  const said = await store.data.readJson<{ records?: Array<{ key?: string; text?: string; kind?: string; at?: string; received_at?: string; hardened_at?: string }>; last_hardened_at?: string }>("hooks/said.json");
  const watermark = said?.last_hardened_at ?? "";
  // Each correction is marked once a pass has used it, so nothing depends on comparing clock times.
  // Records written before `received_at` existed carry no mark, and fall back to the last pass's time.
  const signals = (said?.records ?? []).filter((s) => !s.hardened_at && (Boolean(s.received_at) || !watermark || !s.at || s.at > watermark));
  const failedRuns = state.recent_runs
    .filter((r) => (r.outcome === "failed" || r.outcome === "blocked") && (!watermark || r.started_at > watermark))
    .slice(0, 5);
  if (signals.length === 0 && failedRuns.length === 0) return { status: "skipped: no new hardening signals" };
  const id = `wi_${ulid()}`;
  const item: WorkItemDoc = {
    schema: "work-item/2", id, pipeline: "hardening", status: "queued", title: "Scheduled hardening guardrail pass",
    issue: null, pr: null, branch: null,
    spec_markdown: [
      "Review recurring feedback/failure signals below and turn generalizable lessons into path-glob guardrails in `.factory/guardrails/guardrails.yaml` (run `bsf guardrails sync`).",
      "", "## Signals",
      ...signals.slice(-15).map((s) => `- (${s.kind ?? "feedback"}) ${s.text ?? ""}`),
      ...failedRuns.map((r) => `- Recent ${r.outcome} run ${r.id}: ${r.title}`),
    ].join("\n"),
    spec_version: 1, agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
  };
  await store.saveWorkAndRun(item);
  await store.data.updateJson<{ records?: Array<Record<string, unknown>>; last_hardened_at?: string }, void>(
    "hooks/said.json",
    (cur) => ({
      next: {
        records: (cur?.records ?? []).map((r) => (signals.some((s) => s.key === r["key"]) ? { ...r, hardened_at: now } : r)),
        last_hardened_at: now,
      },
      result: undefined,
    }),
    `hardening: watermark ${now}`,
  ).catch(() => undefined);
  await dispatchOrQueue({ gh: opts.gh, store, config, item, ref: opts.defaultBranch, mode: "standard" });
  return { status: `dispatched hardening item ${id}`, workItemId: id };
}
