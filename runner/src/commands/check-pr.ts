import { officialUpgradeFiles, type ChangedFile } from "./official-files.js";
import { readTrustedFactoryRepo } from "./schedule.js";
import { CLEAR_CHECK, type Pipeline, type WorkItemDoc } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import { BASELINES_PATH, baselineChanges } from "../guardrails/baseline.js";
import { checkDiffPolicy, loadGuardrails, runFormalGuardrails, runProseGuardrails, runStaticGuardrails } from "../guardrails/engine.js";
import { hasHarnessAuth, resolveHarness } from "../harness/index.js";
import { loadSandboxRecipe, parseSandboxSecretsEnv, SandboxSupervisor } from "../sandbox/supervisor.js";
import { FactoryStore, loadFactoryConfig, loadPolicyConfig } from "../state/store.js";
import { ulid } from "../lib/ids.js";
import { failureExcerpt } from "../lib/failure-excerpt.js";
import { dispatchOrQueue } from "../work/dispatch.js";

const KNOWN_PIPELINES: ReadonlySet<string> = new Set(["product_work", "gardening", "hardening", "definition", "conflict"]);

export async function runCheckPrPolicy(opts: { readonly gh: GitHub; readonly repoDir: string; readonly prNumber: number; readonly pipeline?: Pipeline }): Promise<{ readonly ok: boolean; readonly violations: readonly string[] }> {
  const policy = loadPolicyConfig(opts.repoDir);
  let pipeline = opts.pipeline;
  if (!pipeline) {
    try {
      const pr = await opts.gh.get<{ head?: { ref?: string } }>(`repos/${opts.gh.repo}/pulls/${opts.prNumber}`);
      const ref = pr.head?.ref ?? "";
      const match = /^factory\/([^/]+)\//.exec(ref);
      if (match?.[1] && KNOWN_PIPELINES.has(match[1])) {
        pipeline = match[1] as Pipeline;
      } else if (!ref.startsWith("factory/")) {
        return { ok: true, violations: [] };
      }
    } catch { /* fall back to default */ }
  }
  const files = await opts.gh.get<ChangedFile[]>(`repos/${opts.gh.repo}/pulls/${opts.prNumber}/files?per_page=100`, { paginate: true });
  // A factory upgrade edits protected files by design. Files that match what the factory ships are not someone's edit.
  let official: ReadonlySet<string> = new Set();
  const upstream = opts.pipeline ? null : readTrustedFactoryRepo(opts.repoDir);
  if (upstream) {
    try {
      const pull = await opts.gh.get<Parameters<typeof officialUpgradeFiles>[0]["pull"]>(`repos/${opts.gh.repo}/pulls/${opts.prNumber}`);
      official = await officialUpgradeFiles({ gh: opts.gh, upstream, pull, files });
    } catch (err) {
      process.stderr.write(`Could not compare with the official factory files, so the lock applies: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  // A rename changes two paths, the old one as much as the new one.
  const changed = files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]).filter((name) => !official.has(name));
  const which = pipeline ?? "product_work";
  // The old-violations file may be lowered by any work. Whether a change only lowers it is read from its contents.
  const base = await opts.gh.get<{ base?: { ref?: string }; head?: { sha?: string } }>(`repos/${opts.gh.repo}/pulls/${opts.prNumber}`).catch((): { base?: { ref?: string }; head?: { sha?: string } } => ({}));
  const readAt = (ref: string | undefined) => async (file: string): Promise<string | null> => {
    if (!ref) return null;
    const r = await opts.gh.get<{ content?: string; encoding?: string }>(`repos/${opts.gh.repo}/contents/${file.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref)}`).catch(() => null);
    return r?.content ? Buffer.from(r.content, r.encoding === "base64" ? "base64" : "utf8").toString("utf8") : null;
  };
  const moves = changed.includes(BASELINES_PATH) ? await baselineChanges(changed, readAt(base.base?.ref), readAt(base.head?.sha)) : undefined;
  const first = checkDiffPolicy(changed, which, policy, moves);
  if (first.ok) return first;
  // Work built on another pull request is compared with that pull request's branch, which can be behind the default
  // branch. A protected file that is exactly what the default branch already has is not this work's edit: merging it
  // changes nothing there. Only files the lock stopped are looked up, so the common case costs no extra requests.
  const stopped = changed.filter((name) => !checkDiffPolicy([name], which, policy, moves).ok);
  const sameAsDefault = await filesSameAsDefaultBranch(opts.gh, opts.prNumber, files, stopped);
  return checkDiffPolicy(changed.filter((name) => !sameAsDefault.has(name)), which, policy, moves);
}

async function filesSameAsDefaultBranch(gh: GitHub, prNumber: number, files: ChangedFile[], names: readonly string[]): Promise<ReadonlySet<string>> {
  const same = new Set<string>();
  try {
    const pull = await gh.get<{ base?: { repo?: { default_branch?: string } } }>(`repos/${gh.repo}/pulls/${prNumber}`);
    const def = pull.base?.repo?.default_branch;
    if (!def) return same;
    for (const name of names) {
      const file = files.find((f) => f.filename === name);
      if (!file) continue; // a rename's old path: the lock applies
      const onDefault = await gh.get<{ sha?: string }>(`repos/${gh.repo}/contents/${name.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(def)}`).then((r) => r.sha ?? null, () => null);
      if (file.status === "removed" ? onDefault === null : onDefault !== null && onDefault === file.sha) same.add(name);
    }
  } catch { /* the lock applies */ }
  return same;
}

export async function runCheckPrClear(opts: { readonly gh: GitHub; readonly repoDir: string; readonly prNumber: number; readonly headSha: string; readonly anthropicApiKey?: string }): Promise<{ readonly ok: boolean; readonly fastPath: boolean; readonly summary: string }> {
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  // Work that waits for a usage limit to reset is half done on purpose: it is neither cleared nor failed.
  const waiting = state.open_items.find((i) => i.pr === opts.prNumber && i.status === "queued" && i.paused !== undefined);
  if (waiting?.paused) {
    const summary = `${waiting.paused.reason_plain} The checks run when the work is done.`;
    await postClearCheck(opts.gh, opts.headSha, true, summary, "neutral");
    return { ok: true, fastPath: false, summary };
  }
  const matchedRun = state.recent_runs.find((r) => r.pr === opts.prNumber && r.outcome === "passed");
  if (matchedRun) {
    const fullRun = await store.readRun(matchedRun.id);
    if (fullRun && fullRun.head_sha === opts.headSha && fullRun.outcome === "passed") {
      await postClearCheck(opts.gh, opts.headSha, true, `Verified by Factory run ${fullRun.id}`);
      return { ok: true, fastPath: true, summary: `Fast-path clear: SHA ${opts.headSha.slice(0, 7)} verified by ${fullRun.id}.` };
    }
  }
  const files = await opts.gh.get<Array<{ filename: string }>>(`repos/${opts.gh.repo}/pulls/${opts.prNumber}/files?per_page=100`);
  const changed = files.map((f) => f.filename);
  const supervisor = new SandboxSupervisor(opts.repoDir, loadSandboxRecipe(opts.repoDir), parseSandboxSecretsEnv(process.env["FACTORY_SANDBOX_ENV"]));
  const guardrails = loadGuardrails(opts.repoDir);
  try {
    await supervisor.runSetup();
    await supervisor.startServices();
    const checks = await supervisor.runChecks(opts.repoDir);
    const staticRes = await runStaticGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
    const formalRes = await runFormalGuardrails(opts.repoDir, changed, guardrails, supervisor.sandboxEnv, supervisor.secrets);
    let proseOk = true;
    const proseFailures: string[] = [];
    const cfg = loadFactoryConfig(opts.repoDir);
    const harness = resolveHarness(cfg, process.env, opts.anthropicApiKey);
    if (hasHarnessAuth(harness)) {
      const proseRes = await runProseGuardrails({ repoDir: opts.repoDir, changedFiles: changed, list: guardrails, harness, model: cfg.models.prose });
      proseOk = proseRes.ok;
      for (const f of proseRes.failures) proseFailures.push(`Prose guardrail \`${f.id}\`: ${f.detail}`);
    }
    const ok = checks.ok && staticRes.ok && formalRes.ok && proseOk;
    const reasons: string[] = [];
    for (const r of checks.results.filter((x) => x.result.code !== 0)) {
      reasons.push(`Check \`${r.check.name}\` failed:\n\`\`\`\n${failureExcerpt(r.result, 1800)}\n\`\`\``);
    }
    for (const f of [...staticRes.failures, ...formalRes.failures]) {
      reasons.push(`Guardrail \`${f.id}\` (${f.title}): ${f.detail.slice(0, 400)}`);
    }
    reasons.push(...proseFailures);
    const lockIn = staticRes.lowerable.length > 0 ? ` Old violations were cleared for ${staticRes.lowerable.map((r) => `\`${r}\``).join(", ")}. Run \`./.factory/bin/bsf baseline --lower\` to lock the gain in.` : "";
    const summary = ok ? `All of the factory's checks passed.${lockIn}` : reasons.join("\n\n") || "One or more factory checks failed.";
    await postClearCheck(opts.gh, opts.headSha, ok, summary);
    return { ok, fastPath: false, summary };
  } finally {
    await supervisor.stopAll();
  }
}

