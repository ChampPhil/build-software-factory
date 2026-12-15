import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  budgetAllowance,
  renderGateBadges,
  type ChatTurn,
  type GateSummary,
  type PipelineResultCard,
  type ProofMedia,
  type ProofMediaKind,
  type RunAttempt,
  type RunDoc,
  type RunMode,
  type WorkItemDoc,
} from "@bsf/shared";
import { ulid } from "../lib/ids.js";
import type { GitHub } from "../lib/github.js";
import { startAnthropicProxy } from "../proxy/anthropic-proxy.js";
import {
  ensureCanonicalWorkspaceLink,
  readBuilderResult,
  readVerifierResult,
  runAgentSession,
  sealSessionBlob,
  unsealSessionBlob,
} from "../isolate/agent-runner.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "../sandbox/supervisor.js";
import { tryPullSandboxImage } from "../sandbox/image-cache.js";
import {
  checkDiffPolicy,
  loadGuardrails,
  matchingRuntimeGuardrails,
  runFormalGuardrails,
  runProseGuardrails,
  runStaticGuardrails,
  scanDiffForSecrets,
} from "../guardrails/engine.js";
import { deleteInboxRef, LivePublisher, pollInboxEnvelopes } from "../live/live-publisher.js";
import { FactoryStore, loadFactoryConfig, loadPolicyConfig } from "../state/store.js";
import { renderPrBody, type DiffStatSummary } from "./pr-body.js";
import { runPrPresenter, type PresenterArtifactInput } from "./pr-presenter.js";

export interface WorkRunOptions {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly workItemId: string;
  readonly mode?: RunMode;
  readonly reviewFeedback?: string;
  readonly anthropicApiKey: string;
  readonly appPrivateKey?: string;
  readonly githubToken?: string;
  readonly sandboxEnvRaw?: string;
  readonly actionsRunId?: number | null;
  readonly repoIsPublic?: boolean;
}

function gitOut(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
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
    records.push({ name, kind, path, role });
    uploads.push({ path, bytes });
  }
  return { records, uploads };
}

