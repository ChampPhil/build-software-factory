import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  budgetAllowance,
  type ChatTurn,
  type GateSummary,
  type PausedInfo,
  type Pipeline,
  type PolicyConfig,
  type PipelineResultCard,
  type ProofMedia,
  type ProofMediaKind,
  type RunAttempt,
  type RunDoc,
  type RunMode,
  type UsageLimit,
  type WorkItemDoc,
} from "@bsf/shared";
import { ulid } from "../lib/ids.js";
import type { GitHub } from "../lib/github.js";
import { classifyHarnessError, hasHarnessAuth, resolveHarness, runHarnessSession } from "../harness/index.js";
import {
  ensureCanonicalWorkspaceLink,
  readBuilderResult,
  readVerifierResult,
  sealSessionBlob,
  unsealSessionBlob,
} from "../isolate/agent-runner.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "../sandbox/supervisor.js";
import { isBootError } from "../sandbox/boot.js";
import { REPAIR_STAGE_LABEL } from "../sandbox/repair.js";
import { runSandboxRepairItem, startSandboxRepair } from "../sandbox/repair-run.js";
import { pushToOrigin } from "../lib/git-push.js";
import { failureExcerpt } from "../lib/failure-excerpt.js";
import type { WorkRunResult } from "./run-result.js";
import {
  checkDiffPolicy,
  loadGuardrails,
  ratchetBaselines,
  matchingRuntimeGuardrails,
  runFormalGuardrails,
  runProseGuardrails,
  runStaticGuardrails,
  scanDiffForSecrets,
} from "../guardrails/engine.js";
import { baselineChanges } from "../guardrails/baseline.js";
import { deleteInboxRef, LivePublisher, pollInboxEnvelopes, reapStaleLiveRefs } from "../live/live-publisher.js";
import { FactoryStore, loadFactoryConfig, loadPolicyConfig } from "../state/store.js";
import { startQueuedRuns } from "./dispatch.js";
import { ranLine, renderPrBody, type DiffStatSummary } from "./pr-body.js";
import { decidePause } from "./pause.js";
import { plainReason } from "./reasons.js";
import { diffStatAgainst, findStackedOn, githubDiffStat, retargetChildren, sameStat } from "./stack.js";
import { sayInChat } from "../sandbox/repair.js";
import { runPrPresenter, type PresenterArtifactInput } from "./pr-presenter.js";
import { buildTournamentVerifierSection, selectTournamentOutcome, type TournamentCandidateOutcome } from "./tournament.js";

export interface WorkRunOptions {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly workItemId: string;
  readonly mode?: RunMode;
  readonly reviewFeedback?: string;
  readonly anthropicApiKey?: string;
  readonly appPrivateKey?: string;
  readonly githubToken?: string;
  readonly sandboxEnvRaw?: string;
  readonly actionsRunId?: number | null;
  readonly repoIsPublic?: boolean;
}

function gitOut(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}

function gitShowOrNull(cwd: string, rev: string, file: string): string | null {
  try { return execFileSync("git", ["show", `${rev}:${file}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; }
}

/** The policy check, told how any change to the old-violations file moved what is allowed. */
async function checkWorkPolicy(dir: string, changed: readonly string[], pipeline: Pipeline, policy: PolicyConfig, baseSha: string, headSha: string): Promise<ReturnType<typeof checkDiffPolicy>> {
  const moves = await baselineChanges(changed, (f) => gitShowOrNull(dir, baseSha, f), (f) => gitShowOrNull(dir, headSha, f));
  return checkDiffPolicy(changed, pipeline, policy, moves);
}

function classifyMediaKind(filename: string): ProofMediaKind {
  const ext = extname(filename).toLowerCase();
  if (ext === ".mp4" || ext === ".webm" || ext === ".mov") return "video";
  if (ext === ".svg") return "svg";
  if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp" || ext === ".gif") return "image";
  if (ext === ".json") return "json";
  if (ext === ".cast") return "cast";
  if (ext === ".jsx" || ext === ".tsx") return "jsx";
  return "text";
}

function isTextMediaKind(kind: ProofMediaKind): boolean {
  return kind === "text" || kind === "json" || kind === "svg" || kind === "cast" || kind === "jsx";
}

function collectMediaFiles(
  outDir: string,
  role: "builder" | "verifier",
  runId: string,
  attempt: number,
  sandboxSecrets?: Readonly<Record<string, string>>,
): {
  readonly records: ProofMedia[];
  readonly uploads: { path: string; bytes: Buffer }[];
} {
  const mediaDir = join(outDir, "media");
  if (!existsSync(mediaDir)) return { records: [], uploads: [] };
  const records: ProofMedia[] = [];
  const uploads: { path: string; bytes: Buffer }[] = [];
  for (const name of readdirSync(mediaDir).sort()) {
    const full = join(mediaDir, name);
    if (!statSync(full).isFile()) continue;
    const kind = classifyMediaKind(name);
    const bytes = readFileSync(full);
    if (isTextMediaKind(kind)) {
      const hits = scanDiffForSecrets(bytes.toString("utf8"), Object.values(sandboxSecrets ?? {}));
      if (hits.length > 0) continue;
    }
    const path = `runs/${runId}/media/attempt-${attempt}-${role}-${name}`;
    records.push({ name, kind, path, role, size: bytes.length });
    uploads.push({ path, bytes });
  }
  return { records, uploads };
}

/** The saved copy of a work branch on the remote, or null when it was never pushed. */
function remoteBranchTip(repoDir: string, branch: string): string | null {
  try { return gitOut(repoDir, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${branch}^{commit}`]) || null; } catch { return null; }
}

function loadPromptTemplate(repoDir: string, name: "builder.md" | "verifier.md"): string {
  for (const p of [join(repoDir, ".factory", "prompts", name), join(repoDir, "templates", "prompts", name)]) {
    if (existsSync(p)) return readFileSync(p, "utf8").trim();
  }
  return name === "builder.md"
    ? "Complete the task cleanly, verify it yourself, and write $BSF_OUT_DIR/result.json as {\"complete\":true|false,\"report\":\"...\"}."
    : "Independently verify the built artifact from the spec and write $BSF_OUT_DIR/result.json as {\"verdict\":\"pass\"|\"fail\"|\"blocked\",\"breakdown\":\"...\"}.";
}