async function postClearCheck(gh: GitHub, headSha: string, ok: boolean, summary: string, forced?: "neutral"): Promise<void> {
  try {
    await gh.send("POST", `repos/${gh.repo}/check-runs`, {
      name: CLEAR_CHECK, head_sha: headSha, status: "completed", conclusion: forced ?? (ok ? "success" : "failure"),
      completed_at: new Date().toISOString(),
      output: { title: forced === "neutral" ? "Waiting for a usage limit to reset" : ok ? "Factory-Clear passed" : "Factory-Clear failed", summary },
    });
  } catch { /* ignore */ }
}

export async function handlePrReviewRevision(opts: {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly prNumber: number;
  readonly reviewer: string;
  /** The reviewer's relationship to the repository, as GitHub reports it (OWNER, MEMBER, COLLABORATOR, NONE...). */
  readonly association: string;
  readonly reviewBody: string;
  readonly defaultBranch: string;
}): Promise<{ readonly dispatched: boolean; readonly reason: string }> {
  // A rebuild costs money, so only the people the policy trusts can ask for one.
  const trusted: readonly string[] = loadPolicyConfig(opts.repoDir).trust.associations;
  if (!trusted.includes(opts.association)) {
    return { dispatched: false, reason: `${opts.reviewer} is not one of the people this factory takes requests from, so the review did not start a rebuild.` };
  }
  const config = loadFactoryConfig(opts.repoDir);
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const item = state.open_items.find((i) => i.pr === opts.prNumber);
  if (!item) return { dispatched: false, reason: "PR is not a Factory work item." };
  const rebuilds = item.revisions ?? 0;
  if (rebuilds >= config.limits.max_revisions) {
    return { dispatched: false, reason: `This request has already been rebuilt ${rebuilds} time${rebuilds === 1 ? "" : "s"} after review, which is the limit. A person needs to take it from here.` };
  }
  await store.data.updateAll(async () => {
    const cur = await store.data.readJson<{ records?: Array<Record<string, unknown>>; last_hardened_at?: string }>("hooks/said.json");
    const nextSaid = {
      ...(cur?.last_hardened_at ? { last_hardened_at: cur.last_hardened_at } : {}),
      records: [...(cur?.records ?? []), { at: new Date().toISOString(), by: opts.reviewer, kind: "pr_review", pr: opts.prNumber, text: opts.reviewBody.slice(0, 2000) }].slice(-200),
    };
    const nextFeedback = {
      pr: opts.prNumber,
      reviewer: opts.reviewer,
      feedback: opts.reviewBody.slice(0, 8000),
      at: new Date().toISOString(),
    };
    return {
      changes: [
        { path: "hooks/said.json", content: `${JSON.stringify(nextSaid, null, 2)}\n` },
        { path: `feedback/${item.id}.json`, content: `${JSON.stringify(nextFeedback, null, 2)}\n` },
      ],
      result: undefined,
    };
  }, `hooks: record PR #${opts.prNumber} review`);
  const counted: WorkItemDoc = { ...item, revisions: rebuilds + 1, updated_at: new Date().toISOString() };
  await store.saveWorkAndRun(counted);
  const where = await dispatchOrQueue({ gh: opts.gh, store, config, item: counted, ref: opts.defaultBranch, mode: "pr-revision" });
  return where === "started"
    ? { dispatched: true, reason: `Dispatched pr-revision for ${item.id} (PR #${opts.prNumber}).` }
    : { dispatched: true, reason: `Queued pr-revision for ${item.id} (PR #${opts.prNumber}) until a run slot is free.` };
}

