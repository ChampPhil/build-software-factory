import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { minimatch } from "minimatch";
import type { ChatDoc, FactoryConfig, PolicyConfig, SandboxRecipe, WorkItemDoc } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import { pushToOrigin } from "../lib/git-push.js";
import { redactValues } from "../lib/redact.js";
import { ulid } from "../lib/ids.js";
import { scanDiffForSecrets } from "../guardrails/engine.js";
import { readBuilderResult } from "../isolate/agent-runner.js";
import type { HarnessRunOptions, HarnessRunOutput } from "../harness/types.js";
import type { FactoryStore } from "../state/store.js";
import { isBootError } from "./boot.js";
import { plainReason } from "../work/reasons.js";
import { compareRecipes } from "./recipe-diff.js";
import {
  buildRepairInput,
  buildRetryInput,
  chatGaveUp,
  failureSentence,
  fixedSentence,
  namedFiles,
  repairingSentence,
  repairPrTitle,
  shortSummary,
  refusalReason,
  renderRepairPrBody,
  type FailureFacts,
} from "./repair-text.js";
import { loadSandboxRecipe, SandboxSupervisor } from "./supervisor.js";

/**
 * The repairer may change any file except these: the ones that guard the factory and the ones that judge
 * the repair. The repository's own policy adds its protected, definition and guardrail paths to this list.
 */
export const REPAIR_FORBIDDEN_PATHS: readonly string[] = [".github/**", ".factory/definition/**", ".factory/guardrails/**"];
export const MAX_REPAIR_ATTEMPTS = 3;
/** One repair may spend at most this share of what a single piece of work may spend. */
export const REPAIR_BUDGET_SHARE = 0.25;
export const REPAIR_MIN_BUDGET_USD = 1;
export const REPAIR_ATTEMPT_SEC = 25 * 60;
export const REPAIR_BRANCH_PREFIX = "factory/sandbox-repair/";
export const REPAIR_STAGE_LABEL = "Fixing the sandbox first";
export const REPAIR_TITLE = "Fix the sandbox";

/** Starts the sandbox as written, once. Throws a BootError naming the step that failed. */
export interface RepairMachine {
  boot(): Promise<void>;
  stop(): Promise<void>;
}

export type RepairStore = Pick<FactoryStore, "readWorkItem" | "saveWorkAndRun" | "readChat" | "saveChat">;
export type RepairGitHub = Pick<GitHub, "repo" | "send" | "accessToken">;

export interface RepairInput {
  readonly gh: RepairGitHub;
  readonly store: RepairStore;
  /** A clean checkout of the default branch. The repair works in it on its own branch. */
  readonly repoDir: string;
  readonly baseBranch: string;
  readonly baseSha: string;
  readonly failure: FailureFacts;
  /** The piece of work that stopped for this fix and carries on afterwards. Null for the daily check. */
  readonly original: { readonly itemId: string; readonly mode: string } | null;
  readonly config: Pick<FactoryConfig, "limits" | "budget" | "models">;
  readonly policy: Pick<PolicyConfig, "paths">;
  readonly sandboxSecrets: Readonly<Record<string, string>>;
  readonly forbiddenSecrets: readonly string[];
  readonly allowanceUsd: number;
  readonly metered: boolean;
  readonly scratchRoot: string;
  readonly runAgent: (opts: HarnessRunOptions) => Promise<HarnessRunOutput>;
  /** Builds the sandbox in the checkout. Tests pass a fake. */
  readonly makeMachine?: (dir: string) => RepairMachine;
  /** Hears each step as one plain sentence, for the live view. */
  readonly onStage?: (sentence: string) => void;
  readonly signal?: AbortSignal;
}

export type RepairOutcome =
  | { readonly kind: "fixed"; readonly pr: number; readonly spentUsd: number; readonly restarted: boolean }
  | { readonly kind: "gave_up"; readonly spentUsd: number; readonly message: string };

function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}

export function supervisorMachine(dir: string, sandboxSecrets: Readonly<Record<string, string>>): RepairMachine {
  const sup = new SandboxSupervisor(dir, loadSandboxRecipe(dir), sandboxSecrets);
  return {
    boot: async () => { await sup.runSetup(); await sup.startServices(); await sup.startDaemons(dir); },
    stop: async () => { await sup.stopAll(); },
  };
}