function findClaudeSessionFile(homeDir: string, sessionId: string): string | null {
  const projectsDir = join(homeDir, ".claude", "projects");
  if (!existsSync(projectsDir)) return null;
  for (const sub of readdirSync(projectsDir)) {
    const candidate = join(projectsDir, sub, `${sessionId}.jsonl`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * Why a Builder session produced nothing worth checking, or null when its work should go to the gates.
 * A timeout never counts as finished; a non-zero exit only counts as a crash when nothing changed.
 */
function builderFailure(
  out: { readonly timedOut: boolean; readonly exitCode: number; readonly stderr: string; readonly finalText: string },
  changed: boolean,
  timeBudgetSec: number,
): string | null {
  if (out.timedOut) return `Builder timed out after ${timeBudgetSec}s without finishing.`;
  if (out.exitCode !== 0 && !changed) return `Builder exited with code ${out.exitCode}: ${(out.stderr || out.finalText || "no error output").slice(0, 600)}`;
  return null;
}

export async function runWorkSupervisor(opts: WorkRunOptions): Promise<WorkRunResult> {
  try {
    return await runOneWorkItem(opts);
  } finally {
    // This run has ended, so its slot is free: start a request that was held back for one.
    await startQueuedRuns({ gh: opts.gh, store: new FactoryStore(opts.gh), config: loadFactoryConfig(opts.repoDir) }).catch(() => undefined);
  }
}

async function runOneWorkItem(opts: WorkRunOptions): Promise<WorkRunResult> {
  try {
    if (opts.mode === "sandbox-repair") {
      return await runSandboxRepairItem({
        gh: opts.gh, repoDir: opts.repoDir, workItemId: opts.workItemId,
        anthropicApiKey: opts.anthropicApiKey, sandboxEnvRaw: opts.sandboxEnvRaw, actionsRunId: opts.actionsRunId,
      });
    }
    return await superviseWorkItem(opts);
  } catch (err) {
    // Whatever stopped the run, including a check made before it started, the item must not stay "queued".
    const why = plainReason(err);
    await markWorkItemAborted({ gh: opts.gh, workItemId: opts.workItemId, reason: why.reason, ...(why.detail ? { detail: why.detail } : {}) }).catch(() => false);
    throw err;
  }
}

async function superviseWorkItem(opts: WorkRunOptions): Promise<WorkRunResult> {
  const startedAt = new Date();
  const runId = `run_${ulid()}`;
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const recipe = loadSandboxRecipe(opts.repoDir);
  const guardrails = loadGuardrails(opts.repoDir);
  const sandboxSecrets = parseSandboxSecretsEnv(opts.sandboxEnvRaw ?? process.env["FACTORY_SANDBOX_ENV"]);

  const stored = await store.readWorkItem(opts.workItemId);
  // A new run starts clean: what the last sandbox repair said no longer applies.
  const cleaned = stored?.repair ? (({ repair: _done, ...rest }) => ({ ...rest, waiting: null }))(stored) : stored;
  if (!cleaned) throw new Error(`Work item ${opts.workItemId} not found on refs/factory/data.`);
  // A run that carries on after a usage limit starts with the pause cleared (the item is running again), but remembers
  // it, so a limit that keeps stopping the same work is counted.
  const prevPaused: PausedInfo | undefined = cleaned.paused;
  const item: WorkItemDoc = prevPaused ? (({ paused: _p, ...rest }) => rest)(cleaned) : cleaned;
  // A person dropped it before it started (or while it waited in the queue): nothing to run.
  if (item.status === "dropped") throw new Error(`Work item ${opts.workItemId} was dropped, so it does not run.`);

  const mode: RunMode = opts.mode ?? (item.candidates === 2 ? "tournament" : "standard");
  // A resumed run carries on the saved session when there is one; a paused tournament starts its two builders again.
  const resuming = mode === "resume";
  const restoresSession = mode === "pr-revision" || resuming;
  const tournamentFlow = mode === "tournament" || (resuming && item.dispatch_mode === "tournament" && !item.builder_session_id);
  const harness = resolveHarness(config, process.env, opts.anthropicApiKey);
  // Dollar caps limit money actually billed. On a subscription or credits plan the recorded cost is
  // only an estimate of what it would have been, so it must never stop a run.
  const metered = harness.billingMode === "api";
  const budget = await store.readBudget(startedAt);
  const allowanceUsd = metered
    ? budgetAllowance({
        monthlyCapUsd: config.budget.monthly_usd,
        monthlySpentUsd: budget.spent_usd,
        perItemCapUsd: config.budget.per_item_usd,
        itemSpentUsd: item.spent_usd,
        hardStopPct: config.budget.product_work_hard_stop_pct,
        pipeline: item.pipeline,
      })
    : config.budget.per_item_usd;
  if (metered && allowanceUsd <= 0.05) {
    throw new Error(`Budget cap reached ($${budget.spent_usd.toFixed(2)} / $${config.budget.monthly_usd.toFixed(2)}).`);
  }

  const baseBranch = gitOut(opts.repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const baseSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
  const workBranch = item.branch ?? `factory/${item.pipeline}/${item.id.slice(3, 13).toLowerCase()}`;

  let checkRunId: number | null = null;
  try {
    const cr = await opts.gh.send<{ id: number }>("POST", `repos/${opts.gh.repo}/check-runs`, {
      name: "factory/live",
      head_sha: baseSha,
      status: "in_progress",
      started_at: startedAt.toISOString(),
      output: { title: "Booting sandbox…", summary: `Starting ${item.title} (${runId})` },
    });
    checkRunId = cr.id;
  } catch { /* non-fatal */ }

  const live = new LivePublisher({
    gh: opts.gh,
    id: runId,
    kind: "work",
    workItem: item.id,
    pipeline: item.pipeline,
    budgetUsd: allowanceUsd,
    checkRunId,
    actionsRunId: opts.actionsRunId ?? null,
    billingMode: harness.billingMode,
  });

  const scratchRoot = join(tmpdir(), `bsf-run-${runId}`);
  const builderHome = join(scratchRoot, "builder-home");
  const verifierHome = join(scratchRoot, "verifier-home");
  const canonicalWorkspace = process.platform === "linux" ? opts.repoDir : ensureCanonicalWorkspaceLink(opts.repoDir, join(scratchRoot, "bsf-workspace"));
  mkdirSync(builderHome, { recursive: true });
  mkdirSync(verifierHome, { recursive: true });

  const supervisor = new SandboxSupervisor(opts.repoDir, recipe, sandboxSecrets);
  // One live line for each item of the sandbox's recipe while it starts, so a long step never looks frozen.
  supervisor.setStepSink((key, text) => live.pushStep(key, text));
  const forbiddenSecrets = [harness.authSecret, ...supervisor.secrets].filter(Boolean);
  const omitThinking = Boolean(opts.repoIsPublic && config.data.sessions !== "always");
  const mediaUploads: { path: string; bytes: Buffer }[] = [];
  const attempts: RunAttempt[] = [];
  let totalSpent = 0;
  let builderSessionId: string | null = restoresSession ? (item.builder_session_id ?? null) : null;
  let finalOutcome = "failed" as RunDoc["outcome"];
  let lastGates: GateSummary = { static: "skip", formal: "skip", prose: "skip", verifier: "skip" };
  /** How many checks and rules each kind really ran in the last round, so the pull request never claims one that did nothing. */
  let lastRan: { static: number; formal: number; prose: number } | undefined;
  let blockedReason: string | null = null;
  /** What the machine really said behind `blockedReason`, redacted; shown only on demand. */
  let blockedDetail: string | null = null;
  const setBlocked = (raw: unknown): void => {
    const r = plainReason(raw, forbiddenSecrets);
    blockedReason = r.reason;
    blockedDetail = r.detail;
  };
  /** Set when a usage limit stopped the work and it waits to carry on by itself. */
  let pausedInfo = null as PausedInfo | null;
  /**
   * A usage limit stopped the work. Pause it to carry on by itself when the limit resets, or, when the limit has stopped it
   * too many times or for too long, end it as blocked with one plain message.
   */
  const handleLimit = (limit: UsageLimit, progressed: boolean): void => {
    const decision = decidePause({ prev: prevPaused, limit, driver: harness.driver, progressed, now: new Date() });
    if (decision.kind === "stop") {
      blockedReason = decision.reason;
      blockedDetail = null;
      finalOutcome = "blocked";
    } else {
      pausedInfo = decision.paused;
      finalOutcome = "paused";
    }
  };
  let cancelled = false;
  const abortController = new AbortController();

  const onSignal = (): void => {
    if (cancelled) return;
    cancelled = true;
    abortController.abort();
    void supervisor.stopAll();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  const postChatSummary = async (
    endedAt: Date,
    runDoc: RunDoc,
    cardOutcome: PipelineResultCard["outcome"],
    prNumber: number | null,
    summaryText: string,
    replyText: string,
    proofMedia: readonly ProofMedia[],
  ): Promise<void> => {
    if (!item.chat_id) return;
    try {
      const chat = await store.readChat(item.chat_id);
      if (!chat) return;
      const resultTurn: ChatTurn = {
        id: `t_${ulid()}`,
        role: "assistant",
        actor: "factory-pipeline",
        at: endedAt.toISOString(),
        text: replyText,
        pipeline_result: {
          work_item_id: item.id,
          run_id: runId,
          pipeline: item.pipeline,
          title: item.title,
          outcome: cardOutcome,
          pr: prNumber,
          gates: lastGates,
          cost_usd: runDoc.cost_usd,
          duration_sec: runDoc.duration_sec,
          summary: summaryText.slice(0, 1200),
          ...(proofMedia.length > 0 ? { media: proofMedia } : {}),
        },
      };
      await store.saveChat({
        ...chat,
        updated_at: endedAt.toISOString(),
        turns: [...chat.turns, resultTurn],
      });
    } catch {
      /* non-fatal: work item and run are already persisted */
    }
  };

  try {
    // Transition status from "queued" -> "running" immediately so the dashboard never shows a running job as queued.
    await store.saveWorkAndRun({
      ...item,
      status: "running",
      branch: workBranch,
      updated_at: startedAt.toISOString(),
    });
    void reapStaleLiveRefs(opts.gh).catch(() => 0);

    if (!hasHarnessAuth(harness)) {
      blockedReason = `The factory has no login for the coding tool it is set to use (${harness.driver}). One thing to do: connect the tool again, then reply here to try again.`;
      blockedDetail = `No credentials were found for the ${harness.driver} harness. Run bsf connect, or set FACTORY_HARNESS_AUTH in the repository secrets.`;
      finalOutcome = "blocked";
    } else {
      live.setStage("Starting the sandbox", undefined, undefined, "sandbox");
      await live.flush();
      // Carrying on from earlier work starts from what is already on the branch, not from the default branch again.
      const savedBranch = restoresSession ? remoteBranchTip(opts.repoDir, workBranch) : null;
      try { gitOut(opts.repoDir, savedBranch ? ["checkout", "-B", workBranch, savedBranch] : ["checkout", "-B", workBranch]); } catch { /* ignore */ }

      // Always run setup on the host VM where checks and static/formal guardrails execute.
      try {
        await supervisor.runSetup();
        await supervisor.startServices();
        await supervisor.startDaemons(opts.repoDir);
      } catch (err) {
        if (!isBootError(err)) throw err;
        // The sandbox will not start. A repair run fixes the recipe, then this work starts again.
        live.setStage(REPAIR_STAGE_LABEL);
        await live.flush();
        await supervisor.stopAll();
        await startSandboxRepair({
          gh: opts.gh, store, defaultBranch: baseBranch,
          failure: { stage: err.stage, subject: err.subject, detail: err.detail },
          original: { itemId: item.id, mode },
          tries: config.limits.max_attempts,
        });
        const endedAt = new Date();
        if (checkRunId) {
          await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
            status: "completed", conclusion: "neutral", completed_at: endedAt.toISOString(),
            output: { title: "The sandbox is being fixed first", summary: "This work continues once the sandbox starts again." },
          }).catch(() => undefined);
        }
        // The item's state and chat were set by the repair hand-off. The run ends as a hand-off, not a failure.
        return {
          schema: "run/2", id: runId, work_item: item.id, pipeline: item.pipeline, mode,
          pr: item.pr, issue: item.issue, head_sha: baseSha, actions_run_id: opts.actionsRunId ?? null,
          started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
          duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
          cost_usd: 0, outcome: "blocked", gates: lastGates, attempts: [],
          sandbox_edits: [], harness_driver: harness.driver, billing_mode: harness.billingMode,
          handoff: "sandbox_repair",
        };
      }
    }

    // A session that was not saved (the owner keeps none) cannot be carried on: the builder starts again on the saved branch.
    if (restoresSession && builderSessionId && !item.latest_session_run_id) builderSessionId = null;
    if (restoresSession && builderSessionId && item.latest_session_run_id) {
      const rawB64 = await store.media.read(`runs/${item.latest_session_run_id}/sessions/builder-session.jsonl.gz`).catch(() => null);
      if (!rawB64) builderSessionId = null;
      if (rawB64) {
        try {
          const restored = unsealSessionBlob(Buffer.from(rawB64, "base64"), opts.appPrivateKey);
          const sessDir = join(builderHome, ".claude", "projects", canonicalWorkspace.replace(/[^a-zA-Z0-9-]/g, "-"));
          mkdirSync(sessDir, { recursive: true });
          writeFileSync(join(sessDir, `${builderSessionId}.jsonl`), restored);
        } catch {
          builderSessionId = null;
        }
      }
    }

    const maxAttempts = config.limits.max_attempts;
    let feedbackForNextAttempt = opts.reviewFeedback ?? "";
    if (mode === "pr-revision" && !feedbackForNextAttempt) {
      const storedFb = await store.data.readJson<{ feedback?: string }>(`feedback/${item.id}.json`).catch(() => null);
      if (storedFb?.feedback) feedbackForNextAttempt = storedFb.feedback;
    }
    // The branch as the builder finds it. Anything beyond this is progress, which starts the limit count again.
    const startHead = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
    let lastCleanSha = startHead;
    let winnerCandidate: "A" | "B" | null = null;
    let autoMerged = false;

    for (let attempt = 1; attempt <= maxAttempts && finalOutcome !== "blocked" && finalOutcome !== "paused" && !cancelled; attempt++) {
      const attemptStart = Date.now();

      // 2x Tournament on Attempt 1: two independent parallel worktrees compete, deterministic gates filter, Blind Verifier judges.
      if (tournamentFlow && attempt === 1) {
        live.setStage("Two builders are each building it", attempt, maxAttempts, "build");
        await live.flush();

        const createdWorktrees: string[] = [];
        let tournamentLimit: UsageLimit | null = null;
        const runOneCandidate = async (candidate: "A" | "B"): Promise<{ outcome: TournamentCandidateOutcome; trajGz: Buffer; media: ReturnType<typeof collectMediaFiles>; deliveredSteers: readonly string[] }> => {
          const wtDir = join(scratchRoot, `tournament-${candidate}`);
          const cHome = join(scratchRoot, `tournament-home-${candidate}`);
          const cOut = join(scratchRoot, `attempt-1-builder-${candidate}-out`);
          gitOut(opts.repoDir, ["worktree", "add", "--detach", wtDir, baseSha]);
          createdWorktrees.push(wtDir);
          const cEnvSheet = supervisor.renderEnvCheatSheet(wtDir, cOut);
          const cPrompt = `${item.spec_markdown}\n\n${cEnvSheet}`;

          const bOut = await runHarnessSession(harness, {
            role: "builder",
            model: config.models.builder,
            prompt: cPrompt,
            systemPrompt: loadPromptTemplate(opts.repoDir, "builder.md"),
            workspaceDir: wtDir,
            homeDir: cHome,
            outDir: cOut,
            budgetUsd: Math.max(0.05, (allowanceUsd - totalSpent) / 2),
            omitThinking,
            timeoutMs: config.limits.step_time_budget_sec * 1000,
            forbiddenSecrets,
            signal: abortController.signal,
            onLiveEvent: (ev, s) => live.pushLine({ ...ev, text: `[${candidate}] ${ev.text}` }, totalSpent + s),
          });

          const bRes = readBuilderResult(cOut, bOut.finalText);
          if (bOut.limit && !existsSync(join(cOut, "result.json"))) tournamentLimit = bOut.limit;
          const bMedia = collectMediaFiles(cOut, "builder", runId, 1, sandboxSecrets);
          const trajPath = `runs/${runId}/trajectories/builder-${candidate.toLowerCase()}-attempt-1.jsonl.gz`;

          const status = gitOut(wtDir, ["status", "--porcelain"]);
          const failure = builderFailure(bOut, Boolean(status), config.limits.step_time_budget_sec);
          if (failure) {
            return {
              outcome: {
                candidate, sha: baseSha, worktreeDir: wtDir, changedFiles: [], diffStat: "", diffExcerpt: "",
                deterministicPassed: false, gates: { static: "fail", formal: "skip", prose: "skip", verifier: "skip" },
                failureSummary: failure, builderReport: bRes.report, builderComplete: false,
                spentUsd: bOut.spentUsd, trajectoryPath: trajPath, sessionId: bOut.sessionId,
              },
              trajGz: bOut.trajectoryGz, media: bMedia, deliveredSteers: bOut.deliveredSteers,
            };
          }
          if (status) {
            // Old violations the work cleared are taken off the list, so they cannot come back.
            await ratchetBaselines(wtDir, guardrails, supervisor.sandboxEnv, supervisor.secrets);
            gitOut(wtDir, ["add", "-A"]);
            gitOut(wtDir, ["-c", "user.name=Software Factory", "-c", "user.email=factory@users.noreply.github.com", "commit", "-m", `factory(${item.pipeline}): ${item.title} [candidate ${candidate}]`]);
          }
          const cSha = gitOut(wtDir, ["rev-parse", "HEAD"]);
          const cChanged = gitOut(wtDir, ["diff", "--name-only", `${baseSha}..${cSha}`]).split(/\r?\n/).filter(Boolean);
          const cDiffStat = gitOut(wtDir, ["diff", "--stat", `${baseSha}..${cSha}`]);
          const cDiff = gitOut(wtDir, ["diff", `${baseSha}..${cSha}`]);

          const pol = await checkWorkPolicy(wtDir, cChanged, item.pipeline, policy, baseSha, cSha);
          const sec = scanDiffForSecrets(cDiff, forbiddenSecrets);
          if (!pol.ok || sec.length > 0) {
            return {
              outcome: {
                candidate, sha: cSha, worktreeDir: wtDir, changedFiles: cChanged, diffStat: cDiffStat, diffExcerpt: cDiff,
                deterministicPassed: false, gates: { static: "fail", formal: "skip", prose: "skip", verifier: "skip" },
                failureSummary: [...pol.violations, ...sec].join("\n"), builderReport: bRes.report, builderComplete: bRes.complete,
                spentUsd: bOut.spentUsd, trajectoryPath: trajPath, sessionId: bOut.sessionId,
              },
              trajGz: bOut.trajectoryGz, media: bMedia, deliveredSteers: bOut.deliveredSteers,
            };
          }

          const cChecks = await supervisor.runChecks(wtDir);
          const cStatic = await runStaticGuardrails(wtDir, cChanged, guardrails, supervisor.sandboxEnv, supervisor.secrets);
          const cStaticOk = cChecks.ok && cStatic.ok;
          const cFormal = cStaticOk ? await runFormalGuardrails(wtDir, cChanged, guardrails, supervisor.sandboxEnv, supervisor.secrets) : { ok: false, ran: 0, failures: [] };
          const cProse = cStaticOk && cFormal.ok
            ? await runProseGuardrails({ repoDir: wtDir, changedFiles: cChanged, list: guardrails, harness, model: config.models.prose })
            : { ok: false, ran: 0, failures: [] };

          const detOk = cStaticOk && cFormal.ok && cProse.ok;
          const fails: string[] = [];
          for (const r of cChecks.results.filter((x) => x.result.code !== 0)) fails.push(`Check \`${r.check.name}\` failed:\n${failureExcerpt(r.result, 1800)}`);
          for (const f of [...cStatic.failures, ...cFormal.failures, ...cProse.failures]) fails.push(`Guardrail \`${f.id}\`: ${f.detail}`);

          return {
            outcome: {
              candidate, sha: cSha, worktreeDir: wtDir, changedFiles: cChanged, diffStat: cDiffStat, diffExcerpt: cDiff,
              deterministicPassed: detOk,
              gates: { static: cStaticOk ? "pass" : "fail", formal: cFormal.ran === 0 ? "skip" : cFormal.ok ? "pass" : "fail", prose: cProse.ran === 0 ? "skip" : cProse.ok ? "pass" : "fail", verifier: "skip" },
              failureSummary: fails.join("\n\n"), builderReport: bRes.report, builderComplete: bRes.complete,
              spentUsd: bOut.spentUsd, trajectoryPath: trajPath, sessionId: bOut.sessionId,
            },
            trajGz: bOut.trajectoryGz, media: bMedia, deliveredSteers: bOut.deliveredSteers,
          };
        };

        try {
          const [settledA, settledB] = await Promise.allSettled([runOneCandidate("A"), runOneCandidate("B")]);
          if (settledA.status === "rejected") throw settledA.reason;
          if (settledB.status === "rejected") throw settledB.reason;
          const resA = settledA.value;
          const resB = settledB.value;
          totalSpent += resA.outcome.spentUsd + resB.outcome.spentUsd;
          mediaUploads.push({ path: resA.outcome.trajectoryPath, bytes: resA.trajGz });
          mediaUploads.push({ path: resB.outcome.trajectoryPath, bytes: resB.trajGz });
          mediaUploads.push(...resA.media.uploads, ...resB.media.uploads);

          // A limit stopped a builder: neither result can be trusted, so wait and start the two builders again.
          if (tournamentLimit) { handleLimit(tournamentLimit, false); break; }

          const sel = selectTournamentOutcome(resA.outcome, resB.outcome);
          if (sel.mode === "both_failed") {
            feedbackForNextAttempt = sel.selected.failureSummary;
            lastGates = sel.selected.gates;
            attempts.push({
              attempt: 1, candidate: sel.selected.candidate, builder_report: sel.selected.builderReport, builder_complete: sel.selected.builderComplete,
              gates: lastGates, verifier_verdict: "skip", verifier_breakdown: `${sel.reason}\n\n${sel.selected.failureSummary}`,
              media: [...resA.media.records, ...resB.media.records],
              trajectories: { builder: resA.outcome.trajectoryPath, builder_b: resB.outcome.trajectoryPath },
              cost_usd: Math.round((resA.outcome.spentUsd + resB.outcome.spentUsd) * 100) / 100,
              duration_sec: Math.round((Date.now() - attemptStart) / 1000),
            });
            continue;
          }

          live.setStage("Comparing the two results", attempt, maxAttempts, "check");
          await live.flush();
          const judgeOutDir = join(scratchRoot, "attempt-1-verifier-out");
          const judgeTarget = sel.selected;
          const judgeEnvSheet = supervisor.renderEnvCheatSheet(judgeTarget.worktreeDir, judgeOutDir);
          const runtimeRules = matchingRuntimeGuardrails(judgeTarget.changedFiles, guardrails);
          const judgePrompt = [
            "# Spec to Verify", "", item.spec_markdown, "",
            ...(sel.mode === "judge_both" ? [buildTournamentVerifierSection(resA.outcome, resB.outcome), ""] : []),
            "## Changed Files", judgeTarget.changedFiles.map((f) => `- ${f}`).join("\n") || "- (none)",
            ...(runtimeRules.length > 0 ? ["", "## Active Runtime Guardrails", ...runtimeRules.map((r) => `- **${r.title}** (\`${r.id}\`): ${r.check}`)] : []),
            "", judgeEnvSheet,
          ].join("\n");

          const vRun = await runHarnessSession(harness, {
            role: "verifier", model: config.models.verifier, prompt: judgePrompt,
            systemPrompt: loadPromptTemplate(opts.repoDir, "verifier.md"),
            workspaceDir: judgeTarget.worktreeDir, homeDir: verifierHome, outDir: judgeOutDir,
            budgetUsd: Math.max(0.05, allowanceUsd - totalSpent), omitThinking,
            timeoutMs: config.limits.step_time_budget_sec * 1000, forbiddenSecrets,
            signal: abortController.signal,
            onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s),
          });
          totalSpent += vRun.spentUsd;
          // The comparison stopped on a limit: keep the better result and compare again when it resets.
          if (vRun.limit && !existsSync(join(judgeOutDir, "result.json"))) {
            gitOut(opts.repoDir, ["reset", "--hard", sel.selected.sha]);
            lastCleanSha = sel.selected.sha;
            handleLimit(vRun.limit, true);
            break;
          }
          const vRes = readVerifierResult(judgeOutDir, vRun.finalText);
          const vMedia = collectMediaFiles(judgeOutDir, "verifier", runId, 1, sandboxSecrets);
          mediaUploads.push(...vMedia.uploads);
          const vTrajPath = `runs/${runId}/trajectories/verifier-attempt-1.jsonl.gz`;
          mediaUploads.push({ path: vTrajPath, bytes: vRun.trajectoryGz });

          const chosen = sel.mode === "judge_both" && vRes.winner === "B" ? resB.outcome : sel.selected;
          winnerCandidate = chosen.candidate;
          if (chosen.sessionId) builderSessionId = chosen.sessionId;
          gitOut(opts.repoDir, ["reset", "--hard", chosen.sha]);
          lastCleanSha = chosen.sha;

          lastGates = { ...chosen.gates, verifier: vRes.verdict };
          attempts.push({
            attempt: 1, candidate: chosen.candidate, builder_report: chosen.builderReport, builder_complete: chosen.builderComplete,
            gates: lastGates, verifier_verdict: vRes.verdict, verifier_breakdown: vRes.breakdown,
            media: [...(chosen.candidate === "A" ? resA.media.records : resB.media.records), ...vMedia.records],
            trajectories: { builder: resA.outcome.trajectoryPath, builder_b: resB.outcome.trajectoryPath, verifier: vTrajPath },
            cost_usd: Math.round((resA.outcome.spentUsd + resB.outcome.spentUsd + vRun.spentUsd) * 100) / 100,
            duration_sec: Math.round((Date.now() - attemptStart) / 1000),
          });

          if (vRes.verdict === "pass") { finalOutcome = "passed"; break; }
          if (vRes.verdict === "blocked") { setBlocked(vRes.owner_setup_needed ?? vRes.breakdown); finalOutcome = "blocked"; break; }
          feedbackForNextAttempt = vRes.breakdown;
          continue;
        } finally {
          for (const wt of createdWorktrees) {
            try { gitOut(opts.repoDir, ["worktree", "remove", "--force", wt]); } catch { /* ignore */ }
          }
        }
      }

      const attemptOut = join(scratchRoot, `attempt-${attempt}-builder-out`);
      const envSheet = supervisor.renderEnvCheatSheet(opts.repoDir, attemptOut);

      live.setStage(`Building, try ${attempt} of ${maxAttempts}`, attempt, maxAttempts, "build");
      await live.flush();

      // A resumed session already holds the spec; a fresh one needs it alongside any feedback.
      const carryOn = resuming && attempt === 1
        ? "Your earlier work stopped because a usage limit was reached. The work you did is saved on this branch. Carry on where you left off and finish the task."
        : "";
      const prompt = [
        builderSessionId ? "" : item.spec_markdown,
        carryOn,
        feedbackForNextAttempt ? `## Defects / Feedback to Fix (Attempt ${attempt})\n\n${feedbackForNextAttempt}` : "",
        envSheet,
      ].filter(Boolean).join("\n\n");

      const builderOut = await runHarnessSession(harness, {
        role: "builder",
        model: config.models.builder,
        prompt,
        systemPrompt: loadPromptTemplate(opts.repoDir, "builder.md"),
        workspaceDir: canonicalWorkspace,
        homeDir: builderHome,
        outDir: attemptOut,
        budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
        omitThinking,
        ...(metered ? { budgetFile: join(opts.repoDir, ".bsf-budget") } : {}),
        resumeSessionId: builderSessionId,
        timeoutMs: config.limits.step_time_budget_sec * 1000,
        forbiddenSecrets,
        signal: abortController.signal,
        pollSteer: async () => {
          const items = await pollInboxEnvelopes(opts.gh);
          return items
            .filter((x) => x.envelope.kind === "steer" && x.envelope.run_id === runId)
            .map((x) => ({ id: x.ref, note: x.envelope.kind === "steer" ? x.envelope.note : "" }));
        },
        onSteerDelivered: async (note) => { await deleteInboxRef(opts.gh, note.id); },
        onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s),
      });

      totalSpent += builderOut.spentUsd;
      if (builderOut.sessionId) builderSessionId = builderOut.sessionId;
      const builderResult = readBuilderResult(attemptOut, builderOut.finalText);
      const builderMedia = collectMediaFiles(attemptOut, "builder", runId, attempt, sandboxSecrets);
      mediaUploads.push(...builderMedia.uploads);
      const builderTrajPath = `runs/${runId}/trajectories/builder-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: builderTrajPath, bytes: builderOut.trajectoryGz });
      rmSync(join(opts.repoDir, ".bsf-budget"), { force: true });

      // A usage limit is not a failure: the work waits and carries on by itself. The driver says so from its own tool's
      // output, and only when the tool really stopped, so a report that merely mentions a status code is never taken for one.
      if (builderOut.limit && !existsSync(join(attemptOut, "result.json")) && !cancelled) {
        const dirty = gitOut(opts.repoDir, ["status", "--porcelain"]) !== "";
        const moved = dirty || gitOut(opts.repoDir, ["rev-parse", "HEAD"]) !== startHead;
        handleLimit(builderOut.limit, moved);
        if (dirty) {
          // Keep the work so far on the branch, as long as it passes the same policy and secret checks as any other change.
          gitOut(opts.repoDir, ["add", "-A"]);
          gitOut(opts.repoDir, ["-c", "user.name=Software Factory", "-c", "user.email=factory@users.noreply.github.com", "commit", "-m", `factory(${item.pipeline}): ${item.title} [work so far, waiting for a usage limit]`]);
          const sofar = gitOut(opts.repoDir, ["diff", "--name-only", `${baseSha}..HEAD`]).split(/\r?\n/).filter(Boolean);
          const unsafe = !(await checkWorkPolicy(opts.repoDir, sofar, item.pipeline, policy, baseSha, "HEAD")).ok || scanDiffForSecrets(gitOut(opts.repoDir, ["diff", `${baseSha}..HEAD`]), forbiddenSecrets).length > 0;
          if (unsafe) { try { gitOut(opts.repoDir, ["reset", "--hard", lastCleanSha]); } catch { /* ignore */ } }
        }
        const note = pausedInfo?.reason_plain ?? blockedReason ?? "A usage limit stopped the work.";
        attempts.push({
          // The builder's own words here are the tool's limit message, which is raw text. The page shows the plain sentence instead.
          attempt, builder_report: note, builder_complete: false,
          gates: { static: "skip", formal: "skip", prose: "skip", verifier: "skip" }, verifier_verdict: "skip",
          verifier_breakdown: "", steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records, trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        break;
      }

      const harnessErr = classifyHarnessError(harness.driver, `${builderOut.finalText}\n${builderOut.stderr}\n${builderResult.report}`, { includeLimit: false });
      if (builderResult.owner_setup_needed || harnessErr) {
        setBlocked(harnessErr ?? builderResult.owner_setup_needed ?? "The factory needs something from you before it can go on.");
        finalOutcome = "blocked";
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: false, owner_setup_needed: blockedReason,
          gates: { static: "skip", formal: "skip", prose: "skip", verifier: "blocked" }, verifier_verdict: "blocked",
          verifier_breakdown: blockedReason ?? "", steer_notes_delivered: [...builderOut.deliveredSteers],
          media: builderMedia.records, trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        break;
      }

      if (cancelled) {
        finalOutcome = "cancelled";
        blockedReason = "Run was cancelled before completion.";
        break;
      }

      const statusOut = gitOut(opts.repoDir, ["status", "--porcelain"]);
      const reason = builderFailure(builderOut, Boolean(statusOut), config.limits.step_time_budget_sec);
      if (reason) {
        feedbackForNextAttempt = reason;
        lastGates = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: false,
          gates: lastGates, verifier_verdict: "skip", verifier_breakdown: reason,
          steer_notes_delivered: [...builderOut.deliveredSteers], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        continue;
      }
      if (statusOut) {
        // Old violations the work cleared are taken off the list, so they cannot come back.
        await ratchetBaselines(opts.repoDir, guardrails, supervisor.sandboxEnv, supervisor.secrets);
        gitOut(opts.repoDir, ["add", "-A"]);
        gitOut(opts.repoDir, [
          "-c", "user.name=Software Factory",
          "-c", "user.email=factory@users.noreply.github.com",
          "commit", "-m", `factory(${item.pipeline}): ${item.title} [attempt ${attempt}]`,
        ]);
      }

      const candidateSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
      const changedFiles = gitOut(opts.repoDir, ["diff", "--name-only", `${baseSha}..${candidateSha}`]).split(/\r?\n/).filter(Boolean);
      const fullDiff = gitOut(opts.repoDir, ["diff", `${baseSha}..${candidateSha}`]);

      live.setStage("Running the checks", attempt, maxAttempts, "check");
      await live.flush();

      const policyCheck = await checkWorkPolicy(opts.repoDir, changedFiles, item.pipeline, policy, baseSha, candidateSha);
      const secretHits = scanDiffForSecrets(fullDiff, forbiddenSecrets);
      if (!policyCheck.ok || secretHits.length > 0) {
        try { gitOut(opts.repoDir, ["reset", "--hard", lastCleanSha]); } catch { /* ignore */ }
        feedbackForNextAttempt = [...policyCheck.violations, ...secretHits].join("\n");
        lastGates = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
          gates: lastGates, verifier_verdict: "skip", verifier_breakdown: `Policy/secret gate failed:\n${feedbackForNextAttempt}`,
          steer_notes_delivered: [...builderOut.deliveredSteers], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        continue;
      }
      lastCleanSha = candidateSha;

      const checksRes = await supervisor.runChecks(opts.repoDir);
      const staticGr = await runStaticGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets);
      const staticOk = checksRes.ok && staticGr.ok;
      const formalGr = staticOk ? await runFormalGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets) : { ok: false, ran: 0, failures: [] };
      const proseGr = staticOk && formalGr.ok
        ? await runProseGuardrails({ repoDir: opts.repoDir, changedFiles, list: guardrails, harness, model: config.models.prose })
        : { ok: false, ran: 0, failures: [] };

      lastRan = { static: checksRes.results.length + staticGr.ran, formal: formalGr.ran, prose: proseGr.ran };
      if (!staticOk || !formalGr.ok || !proseGr.ok) {
        const failLines: string[] = [];
        for (const r of checksRes.results.filter((x) => x.result.code !== 0)) {
          failLines.push(`Check \`${r.check.name}\` failed:\n${failureExcerpt(r.result, 2500)}`);
        }
        for (const f of [...staticGr.failures, ...formalGr.failures, ...proseGr.failures]) {
          failLines.push(`Guardrail \`${f.id}\` (${f.title}):\n${f.detail}`);
        }
        feedbackForNextAttempt = failLines.join("\n\n");
        lastGates = {
          static: staticOk ? "pass" : "fail",
          formal: formalGr.ran === 0 ? "skip" : formalGr.ok ? "pass" : "fail",
          prose: proseGr.ran === 0 ? "skip" : proseGr.ok ? "pass" : "fail",
          verifier: "skip",
        };
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
          gates: lastGates, verifier_verdict: "skip", verifier_breakdown: feedbackForNextAttempt,
          steer_notes_delivered: [...builderOut.deliveredSteers], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderOut.spentUsd * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        continue;
      }

      live.setStage("A second agent is checking the work", attempt, maxAttempts, "check");
      await live.flush();

      const verifierWorktree = join(scratchRoot, `verifier-worktree-${attempt}`);
      const verifierOut = join(scratchRoot, `attempt-${attempt}-verifier-out`);
      gitOut(opts.repoDir, ["worktree", "add", "--detach", verifierWorktree, candidateSha]);
      await supervisor.stopDaemons();
      await supervisor.startDaemons(opts.repoDir);

      const runtimeRules = matchingRuntimeGuardrails(changedFiles, guardrails);
      const verifierEnvSheet = supervisor.renderEnvCheatSheet(verifierWorktree, verifierOut);
      const verifierPrompt = [
        "# Spec to Verify", "", item.spec_markdown, "",
        "## Changed Files", changedFiles.map((f) => `- ${f}`).join("\n") || "- (none)",
        ...(runtimeRules.length > 0 ? ["", "## Active Runtime Guardrails", ...runtimeRules.map((r) => `- **${r.title}** (\`${r.id}\`): ${r.check}`)] : []),
        "", verifierEnvSheet,
      ].join("\n");

      let verifierOutRun;
      try {
        verifierOutRun = await runHarnessSession(harness, {
          role: "verifier",
          model: config.models.verifier,
          prompt: verifierPrompt,
          systemPrompt: loadPromptTemplate(opts.repoDir, "verifier.md"),
          workspaceDir: verifierWorktree,
          homeDir: verifierHome,
          outDir: verifierOut,
          budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
          omitThinking,
          timeoutMs: config.limits.step_time_budget_sec * 1000,
          forbiddenSecrets,
          signal: abortController.signal,
          onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s),
        });
      } finally {
        try { gitOut(opts.repoDir, ["worktree", "remove", "--force", verifierWorktree]); } catch { /* ignore */ }
      }

      totalSpent += verifierOutRun.spentUsd;
      // The check stopped on a limit before it said anything: wait, then check again.
      if (verifierOutRun.limit && !existsSync(join(verifierOut, "result.json"))) {
        handleLimit(verifierOutRun.limit, true);
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
          gates: { static: "pass", formal: formalGr.ran === 0 ? "skip" : "pass", prose: proseGr.ran === 0 ? "skip" : "pass", verifier: "skip" },
          verifier_verdict: "skip", verifier_breakdown: pausedInfo?.reason_plain ?? blockedReason ?? "",
          steer_notes_delivered: [...builderOut.deliveredSteers], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round((builderOut.spentUsd + verifierOutRun.spentUsd) * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        break;
      }
      const verifierResult = readVerifierResult(verifierOut, verifierOutRun.finalText);
      const verifierMedia = collectMediaFiles(verifierOut, "verifier", runId, attempt, sandboxSecrets);
      mediaUploads.push(...verifierMedia.uploads);
      const verifierTrajPath = `runs/${runId}/trajectories/verifier-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: verifierTrajPath, bytes: verifierOutRun.trajectoryGz });

      lastGates = {
        static: "pass",
        formal: formalGr.ran === 0 ? "skip" : "pass",
        prose: proseGr.ran === 0 ? "skip" : "pass",
        verifier: verifierResult.verdict,
      };

      attempts.push({
        attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
        gates: lastGates, verifier_verdict: verifierResult.verdict, verifier_breakdown: verifierResult.breakdown,
        steer_notes_delivered: [...builderOut.deliveredSteers],
        media: [...builderMedia.records, ...verifierMedia.records],
        trajectories: { builder: builderTrajPath, verifier: verifierTrajPath },
        cost_usd: Math.round((builderOut.spentUsd + verifierOutRun.spentUsd) * 100) / 100,
        duration_sec: Math.round((Date.now() - attemptStart) / 1000),
      });

      if (verifierResult.verdict === "pass") { finalOutcome = "passed"; break; }
      if (verifierResult.verdict === "blocked") { setBlocked(verifierResult.owner_setup_needed ?? verifierResult.breakdown); finalOutcome = "blocked"; break; }
      feedbackForNextAttempt = verifierResult.breakdown;
      await supervisor.stopDaemons();
      await supervisor.startDaemons(opts.repoDir);
    }

    if (cancelled) {
      finalOutcome = "cancelled";
      blockedReason ??= "Run was cancelled before completion.";
    }

    let sessionBlobPath: string | null = null;
    if (builderSessionId && config.data.sessions !== "never") {
      const sessFile = findClaudeSessionFile(builderHome, builderSessionId);
      if (sessFile) {
        const encryptSecret = opts.repoIsPublic && config.data.sessions === "auto" ? opts.appPrivateKey : undefined;
        sessionBlobPath = `runs/${runId}/sessions/builder-session.jsonl.gz`;
        mediaUploads.push({ path: sessionBlobPath, bytes: sealSessionBlob(readFileSync(sessFile), encryptSecret) });
      }
    }

    let mediaCommitSha = await store.uploadMediaFiles(mediaUploads, `media: ${runId}`);

    const headSha = gitOut(opts.repoDir, ["rev-parse", "HEAD"]);
    let prNumber = item.pr;
    let presenterSummary: string | null = null;
    const presenterMedia: ProofMedia[] = [];
    const isPause = finalOutcome === "paused" && pausedInfo !== null;
    let stack: { readonly pr: number; readonly branch: string } | null = item.stacked_on ?? null;
    if (!cancelled && headSha !== baseSha) {
      // Where the pull request opens. Normally the default branch. When this work was built on another open pull request,
      // it opens against that pull request's branch, so it shows only its own changes. A pull request that has merged or
      // closed since is no longer open, so work that was built on it opens against the default branch again.
      const repoInfo = await opts.gh.get<{ default_branch?: string }>(`repos/${opts.gh.repo}`).catch(() => null);
      const defaultBranch = typeof repoInfo?.default_branch === "string" && repoInfo.default_branch !== "" ? repoInfo.default_branch : baseBranch;
      stack = await findStackedOn({ gh: opts.gh, repoDir: opts.repoDir, workBranch, defaultBranch });
      const prBase = stack?.branch ?? defaultBranch;

      // A paused item is saved before the branch is pushed, so the checks the push starts already find it paused.
      if (isPause && pausedInfo) {
        await store.saveWorkAndRun({
          ...item, status: await keepDropped(store, item.id, "queued"), waiting: pausedInfo.reason_plain, paused: pausedInfo,
          dispatch_mode: tournamentFlow && !builderSessionId ? "tournament" : "standard",
          branch: workBranch, builder_session_id: builderSessionId, blocked_reason: null,
          ...(stack ? { stacked_on: stack } : {}), updated_at: new Date().toISOString(),
        }).catch(() => undefined);
      }
      await pushToOrigin(opts.gh, opts.repoDir, workBranch);

      // Counted the way GitHub counts a pull request: from where the branch left its base to its last commit.
      const { stat: diffStat, from: diffFrom } = diffStatAgainst(opts.repoDir, prBase, baseSha);
      const diffStatText = gitOut(opts.repoDir, ["diff", "--stat", `${diffFrom}..HEAD`]);
      let diffExcerpt = "";
      try {
        diffExcerpt = gitOut(opts.repoDir, ["diff", `${diffFrom}..HEAD`]);
      } catch {
        diffExcerpt = diffStatText;
      }

      const uploadByPath = new Map(mediaUploads.map((u) => [u.path, u.bytes]));
      const collectedMedia: ProofMedia[] = attempts.flatMap((a) => [...a.media]);
      const presenterArtifacts: PresenterArtifactInput[] = collectedMedia.map((m) => {
        const bytes = uploadByPath.get(m.path);
        const textExcerpt =
          bytes && (m.kind === "text" || m.kind === "json")
            ? bytes.toString("utf8").slice(0, 1_200)
            : undefined;
        return textExcerpt !== undefined ? { media: m, textExcerpt } : { media: m };
      });

      const updatingExistingPr = prNumber !== null;
      // A pause writes a short plain body of its own: asking the presenter now would only meet the same limit.
      const presenter = isPause ? null : await runPrPresenter({
        repoDir: opts.repoDir,
        repo: opts.gh.repo,
        runId,
        title: item.title,
        pipeline: item.pipeline,
        mode,
        outcome: finalOutcome === "running" || finalOutcome === "paused" ? "failed" : finalOutcome,
        updatingExistingPr,
        specMarkdown: item.spec_markdown,
        diffStatText,
        diffStat,
        diffExcerpt,
        gates: lastGates,
        attempts,
        blockedReason,
        artifacts: presenterArtifacts,
        mediaCommitSha,
        harness,
        model: config.models.chief_of_staff,
        sandboxSecrets,
      });

      if (presenter && presenter.generatedJsx.length > 0) {
        const jsxUploads = presenter.generatedJsx.map((j) => ({
          path: j.path,
          bytes: Buffer.from(j.code, "utf8"),
        }));
        const nextSha = await store.uploadMediaFiles(jsxUploads, `media: ${runId} presenter visuals`);
        if (nextSha) mediaCommitSha = nextSha;
        presenterMedia.push(...presenter.generatedMedia);
        if (attempts.length > 0) {
          const lastIdx = attempts.length - 1;
          const prevLast = attempts[lastIdx]!;
          attempts[lastIdx] = {
            ...prevLast,
            media: [...prevLast.media, ...presenter.generatedMedia],
          };
        }
      }

      const allMediaForPr = [...collectedMedia, ...presenterMedia];
      const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt.getTime()) / 1000));
      const bodyWith = (stat: DiffStatSummary | null): string => renderPrBody({
        repo: opts.gh.repo,
        runId,
        pipeline: item.pipeline,
        outcome: finalOutcome === "running" ? "failed" : finalOutcome,
        gates: lastGates,
        ...(lastRan ? { ran: lastRan } : {}),
        attempts,
        durationSec: elapsedSec,
        costUsd: Math.round(totalSpent * 100) / 100,
        diffStat: stat,
        blockedReason,
        pausedSentence: pausedInfo?.reason_plain ?? null,
        stackedOn: stack ? { pr: stack.pr } : null,
        defaultBranch,
        presenterMarkdown: presenter?.markdown ?? null,
        media: allMediaForPr,
        mediaCommitSha,
        chatId: item.chat_id ?? null,
        actionsRunId: opts.actionsRunId ?? null,
        issue: item.issue,
      });
      const prBody = bodyWith(diffStat);

      const prTitle = presenter?.suggestedTitle ?? item.title;
      if (presenter?.markdown) {
        presenterSummary = presenter.markdown.replace(/^#+\s+.*$/gm, "").trim().slice(0, 1200);
      }

      if (prNumber) {
        // The base only changes when the stack does (built on a pull request now, or not any more).
        const baseChanged = (stack?.branch ?? null) !== (item.stacked_on?.branch ?? null);
        await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${prNumber}`, { title: prTitle, body: prBody, ...(baseChanged ? { base: prBase } : {}) });
        if (presenter?.revisionNote) {
          await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${prNumber}/comments`, {
            body: `**Revision update:**\n\n${presenter.revisionNote}`,
          }).catch(() => undefined);
        }
      } else {
        const pr = await opts.gh.send<{ number: number }>("POST", `repos/${opts.gh.repo}/pulls`, {
          title: prTitle, head: workBranch, base: prBase, body: prBody, draft: finalOutcome !== "passed",
        });
        prNumber = pr.number;
      }

      // The numbers in the text must be the numbers GitHub shows on the pull request. When GitHub says something else
      // (it counts from its own merge base), the text is rewritten with GitHub's own count.
      if (prNumber !== null) {
        const theirs = await githubDiffStat(opts.gh, prNumber);
        if (theirs && !sameStat(theirs, diffStat)) {
          await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${prNumber}`, { body: bodyWith(theirs) }).catch(() => undefined);
        }
      }

      // The pipeline's auto_merge setting is the only rule for merging by itself.
      // Work built on another open pull request waits for that one: merging into its branch would not reach the default branch.
      const mayAutoMerge = finalOutcome === "passed" && prNumber !== null && config.pipelines[item.pipeline].auto_merge && stack === null;
      if (mayAutoMerge && prNumber !== null) {
        try {
          await opts.gh.send("PUT", `repos/${opts.gh.repo}/pulls/${prNumber}/merge`, {
            merge_method: "squash",
            commit_title: `${prTitle} (#${prNumber})`,
          });
          autoMerged = true;
          // Pull requests built on this one move to the default branch now, and do not wait for the branch to be deleted.
          await retargetChildren({ gh: opts.gh, mergedBranch: workBranch, defaultBranch }).catch(() => []);
        } catch {
          // Branch protection or required external checks may still be running; leave PR open for GitHub/owner.
        }
      }
    }

    const endedAt = new Date();
    const runDoc: RunDoc = {
      schema: "run/2", id: runId, work_item: item.id, pipeline: item.pipeline, mode,
      pr: prNumber, issue: item.issue, head_sha: headSha, actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
      cost_usd: Math.round(totalSpent * 100) / 100, outcome: finalOutcome,
      ...(winnerCandidate ? { winner_candidate: winnerCandidate } : {}),
      gates: lastGates,
      attempts, sandbox_edits: [...supervisor.recordedEdits],
      ...(mediaCommitSha ? { media_commit_sha: mediaCommitSha } : {}),
      harness_driver: harness.driver,
      billing_mode: harness.billingMode,
    };

    const nextItem: WorkItemDoc = {
      ...item,
      status: await keepDropped(store, item.id, autoMerged ? "merged" : finalOutcome === "passed" ? "pr_open" : finalOutcome === "blocked" ? "blocked" : isPause ? "queued" : "escalated"),
      pr: prNumber, branch: workBranch, attempts: item.attempts + attempts.length,
      spent_usd: Math.round((item.spent_usd + totalSpent) * 100) / 100,
      latest_session_run_id: sessionBlobPath ? runId : (item.latest_session_run_id ?? null),
      builder_session_id: builderSessionId, blocked_reason: blockedReason, updated_at: endedAt.toISOString(),
      ...(blockedDetail !== null ? { blocked_detail: blockedDetail } : {}),
      ...(stack ? { stacked_on: stack } : {}),
      ...(isPause && pausedInfo ? { waiting: pausedInfo.reason_plain, paused: pausedInfo, dispatch_mode: tournamentFlow && !builderSessionId ? "tournament" as const : "standard" as const } : {}),
    };

    await store.recordSpend(totalSpent, endedAt);
    await store.saveWorkAndRun(nextItem, runDoc);

    const lastAttempt = attempts[attempts.length - 1];
    const cardOutcome: PipelineResultCard["outcome"] =
      finalOutcome === "passed" ? "passed" : finalOutcome === "blocked" ? "blocked" : "escalated";
    const summaryText =
      (cardOutcome === "blocked"
        ? blockedReason
        : presenterSummary || lastAttempt?.verifier_breakdown || lastAttempt?.builder_report) || "Pipeline run finished.";
    const prPart = prNumber ? ` (PR #${prNumber})` : "";
    const cleanBlocked = (blockedReason ?? "setup required").trim().replace(/\.+$/, "");
    const costLabel = harness.billingMode === "subscription"
      ? `Included (~$${runDoc.cost_usd.toFixed(2)} est.)`
      : `$${runDoc.cost_usd.toFixed(2)}`;
    const replyText =
      cardOutcome === "passed"
        ? `Finished **${item.title}**${prPart} — the build finished and a second agent checked it (${costLabel}). Reply here to review, request revisions, or start the next step.`
        : cardOutcome === "blocked"
          ? `**${item.title}** paused and needs your help${prPart}: ${cleanBlocked}. Reply here once it is ready or tell me how you want to proceed.`
          : finalOutcome === "cancelled"
            ? `**${item.title}** was cancelled before it finished${prPart}. Reply here if you want to start a fresh run.`
            : `**${item.title}** finished with open issues after ${attempts.length} attempt${attempts.length === 1 ? "" : "s"}${prPart}. Reply here to adjust the plan or try another round.`;
    if (isPause && pausedInfo) {
      // A pause is not a result: one plain line in the chat, no result card.
      await sayInChat(store, item.chat_id, `**${item.title}**${prPart}: ${pausedInfo.reason_plain.replace(/ \([^)]*\)\.$/, ".")} Your work, its branch and its draft pull request are kept.`);
    } else {
      await postChatSummary(endedAt, runDoc, cardOutcome, prNumber, summaryText, replyText, lastAttempt?.media ?? []);
    }

    if (checkRunId) {
      // A pause is neither a pass nor a failure, so its check is neutral and says so in plain words.
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
        status: "completed",
        conclusion: finalOutcome === "passed" ? "success" : finalOutcome === "cancelled" ? "cancelled" : isPause ? "neutral" : "failure",
        completed_at: endedAt.toISOString(),
        output: {
          title: finalOutcome === "passed" ? "Factory verification passed" : isPause ? "Paused until the usage limit resets" : finalOutcome === "blocked" ? "The factory needs something from you" : "The factory run did not finish",
          summary: isPause && pausedInfo ? pausedInfo.reason_plain : ranLine({ gates: lastGates, attempts, ...(lastRan ? { ran: lastRan } : {}), outcome: finalOutcome === "running" ? "failed" : finalOutcome }),
        },
      }).catch(() => undefined);
    }

    return runDoc;
  } catch (err) {
    const endedAt = new Date();
    const isCancelled = cancelled;
    const why =isCancelled ? null : plainReason(err, forbiddenSecrets);
    const errText = why === null ? "Run was cancelled before completion." : why.reason;
    const failedOutcome: RunDoc["outcome"] = isCancelled ? "cancelled" : "failed";
    const failedRun: RunDoc = {
      schema: "run/2", id: runId, work_item: item.id, pipeline: item.pipeline, mode,
      pr: item.pr, issue: item.issue, head_sha: baseSha, actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
      cost_usd: Math.round(totalSpent * 100) / 100, outcome: failedOutcome,
      gates: lastGates, attempts, sandbox_edits: [...supervisor.recordedEdits],
      harness_driver: harness.driver, billing_mode: harness.billingMode,
    };
    const failedItem: WorkItemDoc = {
      ...item,
      status: await keepDropped(store, item.id, "escalated"),
      branch: workBranch,
      attempts: item.attempts + attempts.length,
      spent_usd: Math.round((item.spent_usd + totalSpent) * 100) / 100,
      blocked_reason: errText,
      ...(why?.detail ? { blocked_detail: why.detail } : {}),
      updated_at: endedAt.toISOString(),
    };
    await store.recordSpend(totalSpent, endedAt).catch(() => undefined);
    await store.saveWorkAndRun(failedItem, failedRun).catch(() => undefined);
    const replyText = isCancelled
      ? `**${item.title}** was cancelled before it finished. Reply here if you want to start a fresh run.`
      : `**${item.title}** stopped unexpectedly. ${errText} Reply here to retry or adjust the plan.`;
    await postChatSummary(endedAt, failedRun, "failed", item.pr, errText, replyText, []);
    if (checkRunId) {
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
        status: "completed",
        conclusion: isCancelled ? "cancelled" : "failure",
        completed_at: endedAt.toISOString(),
        output: { title: isCancelled ? "Factory run cancelled" : "Factory run failed", summary: errText },
      }).catch(() => undefined);
    }
    if (isCancelled) return failedRun;
    throw err;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
    await supervisor.stopAll();
    await live.close();
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