interface SuiteRun { readonly name?: string | null; readonly path?: string; readonly conclusion?: string | null }

/** A name the factory gives its own checks and workflows: its workflow files, its live check, its clear check, its policy job. */
export function isFactoryCheckName(name: string | null | undefined): boolean {
  return /^(factory([-/_ ]|$)|software[- ]factory|policy$)/i.test((name ?? "").trim());
}

/**
 * The failing check or workflow of a check suite that the factory should try to repair, or null when there is none to repair.
 *
 * A suite can be owned by GitHub Actions (each workflow run in it has its own name and file path) or by an app that posts
 * checks itself, and the factory's own app is one of those: its live check, its clear check and its policy job are suites
 * of that kind. Nothing the factory itself posts or runs is ever repaired, because a failed factory check is the factory
 * telling someone something, not a bug in the repository. The suite's owner name says nothing about what failed, so it is never
 * used as the name of the failing check: a suite where nothing explains the failure creates no work.
 */
export async function failingWorkflowName(gh: GitHub, suiteId: number | undefined, fallback: string): Promise<string | null> {
  if (suiteId === undefined || !Number.isInteger(suiteId) || suiteId <= 0) return isFactoryCheckName(fallback) ? null : fallback;
  const isFactoryRun = (r: SuiteRun): boolean => /(^|\/)factory-[^/]*$/i.test(r.path ?? "") || isFactoryCheckName(r.name);
  const isFailure = (r: SuiteRun): boolean => r.conclusion === "failure" || r.conclusion === "timed_out";
  let runs: readonly SuiteRun[] = [];
  let checks: readonly SuiteRun[] = [];
  try { runs = (await gh.get<{ workflow_runs?: SuiteRun[] }>(`repos/${gh.repo}/actions/runs?check_suite_id=${suiteId}&per_page=30`)).workflow_runs ?? []; } catch { /* fall through to the checks */ }
  try { checks = (await gh.get<{ check_runs?: SuiteRun[] }>(`repos/${gh.repo}/check-suites/${suiteId}/check-runs?per_page=100`)).check_runs ?? []; } catch { /* fall through */ }
  const theirs = [
    ...runs.filter((r) => isFailure(r) && !isFactoryRun(r)).map((r) => r.name || (r.path ?? "").split("/").pop() || ""),
    // Checks inside a workflow run are covered by the run; a suite with no workflow run is a suite of checks an app posted.
    ...(runs.length === 0 ? checks.filter((r) => isFailure(r) && !isFactoryRun(r)).map((r) => r.name ?? "") : []),
  ].filter((n) => n !== "");
  return theirs.length > 0 ? [...new Set(theirs)].join(", ") : null;
}