/** The agent's standing instructions: the repository's own copy when it has one, else the shipped one. */
export function loadRepairPrompt(repoDir: string): string {
  for (const p of [join(repoDir, ".factory", "prompts", "sandbox-repair.md"), join(repoDir, "templates", "prompts", "sandbox-repair.md")]) {
    if (existsSync(p)) return readFileSync(p, "utf8").trim();
  }
  return "Fix whatever stops the sandbox from starting. Never touch .github/, .factory/definition/ or .factory/guardrails/. Keep every service, app and check, never make a test easier to pass, and add no new host, secret or value. Write $BSF_OUT_DIR/result.json as {\"complete\":true|false,\"report\":\"...\",\"owner_setup_needed\":null}.";
}

/** Says which files are being changed while the agent is still working. Returns the way to stop. */
function watchChanges(dir: string, onChange: (files: readonly string[]) => void): () => void {
  let seen = "";
  const timer = setInterval(() => {
    try {
      const files = git(dir, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=all"])
        .split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^.{1,2}\s+/, ""));
      if (files.length === 0 || files.join() === seen) return;
      seen = files.join();
      onChange(files);
    } catch { /* the next look will tell */ }
  }, 5_000);
  timer.unref();
  return () => clearInterval(timer);
}

/* ------------------------------------------------------------ item and chat */

export async function updateItem(store: RepairStore, id: string, patch: (item: WorkItemDoc) => Partial<WorkItemDoc>): Promise<WorkItemDoc | null> {
  const item = await store.readWorkItem(id);
  if (!item) return null;
  const next: WorkItemDoc = { ...item, ...patch(item), updated_at: new Date().toISOString() };
  await store.saveWorkAndRun(next);
  return next;
}

export async function sayInChat(store: RepairStore, chatId: string | null | undefined, text: string): Promise<void> {
  if (!chatId) return;
  try {
    const chat: ChatDoc | null = await store.readChat(chatId);
    if (!chat) return;
    const at = new Date().toISOString();
    await store.saveChat({ ...chat, updated_at: at, turns: [...chat.turns, { id: `t_${ulid()}`, role: "assistant", actor: "factory-pipeline", at, text }] });
  } catch { /* the work item already says it */ }
}

/** Puts the original piece of work back in the queue and starts it again, in the same chat. */
async function restartOriginal(input: RepairInput, pr: number, attempt: number, of: number): Promise<boolean> {
  if (!input.original) return false;
  const item = await updateItem(input.store, input.original.itemId, () => ({
    status: "queued", waiting: fixedSentence(pr), blocked_reason: null, repair: { state: "fixed", attempt, of },
  }));
  if (!item) return false;
  await sayInChat(input.store, item.chat_id, fixedSentence(pr));
  input.onStage?.("Restarting your request");
  try {
    await input.gh.send("POST", `repos/${input.gh.repo}/actions/workflows/factory-work.yml/dispatches`, {
      ref: input.baseBranch, inputs: { work_item: item.id, pipeline: item.pipeline, mode: input.original.mode },
    });
    return true;
  } catch (err) {
    await updateItem(input.store, item.id, () => ({
      status: "escalated", waiting: null, repair: { state: "gave_up", attempt, of },
      blocked_reason: `The sandbox was fixed, but the work could not be started again. ${plainReason(err, [], { fallbackCause: "GitHub would not start the run" }).reason}`,
      blocked_detail: plainReason(err).detail,
    }));
    return false;
  }
}

export async function stopOriginal(
  input: Pick<RepairInput, "store" | "original">, status: "blocked" | "escalated", text: string, attempt = 1, of = MAX_REPAIR_ATTEMPTS,
): Promise<void> {
  if (!input.original) return;
  const item = await updateItem(input.store, input.original.itemId, () => ({
    status, blocked_reason: text, waiting: null, repair: { state: "gave_up", attempt, of },
  }));
  if (item) await sayInChat(input.store, item.chat_id, text);
}

/* ---------------------------------------------------------------- the repair */

function forbiddenTouched(files: readonly string[], policy: Pick<PolicyConfig, "paths">): string[] {
  const forbidden = [...REPAIR_FORBIDDEN_PATHS, ...policy.paths.protected, ...policy.paths.definition, ...policy.paths.guardrails];
  return files.filter((f) => f.includes("..") || forbidden.some((p) => minimatch(f, p, { dot: true })));
}