function parseShortStat(shortstat: string): DiffStatSummary | null {
  const filesMatch = /(\d+)\s+files?\s+changed/.exec(shortstat);
  if (!filesMatch) return null;
  const insMatch = /(\d+)\s+insertions?\(\+\)/.exec(shortstat);
  const delMatch = /(\d+)\s+deletions?\(-\)/.exec(shortstat);
  return {
    filesChanged: Number(filesMatch[1] ?? 0),
    insertions: Number(insMatch?.[1] ?? 0),
    deletions: Number(delMatch?.[1] ?? 0),
    summaryLine: shortstat.trim(),
  };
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

export async function runWorkSupervisor(opts: WorkRunOptions): Promise<RunDoc> {
  const startedAt = new Date();
  const runId = `run_${ulid()}`;
  const store = new FactoryStore(opts.gh);
  const config = loadFactoryConfig(opts.repoDir);
  const policy = loadPolicyConfig(opts.repoDir);
  const recipe = loadSandboxRecipe(opts.repoDir);
  const guardrails = loadGuardrails(opts.repoDir);
  const sandboxSecrets = parseSandboxSecretsEnv(opts.sandboxEnvRaw ?? process.env["FACTORY_SANDBOX_ENV"]);

  const item = await store.readWorkItem(opts.workItemId);
  if (!item) throw new Error(`Work item ${opts.workItemId} not found on refs/factory/data.`);

  const mode: RunMode = opts.mode ?? (item.candidates === 2 ? "tournament" : "standard");
  const budget = await store.readBudget(startedAt);
  const allowanceUsd = budgetAllowance({
    monthlyCapUsd: config.budget.monthly_usd,
    monthlySpentUsd: budget.spent_usd,
    perItemCapUsd: config.budget.per_item_usd,
    itemSpentUsd: item.spent_usd,
    hardStopPct: config.budget.product_work_hard_stop_pct,
    pipeline: item.pipeline,
  });
  if (allowanceUsd <= 0.05) {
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
    budgetUsd: allowanceUsd,
    checkRunId,
    actionsRunId: opts.actionsRunId ?? null,
  });

  const scratchRoot = join(tmpdir(), `bsf-run-${runId}`);
  const builderHome = join(scratchRoot, "builder-home");
  const verifierHome = join(scratchRoot, "verifier-home");
  const canonicalWorkspace = process.platform === "linux" ? opts.repoDir : ensureCanonicalWorkspaceLink(opts.repoDir, join(scratchRoot, "bsf-workspace"));
  mkdirSync(builderHome, { recursive: true });
  mkdirSync(verifierHome, { recursive: true });

  const supervisor = new SandboxSupervisor(opts.repoDir, recipe, sandboxSecrets);
  const omitThinking = Boolean(opts.repoIsPublic && config.data.sessions !== "always");
  const mediaUploads: { path: string; bytes: Buffer }[] = [];
  const attempts: RunAttempt[] = [];
  let totalSpent = 0;
  let builderSessionId: string | null = mode === "pr-revision" ? (item.builder_session_id ?? null) : null;
  let finalOutcome: RunDoc["outcome"] = "failed";
  let lastGates: GateSummary = { static: "skip", formal: "skip", prose: "skip", verifier: "skip" };
  let blockedReason: string | null = null;

  try {
    live.setStage("Booting sandbox…");
    await live.flush();
    try { gitOut(opts.repoDir, ["checkout", "-B", workBranch]); } catch { /* ignore */ }

    const cacheRes = config.sandbox.image_cache
      ? tryPullSandboxImage({ repo: opts.gh.repo, repoDir: opts.repoDir, recipe, ...(opts.githubToken ? { githubToken: opts.githubToken } : {}) })
      : { hit: false, imageTag: null, reason: "disabled" };
    if (!cacheRes.hit) await supervisor.runSetup();
    await supervisor.startServices();
    await supervisor.startDaemons(opts.repoDir);

    if (mode === "pr-revision" && builderSessionId && item.latest_session_run_id) {
      const rawB64 = await store.media.read(`runs/${item.latest_session_run_id}/sessions/builder-session.jsonl.gz`).catch(() => null);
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
    let lastCleanSha = baseSha;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const attemptStart = Date.now();
      const attemptOut = join(scratchRoot, `attempt-${attempt}-builder-out`);
      const envSheet = supervisor.renderEnvCheatSheet(opts.repoDir, attemptOut);

      live.setStage(`Builder (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
      await live.flush();

      const builderProxy = await startAnthropicProxy({
        realApiKey: opts.anthropicApiKey,
        role: "builder",
        budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
        secrets: supervisor.secrets,
        omitThinking,
        budgetFile: join(opts.repoDir, ".bsf-budget"),
        pollSteer: async () => {
          const items = await pollInboxEnvelopes(opts.gh);
          return items
            .filter((x) => x.envelope.kind === "steer" && x.envelope.run_id === runId)
            .map((x) => ({ id: x.ref, note: x.envelope.kind === "steer" ? x.envelope.note : "" }));
        },
        onSteerDelivered: async (note) => { await deleteInboxRef(opts.gh, note.id); },
        onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s),
      });

      let builderOut;
      try {
        const prompt =
          attempt === 1 && !feedbackForNextAttempt
            ? `${item.spec_markdown}\n\n${envSheet}`
            : `## Defects / Feedback to Fix (Attempt ${attempt})\n\n${feedbackForNextAttempt}\n\n${envSheet}`;
        builderOut = await runAgentSession({
          role: "builder",
          model: config.models.builder,
          prompt,
          systemPrompt: loadPromptTemplate(opts.repoDir, "builder.md"),
          workspaceDir: canonicalWorkspace,
          homeDir: builderHome,
          outDir: attemptOut,
          proxyUrl: builderProxy.url,
          proxyToken: builderProxy.token,
          resumeSessionId: builderSessionId,
          timeoutMs: config.limits.step_time_budget_sec * 1000,
          forbiddenSecrets: [opts.anthropicApiKey, ...supervisor.secrets],
        });
      } finally {
        await builderProxy.close();
      }

      totalSpent += builderProxy.spentUsd();
      if (builderOut.sessionId) builderSessionId = builderOut.sessionId;
      const builderResult = readBuilderResult(attemptOut, builderOut.finalText);
      const builderMedia = collectMediaFiles(attemptOut, "builder", runId, attempt, sandboxSecrets);
      mediaUploads.push(...builderMedia.uploads);
      const builderTrajPath = `runs/${runId}/trajectories/builder-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: builderTrajPath, bytes: builderProxy.exportTrajectoryGz() });
      rmSync(join(opts.repoDir, ".bsf-budget"), { force: true });

      const creditLow = /credit balance is too low/i.test(builderOut.finalText) || /credit balance is too low/i.test(builderResult.report);
      if (builderResult.owner_setup_needed || creditLow) {
        blockedReason = creditLow
          ? "Anthropic API credit balance is too low. Top up ANTHROPIC_API_KEY billing and re-run."
          : (builderResult.owner_setup_needed ?? "Owner setup needed.");
        finalOutcome = "blocked";
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: false, owner_setup_needed: blockedReason,
          gates: { static: "skip", formal: "skip", prose: "skip", verifier: "blocked" }, verifier_verdict: "blocked",
          verifier_breakdown: blockedReason, steer_notes_delivered: [...builderProxy.deliveredSteers()],
          media: builderMedia.records, trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderProxy.spentUsd() * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        break;
      }

      const statusOut = gitOut(opts.repoDir, ["status", "--porcelain"]);
      if (statusOut) {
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

      live.setStage(`Deterministic Gates (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
      await live.flush();

      const policyCheck = checkDiffPolicy(changedFiles, item.pipeline, policy);
      const secretHits = scanDiffForSecrets(fullDiff, [opts.anthropicApiKey, ...supervisor.secrets]);
      if (!policyCheck.ok || secretHits.length > 0) {
        try { gitOut(opts.repoDir, ["reset", "--hard", lastCleanSha]); } catch { /* ignore */ }
        feedbackForNextAttempt = [...policyCheck.violations, ...secretHits].join("\n");
        lastGates = { static: "fail", formal: "skip", prose: "skip", verifier: "skip" };
        attempts.push({
          attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
          gates: lastGates, verifier_verdict: "skip", verifier_breakdown: `Policy/secret gate failed:\n${feedbackForNextAttempt}`,
          steer_notes_delivered: [...builderProxy.deliveredSteers()], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderProxy.spentUsd() * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        continue;
      }
      lastCleanSha = candidateSha;

      const checksRes = await supervisor.runChecks(opts.repoDir);
      const staticGr = await runStaticGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets);
      const staticOk = checksRes.ok && staticGr.ok;
      const formalGr = staticOk ? await runFormalGuardrails(opts.repoDir, changedFiles, guardrails, supervisor.sandboxEnv, supervisor.secrets) : { ok: false, ran: 0, failures: [] };
      const proseGr = staticOk && formalGr.ok
        ? await runProseGuardrails({ repoDir: opts.repoDir, changedFiles, list: guardrails, apiKey: opts.anthropicApiKey, model: config.models.prose })
        : { ok: false, ran: 0, failures: [] };

      if (!staticOk || !formalGr.ok || !proseGr.ok) {
        const failLines: string[] = [];
        for (const r of checksRes.results.filter((x) => x.result.code !== 0)) {
          failLines.push(`Check \`${r.check.name}\` failed:\n${(r.result.stderr || r.result.stdout).slice(0, 1500)}`);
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
          steer_notes_delivered: [...builderProxy.deliveredSteers()], media: builderMedia.records,
          trajectories: { builder: builderTrajPath },
          cost_usd: Math.round(builderProxy.spentUsd() * 100) / 100, duration_sec: Math.round((Date.now() - attemptStart) / 1000),
        });
        continue;
      }

      live.setStage(`Blind Verifier (Attempt ${attempt}/${maxAttempts})`, attempt, maxAttempts);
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

      const verifierProxy = await startAnthropicProxy({
        realApiKey: opts.anthropicApiKey,
        role: "verifier",
        budgetUsd: Math.max(0.05, allowanceUsd - totalSpent),
        secrets: supervisor.secrets,
        omitThinking,
        onLiveEvent: (ev, s) => live.pushLine(ev, totalSpent + s),
      });

      let verifierOutRun;
      try {
        verifierOutRun = await runAgentSession({
          role: "verifier",
          model: config.models.verifier,
          prompt: verifierPrompt,
          systemPrompt: loadPromptTemplate(opts.repoDir, "verifier.md"),
          workspaceDir: verifierWorktree,
          homeDir: verifierHome,
          outDir: verifierOut,
          proxyUrl: verifierProxy.url,
          proxyToken: verifierProxy.token,
          timeoutMs: config.limits.step_time_budget_sec * 1000,
          forbiddenSecrets: [opts.anthropicApiKey, ...supervisor.secrets],
        });
      } finally {
        await verifierProxy.close();
        try { gitOut(opts.repoDir, ["worktree", "remove", "--force", verifierWorktree]); } catch { /* ignore */ }
      }

      totalSpent += verifierProxy.spentUsd();
      const verifierResult = readVerifierResult(verifierOut, verifierOutRun.finalText);
      const verifierMedia = collectMediaFiles(verifierOut, "verifier", runId, attempt, sandboxSecrets);
      mediaUploads.push(...verifierMedia.uploads);
      const verifierTrajPath = `runs/${runId}/trajectories/verifier-attempt-${attempt}.jsonl.gz`;
      mediaUploads.push({ path: verifierTrajPath, bytes: verifierProxy.exportTrajectoryGz() });

      lastGates = {
        static: "pass",
        formal: formalGr.ran === 0 ? "skip" : "pass",
        prose: proseGr.ran === 0 ? "skip" : "pass",
        verifier: verifierResult.verdict,
      };

      attempts.push({
        attempt, builder_report: builderResult.report, builder_complete: builderResult.complete,
        gates: lastGates, verifier_verdict: verifierResult.verdict, verifier_breakdown: verifierResult.breakdown,
        steer_notes_delivered: [...builderProxy.deliveredSteers()],
        media: [...builderMedia.records, ...verifierMedia.records],
        trajectories: { builder: builderTrajPath, verifier: verifierTrajPath },
        cost_usd: Math.round((builderProxy.spentUsd() + verifierProxy.spentUsd()) * 100) / 100,
        duration_sec: Math.round((Date.now() - attemptStart) / 1000),
      });

      if (verifierResult.verdict === "pass") { finalOutcome = "passed"; break; }
      if (verifierResult.verdict === "blocked") { blockedReason = verifierResult.owner_setup_needed ?? verifierResult.breakdown; finalOutcome = "blocked"; break; }
      feedbackForNextAttempt = verifierResult.breakdown;
      await supervisor.stopDaemons();
      await supervisor.startDaemons(opts.repoDir);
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
    if (headSha !== baseSha) {
      const pushToken = await opts.gh.accessToken();
      if (pushToken) {
        try { gitOut(opts.repoDir, ["config", "--local", "--unset-all", "http.https://github.com/.extraheader"]); } catch { /* not set */ }
        const basic = Buffer.from(`x-access-token:${pushToken}`, "utf8").toString("base64");
        try {
          execFileSync("git", ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${workBranch}`], {
            cwd: opts.repoDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            env: {
              ...process.env,
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
              GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(msg.replaceAll(basic, "[redacted]").replaceAll(pushToken, "[redacted]"));
        }
      } else {
        gitOut(opts.repoDir, ["push", "--force-with-lease", "origin", `HEAD:refs/heads/${workBranch}`]);
      }

      const diffShortStat = gitOut(opts.repoDir, ["diff", "--shortstat", `${baseSha}..HEAD`]);
      const diffStat = parseShortStat(diffShortStat);
      const diffStatText = gitOut(opts.repoDir, ["diff", "--stat", `${baseSha}..HEAD`]);
      let diffExcerpt = "";
      try {
        diffExcerpt = gitOut(opts.repoDir, ["diff", `${baseSha}..HEAD`]);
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
      const presenter = await runPrPresenter({
        repoDir: opts.repoDir,
        repo: opts.gh.repo,
        runId,
        title: item.title,
        pipeline: item.pipeline,
        mode,
        outcome: finalOutcome,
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
        apiKey: opts.anthropicApiKey,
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
      const prBody = renderPrBody({
        repo: opts.gh.repo,
        runId,
        pipeline: item.pipeline,
        outcome: finalOutcome,
        gates: lastGates,
        attempts,
        durationSec: elapsedSec,
        costUsd: Math.round(totalSpent * 100) / 100,
        diffStat,
        blockedReason,
        presenterMarkdown: presenter?.markdown ?? null,
        media: allMediaForPr,
        mediaCommitSha,
        chatId: item.chat_id ?? null,
        actionsRunId: opts.actionsRunId ?? null,
        issue: item.issue,
      });

      const prTitle = presenter?.suggestedTitle ?? item.title;
      if (presenter?.markdown) {
        presenterSummary = presenter.markdown.replace(/^#+\s+.*$/gm, "").trim().slice(0, 1200);
      }

      if (prNumber) {
        await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${prNumber}`, { title: prTitle, body: prBody });
        if (presenter?.revisionNote) {
          await opts.gh.send("POST", `repos/${opts.gh.repo}/issues/${prNumber}/comments`, {
            body: `**Revision update:**\n\n${presenter.revisionNote}`,
          }).catch(() => undefined);
        }
      } else {
        const pr = await opts.gh.send<{ number: number }>("POST", `repos/${opts.gh.repo}/pulls`, {
          title: prTitle, head: workBranch, base: baseBranch, body: prBody, draft: finalOutcome !== "passed",
        });
        prNumber = pr.number;
      }
    }

    const endedAt = new Date();
    const runDoc: RunDoc = {
      schema: "run/2", id: runId, work_item: item.id, pipeline: item.pipeline, mode,
      pr: prNumber, issue: item.issue, head_sha: headSha, actions_run_id: opts.actionsRunId ?? null,
      started_at: startedAt.toISOString(), ended_at: endedAt.toISOString(),
      duration_sec: Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / 1000)),
      cost_usd: Math.round(totalSpent * 100) / 100, outcome: finalOutcome, gates: lastGates,
      attempts, sandbox_edits: [...supervisor.recordedEdits],
      ...(mediaCommitSha ? { media_commit_sha: mediaCommitSha } : {}),
    };

    const nextItem: WorkItemDoc = {
      ...item,
      status: finalOutcome === "passed" ? "pr_open" : finalOutcome === "blocked" ? "blocked" : "escalated",
      pr: prNumber, branch: workBranch, attempts: item.attempts + attempts.length,
      spent_usd: Math.round((item.spent_usd + totalSpent) * 100) / 100,
      latest_session_run_id: sessionBlobPath ? runId : (item.latest_session_run_id ?? null),
      builder_session_id: builderSessionId, blocked_reason: blockedReason, updated_at: endedAt.toISOString(),
    };

    await store.recordSpend(totalSpent, endedAt);
    await store.saveWorkAndRun(nextItem, runDoc);

    if (item.chat_id) {
      try {
        const chat = await store.readChat(item.chat_id);
        if (chat) {
          const lastAttempt = attempts[attempts.length - 1];
          const cardOutcome: PipelineResultCard["outcome"] =
            finalOutcome === "passed" ? "passed" : finalOutcome === "blocked" ? "blocked" : "escalated";
          const summaryText =
            (cardOutcome === "blocked"
              ? blockedReason
              : presenterSummary || lastAttempt?.verifier_breakdown || lastAttempt?.builder_report) || "Pipeline run finished.";
          const prPart = prNumber ? ` (PR #${prNumber})` : "";
          const cleanBlocked = (blockedReason ?? "setup required").trim().replace(/\.+$/, "");
          const replyText =
            cardOutcome === "passed"
              ? `Finished **${item.title}**${prPart} — all checks and independent verification passed ($${runDoc.cost_usd.toFixed(2)}). Reply here to review, request revisions, or start the next step.`
              : cardOutcome === "blocked"
                ? `**${item.title}** paused and needs your help${prPart}: ${cleanBlocked}. Reply here once it is ready or tell me how you want to proceed.`
                : `**${item.title}** finished with open issues after ${attempts.length} attempt${attempts.length === 1 ? "" : "s"}${prPart}. Reply here to adjust the plan or try another round.`;
          const proofMedia = lastAttempt?.media ?? [];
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
        }
      } catch {
        /* non-fatal: work item and run are already persisted */
      }
    }

    if (checkRunId) {
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/check-runs/${checkRunId}`, {
        status: "completed", conclusion: finalOutcome === "passed" ? "success" : "failure", completed_at: endedAt.toISOString(),
        output: { title: finalOutcome === "passed" ? "Factory verification passed" : `Factory run ${finalOutcome}`, summary: renderGateBadges(lastGates) },
      }).catch(() => undefined);
    }

    return runDoc;
  } finally {
    await supervisor.stopAll();
    await live.close();
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}