export async function handleMainlineCiFailure(opts: { readonly gh: GitHub; readonly repoDir: string; readonly suiteName: string; readonly suiteId?: number; readonly headSha: string; readonly defaultBranch: string }): Promise<{ readonly created: boolean; readonly workItemId?: string }> {
  const workflow = await failingWorkflowName(opts.gh, opts.suiteId, opts.suiteName);
  if (workflow === null) return { created: false };
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const title = `Fix failing CI check: ${workflow}`;
  if (state.open_items.some((i) => i.title === title && i.status !== "merged" && i.status !== "dropped")) return { created: false };
  const now = new Date().toISOString();
  const id = `wi_${ulid()}`;
  const item: WorkItemDoc = {
    schema: "work-item/2", id, pipeline: "product_work", status: "queued", title, issue: null, pr: null, branch: null,
    spec_markdown: `Mainline CI workflow **${workflow}** failed on commit \`${opts.headSha}\`. Diagnose and fix the root cause.`,
    spec_version: 1, agreed_at: now, attempts: 0, spent_usd: 0, blocked_reason: null, waiting: null, created_at: now, updated_at: now,
  };
  await store.saveWorkAndRun(item);
  await dispatchOrQueue({ gh: opts.gh, store, config: loadFactoryConfig(opts.repoDir), item, ref: opts.defaultBranch, mode: "standard" });
  return { created: true, workItemId: id };
}

interface PullFacts { state?: string; merged?: boolean; mergeable?: boolean | null; mergeable_state?: string; head?: { ref?: string }; base?: { ref?: string } }

/**
 * A pull request, read again a few times while GitHub is still working out whether it merges
 * cleanly. GitHub answers `mergeable: null` until it has done that sum, and a push is exactly when
 * it starts over, so the first read after a push is the one most likely to say nothing. Waiting a
 * few seconds is bounded: after that the answer stays "unknown" and the pull request is left alone.
 */