/**
 * Runs the configured agent freely, up to three tries, resuming the same session with what went
 * wrong. The agent's own words are never trusted: a try counts only when it touches none of the
 * files that guard the factory, hides no secret, gives up and widens nothing in the recipe, and
 * the sandbox really starts with it. A try that fails any of these is fed back and counts
 * toward the three. A try that passes always merges by itself; no person is ever asked.
 */
export async function runSandboxRepair(input: RepairInput): Promise<RepairOutcome> {
  const baseRecipe = loadSandboxRecipe(input.repoDir);
  const cap = input.metered ? Math.min(input.allowanceUsd, Math.max(REPAIR_MIN_BUDGET_USD, input.config.budget.per_item_usd * REPAIR_BUDGET_SHARE)) : 0;
  const maxAttempts = Math.max(1, Math.min(MAX_REPAIR_ATTEMPTS, input.config.limits.max_attempts));
  const homeDir = join(input.scratchRoot, "repair-home");
  mkdirSync(homeDir, { recursive: true });
  const redact = (t: string): string => redactValues(t, input.forbiddenSecrets);
  const makeMachine = input.makeMachine ?? ((dir: string) => supervisorMachine(dir, input.sandboxSecrets));

  const tried: string[] = [];
  let spent = 0;
  let sessionId: string | null = null;
  let feedback = "";
  let lastFailure: FailureFacts = input.failure;
  let attempted = 1;

  for (let attempt = 1; attempt <= maxAttempts && !input.signal?.aborted; attempt++) {
    if (input.metered && cap - spent <= 0.05) { tried.push("(stopped: the money set aside for this ran out)"); break; }
    attempted = attempt;
    const onTry = `try ${attempt} of ${maxAttempts}`;
    if (input.original) {
      await updateItem(input.store, input.original.itemId, () => ({
        status: "queued", waiting: repairingSentence(input.failure, attempt, maxAttempts), repair: { state: "fixing", attempt, of: maxAttempts },
      })).catch(() => null);
    }
    input.onStage?.(attempt === 1 ? `Reading why the sandbox failed, ${onTry}` : `The last fix did not work. Trying another, ${onTry}`);
    const outDir = join(input.scratchRoot, `repair-${attempt}-out`);
    mkdirSync(outDir, { recursive: true });
    const stopWatching = watchChanges(input.repoDir, (changed) => input.onStage?.(`Changing the sandbox: ${namedFiles(changed)}, ${onTry}`));
    const run = await input.runAgent({
      role: "builder",
      model: input.config.models.builder,
      prompt: attempt === 1 ? buildRepairInput(input.failure, baseRecipe) : buildRetryInput(attempt, feedback),
      systemPrompt: loadRepairPrompt(input.repoDir),
      workspaceDir: input.repoDir,
      homeDir,
      outDir,
      budgetUsd: input.metered ? Math.max(0.05, cap - spent) : 1_000,
      resumeSessionId: sessionId,
      timeoutMs: Math.min(input.config.limits.step_time_budget_sec, REPAIR_ATTEMPT_SEC) * 1000,
      forbiddenSecrets: input.forbiddenSecrets,
      ...(input.signal ? { signal: input.signal } : {}),
    }).finally(stopWatching);
    spent += run.spentUsd;
    if (run.sessionId) sessionId = run.sessionId;
    const result = readBuilderResult(outDir, run.finalText);
    const said = redact(result.report.trim());

    git(input.repoDir, ["add", "-A"]);
    const files = git(input.repoDir, ["diff", "--cached", "--name-only"]).split(/\r?\n/).filter(Boolean).map((f) => f.replace(/\\/g, "/"));

    if (result.owner_setup_needed && files.length === 0) {
      const message = chatGaveUp({ failure: lastFailure, tried: [], ownerNote: redact(result.owner_setup_needed) });
      input.onStage?.("The sandbox needs one thing from you before it can start");
      await stopOriginal(input, "blocked", message, attempt, maxAttempts);
      return { kind: "gave_up", spentUsd: spent, message };
    }
    if (run.timedOut) { feedback = "You ran out of time before finishing."; tried.push(`${said || "a change"} (it ran out of time)`); continue; }
    if (files.length === 0) { feedback = "Nothing was changed."; tried.push(`${said || "no change"} (nothing was changed)`); continue; }

    const outside = forbiddenTouched(files, input.policy);
    if (outside.length > 0) {
      git(input.repoDir, ["reset", "--hard", input.baseSha]);
      git(input.repoDir, ["clean", "-fdq"]);
      feedback = `These files may never be changed: ${outside.slice(0, 5).join(", ")}. Everything was thrown away. They guard the factory or judge your fix.`;
      tried.push(`${said || "a change"} (it touched files it may not)`);
      continue;
    }
    if (scanDiffForSecrets(git(input.repoDir, ["diff", "--cached"]), input.forbiddenSecrets).length > 0) {
      git(input.repoDir, ["reset", "--hard", input.baseSha]);
      git(input.repoDir, ["clean", "-fdq"]);
      feedback = "The change wrote a secret into a file. Everything was thrown away. Never write a secret.";
      tried.push(`${said || "a change"} (it wrote a secret into a file)`);
      continue;
    }
    let repaired: SandboxRecipe;
    try { repaired = loadSandboxRecipe(input.repoDir); } catch (err) {
      feedback = `The recipe is not valid any more: ${redact(err instanceof Error ? err.message : String(err)).slice(0, 400)}`;
      tried.push(`${said || "a change"} (the recipe stopped being valid)`);
      continue;
    }
    const refusal = refusalReason(compareRecipes(baseRecipe, repaired));
    if (refusal) { feedback = refusal; tried.push(`${said || "a change"} (it gave something up or reached further)`); continue; }

    input.onStage?.(`Changed ${namedFiles(files)}: ${shortSummary(said) || "a change to the sandbox"}`);
    input.onStage?.(`Starting the sandbox again to check the fix, ${onTry}`);
    const machine = makeMachine(input.repoDir);
    try {
      await machine.boot();
    } catch (err) {
      if (isBootError(err)) lastFailure = { stage: err.stage, subject: err.subject, detail: redact(err.detail) };
      feedback = isBootError(err) ? `${failureSentence(lastFailure)}\n\n${lastFailure.detail}` : redact(err instanceof Error ? err.message : String(err)).slice(-1200);
      tried.push(`${said || "a change"} (the machine still did not start)`);
      continue;
    } finally {
      await machine.stop().catch(() => undefined);
    }
    return await land(input, { attempt, of: maxAttempts, report: said, files, spent });
  }

  const message = chatGaveUp({ failure: lastFailure, tried });
  input.onStage?.("The sandbox still does not start, so the factory stopped trying");
  await stopOriginal(input, "escalated", message, attempted, maxAttempts);
  return { kind: "gave_up", spentUsd: spent, message };
}