/**
 * A person may drop a request while its run is still going. The run then ends and would write its own status over
 * "dropped", so the end of a run asks what is stored now and leaves a dropped request dropped.
 */
async function keepDropped(store: FactoryStore, id: string, next: WorkItemDoc["status"]): Promise<WorkItemDoc["status"]> {
  const stored = await store.readWorkItem(id).catch(() => null);
  return stored?.status === "dropped" ? "dropped" : next;
}

export async function markWorkItemAborted(opts: {
  readonly gh: GitHub;
  readonly workItemId: string;
  /** One plain sentence: the cause and the one next step. */
  readonly reason: string;
  /** What the machine really said, already redacted, for a details fold. */
  readonly detail?: string;
}): Promise<boolean> {
  const store = new FactoryStore(opts.gh);
  const item = await store.readWorkItem(opts.workItemId);
  if (!item || (item.status !== "queued" && item.status !== "running")) return false;
  const now = new Date().toISOString();
  await store.saveWorkAndRun({
    ...item,
    status: "escalated",
    blocked_reason: opts.reason,
    ...(opts.detail ? { blocked_detail: opts.detail } : {}),
    waiting: null,
    updated_at: now,
  });
  await reapStaleLiveRefs(opts.gh, { workItem: opts.workItemId }).catch(() => 0);
  if (item.chat_id) {
    try {
      const chat = await store.readChat(item.chat_id);
      if (chat) {
        await store.saveChat({
          ...chat,
          updated_at: now,
          turns: [
            ...chat.turns,
            {
              id: `t_${ulid()}`,
              role: "assistant",
              actor: "factory-pipeline",
              at: now,
              text: `**${item.title}** stopped before finishing. ${opts.reason.replace(/\.*$/, ".")} Reply here to retry.`,
            },
          ],
        });
      }
    } catch { /* non-fatal */ }
  }
  return true;
}