export async function readPullSettled(gh: GitHub, number: number, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 5): Promise<PullFacts> {
  let pr = await gh.get<PullFacts>(`repos/${gh.repo}/pulls/${number}`);
  for (let i = 1; i < tries && pr.merged !== true && pr.state !== "closed" && (pr.mergeable === null || pr.mergeable === undefined); i++) {
    await sleep(2000 * i);
    pr = await gh.get<PullFacts>(`repos/${gh.repo}/pulls/${number}`);
  }
  return pr;
}

export async function handleMainlinePush(opts: {
  readonly gh: GitHub;
  readonly repoDir: string;
  readonly defaultBranch: string;
  readonly sleep?: (ms: number) => Promise<void>;
}): Promise<{ readonly syncedMerged: readonly number[]; readonly conflictDispatched: readonly number[] }> {
  const store = new FactoryStore(opts.gh);
  const state = await store.readState();
  const openWithPr = state.open_items.filter((i) => i.pr !== null && i.status !== "merged" && i.status !== "dropped");

  const syncedMerged: number[] = [];
  const conflictDispatched: number[] = [];
  const now = new Date().toISOString();

  for (const item of openWithPr) {
    const prNum = item.pr!;
    let pr: PullFacts;
    try {
      pr = await readPullSettled(opts.gh, prNum, opts.sleep);
    } catch {
      continue;
    }

    if (pr.merged === true || pr.state === "closed") {
      await store.saveWorkAndRun({
        ...item,
        status: pr.merged ? "merged" : "dropped",
        updated_at: now,
      });
      if (pr.merged) syncedMerged.push(prNum);
      continue;
    }

    // Built on another pull request that has merged or closed since: GitHub moves it to the default branch only when
    // it deletes the merged branch, so this makes sure it happens either way.
    const base = pr.base?.ref;
    if (base !== undefined && base !== opts.defaultBranch) {
      const parent = await opts.gh.get<Array<{ merged_at?: string | null; state?: string }>>(`repos/${opts.gh.repo}/pulls?state=all&head=${encodeURIComponent(`${opts.gh.repo.split("/")[0]}:${base}`)}&per_page=1`).catch(() => []);
      const gone = Array.isArray(parent) && parent[0] !== undefined && (parent[0].merged_at != null || parent[0].state === "closed");
      if (gone) {
        await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${prNum}`, { base: opts.defaultBranch }).catch(() => undefined);
        continue;
      }
    }

    const isDirty = pr.mergeable === false || pr.mergeable_state === "dirty";
    if (!isDirty) continue;

    // Skip if a conflict resolution run is already queued/running for this PR
    const conflictTitle = `Resolve merge conflicts on PR #${prNum}: ${item.title}`;
    const alreadyQueued = state.open_items.some(
      (x) => x.pipeline === "conflict" && x.pr === prNum && (x.status === "queued" || x.status === "running"),
    );
    if (alreadyQueued) continue;

    const id = `wi_${ulid()}`;
    const conflictItem: WorkItemDoc = {
      schema: "work-item/2",
      id,
      pipeline: "conflict",
      status: "queued",
      title: conflictTitle,
      ...(item.chat_id ? { chat_id: item.chat_id } : {}),
      issue: item.issue,
      pr: prNum,
      branch: pr.head?.ref ?? item.branch,
      spec_markdown: [
        `PR #${prNum} (\`${pr.head?.ref ?? item.branch ?? ""}\`) now has merge conflicts with \`${opts.defaultBranch}\`.`,
        `Merge \`origin/${opts.defaultBranch}\` into the PR branch, resolve all conflicts cleanly without losing either side's intent, and verify everything passes.`,
        "",
        "## Original Spec",
        item.spec_markdown,
      ].join("\n"),
      spec_version: 1,
      agreed_at: now,
      attempts: 0,
      spent_usd: 0,
      blocked_reason: null,
      waiting: null,
      created_at: now,
      updated_at: now,
    };
    await store.saveWorkAndRun(conflictItem);
    await dispatchOrQueue({ gh: opts.gh, store, config: loadFactoryConfig(opts.repoDir), item: conflictItem, ref: opts.defaultBranch, mode: "standard" });
    conflictDispatched.push(prNum);
  }

  return { syncedMerged, conflictDispatched };
}