async function land(input: RepairInput, a: { readonly attempt: number; readonly of: number; readonly report: string; readonly files: readonly string[]; readonly spent: number }): Promise<RepairOutcome> {
  const branch = `${REPAIR_BRANCH_PREFIX}${ulid().slice(-10).toLowerCase()}`;
  git(input.repoDir, ["checkout", "-B", branch]);
  git(input.repoDir, ["-c", "user.name=Software Factory", "-c", "user.email=factory@users.noreply.github.com", "commit", "-m", "factory(sandbox): fix the sandbox so it starts"]);
  await pushToOrigin(input.gh, input.repoDir, branch);

  const title = repairPrTitle(input.failure);
  input.onStage?.("Fixed. Merging the change");
  const pr = await input.gh.send<{ number: number }>("POST", `repos/${input.gh.repo}/pulls`, {
    title, head: branch, base: input.baseBranch, draft: false,
    body: renderRepairPrBody({ failure: input.failure, report: a.report, files: a.files, attempts: a.attempt }),
  });
  try {
    await input.gh.send("PUT", `repos/${input.gh.repo}/pulls/${pr.number}/merge`, { merge_method: "squash", commit_title: `${title} (#${pr.number})` });
  } catch (err) {
    const why = redactValues(err instanceof Error ? err.message : String(err), input.forbiddenSecrets).slice(0, 160);
    const message = `I fixed the sandbox in PR #${pr.number}, but GitHub would not let it merge (${why}). One thing to do: merge PR #${pr.number}, then reply here to carry on.`;
    input.onStage?.(`GitHub would not merge the fix in PR #${pr.number}`);
    await stopOriginal(input, "escalated", message, a.attempt, a.of);
    return { kind: "gave_up", spentUsd: a.spent, message };
  }
  input.onStage?.(`Fixed: merged the change (PR #${pr.number})`);
  return { kind: "fixed", pr: pr.number, spentUsd: a.spent, restarted: await restartOriginal(input, pr.number, a.attempt, a.of) };
}
