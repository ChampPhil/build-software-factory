import { effectiveAssociation } from "../lib/github.js";
import { GitHub, type PullFile, type ReviewResponse } from "../lib/github.js";
import { loadPolicy, type Loader } from "../lib/config.js";
import { FactoryStore } from "../lib/store.js";
import { detectEnforcement } from "../lib/enforcement.js";
import { parse as parseYaml } from "yaml";
import { isSetupChange } from "./gates.js";
import { prKind } from "../lib/pr-kind.js";
import type { SandboxManifest, StaticCheck } from "./sandbox.js";
import { withDeclaredConfigs } from "./gates-run.js";
import { runPolicy, type PolicyResult } from "./policy.js";
import { FACTORY_YAML, GARDEN_WORKFLOW, SETTINGS_LABEL, diffSettings, onlyCronLineChanged, sandboxSettings } from "../lib/settings.js";
import type { Association, Pipeline, PullRequestFacts } from "../lib/types.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * Wires `bsf policy` to GitHub: gather the PR's facts, run the check, report
 * it as a check run.
 *
 * It reads the changed-file list, the reviews and the labels. It never checks
 * out or runs the PR's code, and `policy.yaml` comes from the default branch,
 * so nothing inside the PR can change the verdict.
 */

export interface PolicyRunOptions {
  readonly gh: GitHub;
  readonly loader: Loader;
  readonly pr: number;
  readonly checkName: string;
  /** App logins whose approvals never count and whose rejections are gate signals. */
  readonly appLogins: readonly string[];
  readonly report: boolean;
}

const PIPELINE_LABELS: Readonly<Record<string, Pipeline>> = {
  "factory:product-work": "product_work",
  "factory:gardening": "gardening",
  "factory:hardening": "hardening",
  "factory:definition": "definition",
  "factory:conflict": "conflict",
};

/** A factory PR says which pipeline it belongs to with a label. */
export function pipelineFromLabels(labels: readonly string[]): Pipeline | undefined {
  for (const l of labels) {
    const p = PIPELINE_LABELS[l];
    if (p !== undefined) return p;
  }
  return undefined;
}

export async function gatherPullFacts(
  gh: GitHub,
  prNumber: number,
  trusted: readonly string[] = ["OWNER", "MEMBER", "COLLABORATOR"],
): Promise<PullRequestFacts> {
  const [pr, files, reviews] = await Promise.all([
    gh.pull(prNumber),
    gh.pullFiles(prNumber),
    gh.pullReviews(prNumber),
  ]);

  const labels = pr.labels.map((l) => l.name);
  const headRepo = pr.head.repo?.full_name ?? null;
  const baseRepo = pr.base.repo.full_name;

  // head.repo is null when the head repository has been deleted, which only
  // happens to forks — a same-repo PR's head repo is the repo itself and is
  // never null. So a null head repo is treated as a fork. Reading it as
  // same-repo would be the one direction that matters: it would let a PR that
  // came from outside past the fork check.
  const fromFork = headRepo === null || headRepo !== baseRepo;

  const facts: PullRequestFacts = {
    number: pr.number,
    head_sha: pr.head.sha,
    base_ref: pr.base.ref,
    author: pr.user.login,
    author_association: pr.author_association as Association,
    from_fork: fromFork,
    labels,
    changed_files: changedPaths(files),
    reviews: await trustedReviews(gh, reviews, trusted, { pr: pr.number, headSha: pr.head.sha, base: pr.base.ref }),
    draft: pr.draft,
    body: pr.body ?? null,
  };

  const pipeline = (await pipelineFromLedger(gh, pr.number)) ?? pipelineFromLabels(labels);
  const withPipeline = pipeline === undefined ? facts : { ...facts, pipeline };
  const settings_edit = await settingsEdit(gh, pr, files, labels, fromFork, trusted);
  const withSettings = settings_edit === undefined ? withPipeline : { ...withPipeline, settings_edit };
  const solo_setup_edit = await soloSetupEdit(gh, pr, fromFork, trusted);
  return solo_setup_edit === undefined ? withSettings : { ...withSettings, solo_setup_edit };
}

/**
 * Facts for a first-time local-first `factory/setup` PR before the sandbox
 * manifest exists on the default branch. Returns undefined for forks, any other
 * branch, or once setup has already landed on the default branch.
 *
 * @param gh - Authenticated GitHub client for the target repository.
 * @param pr - Pull request payload from GitHub.
 * @param fromFork - True when the PR head comes from a fork.
 * @param trusted - Trusted author associations from `policy.yaml`.
 * @returns Author trust facts for the initial setup PR, or undefined.
 */
async function soloSetupEdit(
  gh: GitHub,
  pr: Awaited<ReturnType<GitHub["pull"]>>,
  fromFork: boolean,
  trusted: readonly string[],
): Promise<PullRequestFacts["solo_setup_edit"] | undefined> {
  if (fromFork || pr.head.ref !== "factory/setup") return undefined;
  const finished = await gh.setupFinished().catch(() => true);
  if (finished) return undefined;
  return {
    author_association: (await effectiveAssociation(gh, pr.user.login, pr.author_association, trusted)) as Association,
    author_has_write: await hasWriteAccess(gh, pr.user.login),
    author_is_bot: pr.user.type === "Bot" || /\[bot\]$/.test(pr.user.login),
  };
}

/** GitHub calls a read-only invitee a COLLABORATOR, so the permission itself is read. A failed read is no. */
async function hasWriteAccess(gh: GitHub, login: string): Promise<boolean> {
  try {
    const r = await gh.get<{ permission?: string; role_name?: string }>(
      `repos/${gh.repo}/collaborators/${encodeURIComponent(login)}/permission`,
    );
    return ["admin", "maintain", "write"].includes(r.role_name ?? r.permission ?? "none");
  } catch {
    return false;
  }
}

/**
 * What a settings PR did, read as data: the two versions of the settings file
 * and the garden workflow's diff. Nothing from the PR is run, and a read that
 * fails leaves the PR without the approval, never with it.
 */
async function settingsEdit(
  gh: GitHub,
  pr: Awaited<ReturnType<GitHub["pull"]>>,
  files: readonly PullFile[],
  labels: readonly string[],
  fromFork: boolean,
  trusted: readonly string[],
): Promise<PullRequestFacts["settings_edit"] | undefined> {
  if (fromFork || !labels.includes(SETTINGS_LABEL)) return undefined;
  if (!files.some((f) => f.filename === FACTORY_YAML)) return undefined;
  const [base, head] = await Promise.all([
    gh.fileAtRef(FACTORY_YAML, pr.base.sha ?? pr.base.ref),
    gh.fileAtRef(FACTORY_YAML, pr.head.sha),
  ]);
  if (base === null || head === null) return undefined;
  const diff = diffSettings(base, head);
  const garden = files.find((f) => f.filename === GARDEN_WORKFLOW);
  return {
    ...diff,
    author_association: (await effectiveAssociation(gh, pr.user.login, pr.author_association, trusted)) as Association,
    author_has_write: await hasWriteAccess(gh, pr.user.login),
    author_is_bot: pr.user.type === "Bot" || /\[bot\]$/.test(pr.user.login),
    workflow_ok: garden === undefined || (garden.status === "modified" && onlyCronLineChanged(garden.patch)),
  };
}

/**
 * The pipeline a factory PR belongs to is the pipeline of the work item it was
 * built for, as the data ref records it. That record is the factory's own; a
 * label is not, since anyone who can triage can add one.
 */
export async function pipelineFromLedger(gh: GitHub, pr: number): Promise<Pipeline | undefined> {
  try {
    const ledger = await new FactoryStore(gh).ledger(new Date().toISOString());
    const queued = ledger.merge_queue.find((q) => q.pr === pr);
    const item = ledger.open.find((o) => o.pr === pr);
    return (queued?.pipeline ?? item?.pipeline) as Pipeline | undefined;
  } catch {
    return undefined;
  }
}

/**
 * A rename touches both paths, so both are checked. Otherwise moving a
 * protected file out of the way would pass while moving one in would not.
 */
function changedPaths(files: readonly PullFile[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    out.add(f.filename);
    if (f.previous_filename !== undefined) out.add(f.previous_filename);
  }
  return [...out];
}

/**
 * GitHub's review response, as the policy's `Review` shape.
 *
 * Exported so the merge queue uses this and not its own mapping. It had one,
 * and it set `commit_id` and `author_is_bot` where the type wants `commit_sha`
 * and `is_app` — which silently disabled the "an approval does not carry to a
 * later commit" check in the one place that decides whether to merge.
 */
/** Reviews with each reviewer's association corrected from their real permission (see effectiveAssociation). */
export async function trustedReviews(
  gh: GitHub,
  reviews: readonly ReviewResponse[],
  trusted: readonly string[],
  carry?: { readonly pr: number; readonly headSha: string; readonly base: string },
): Promise<PullRequestFacts["reviews"]> {
  const own = await Promise.all(
    reviews.map(async (r) => {
      const base = toReview(r);
      return { ...base, author_association: (await effectiveAssociation(gh, base.author, base.author_association, trusted)) as Association };
    }),
  );
  if (carry === undefined) return own;
  const carried = await carriedApprovals(gh, carry, trusted).catch(ifBroken("the approvals carried over from the earlier pull request", [], "None is counted."));
  return [...own, ...carried];
}

/* ------------------------------------------------------- carried approvals */

interface ComparedFile {
  readonly filename: string;
  readonly patch?: string;
}

/** The added and removed lines of each file's patch, ignoring context and line numbers. */
export function changedLinesOf(files: readonly ComparedFile[]): Map<string, { added: string[]; removed: string[] } | null> {
  const out = new Map<string, { added: string[]; removed: string[] } | null>();
  for (const f of files) {
    if (f.patch === undefined) {
      // GitHub leaves out a patch it considers too large or binary: nothing
      // can be compared, so nothing carries.
      out.set(f.filename, null);
      continue;
    }
    const added: string[] = [];
    const removed: string[] = [];
    for (const l of f.patch.split("\n")) {
      if (l.startsWith("+")) added.push(l.slice(1).trimEnd());
      else if (l.startsWith("-")) removed.push(l.slice(1).trimEnd());
    }
    out.set(f.filename, { added, removed });
  }
  return out;
}

/**
 * Whether a rebuilt change is the one a person approved: the same files, each
 * adding exactly the lines the approved change added, and removing only lines
 * it removed. A rebuild that drops something main added since, or adds
 * anything new, is a different change and needs its own approval.
 */
export function sameChange(approved: readonly ComparedFile[], current: readonly ComparedFile[]): { same: boolean; why: string } {
  const a = changedLinesOf(approved);
  const c = changedLinesOf(current);
  const names = (m: Map<string, unknown>) => [...m.keys()].sort().join("\n");
  if (names(a) !== names(c)) return { same: false, why: "it changes a different set of files" };
  for (const [file, cur] of c) {
    const was = a.get(file);
    if (cur === null || was === null || was === undefined) return { same: false, why: `${file} cannot be compared` };
    if (cur.added.join("\n") !== was.added.join("\n")) return { same: false, why: `${file} adds different lines` };
    const allowed = new Map<string, number>();
    for (const l of was.removed) allowed.set(l, (allowed.get(l) ?? 0) + 1);
    for (const l of cur.removed) {
      const n = allowed.get(l) ?? 0;
      if (n === 0) return { same: false, why: `${file} removes a line the approved change did not` };
      allowed.set(l, n - 1);
    }
  }
  return { same: true, why: "the same lines are added and nothing new is removed" };
}

async function carriedApprovals(
  gh: GitHub,
  carry: { readonly pr: number; readonly headSha: string; readonly base: string },
  trusted: readonly string[],
): Promise<PullRequestFacts["reviews"]> {
  const ledger = await new FactoryStore(gh).ledger(new Date().toISOString());
  const open = ledger.open.find((o) => o.pr === carry.pr);
  if (open === undefined) return [];
  const item = await new FactoryStore(gh).get<{ previous_prs?: number[] }>(`work-items/${open.work_item}.json`, "work-item");
  const previous = item?.previous_prs ?? [];
  if (previous.length === 0) return [];
  const current = await gh.get<{ files?: ComparedFile[] }>(`repos/${gh.repo}/compare/${carry.base}...${carry.headSha}`);
  const out: PullRequestFacts["reviews"][number][] = [];
  for (const prev of previous) {
    const reviews = await gh.pullReviews(prev);
    for (const r of reviews) {
      if (r.state !== "APPROVED" || r.commit_id === undefined) continue;
      const review = toReview(r);
      const association = (await effectiveAssociation(gh, review.author, review.author_association, trusted)) as Association;
      const approved = await gh.get<{ files?: ComparedFile[] }>(`repos/${gh.repo}/compare/${carry.base}...${r.commit_id}`);
      if (!sameChange(approved.files ?? [], current.files ?? []).same) continue;
      out.push({ ...review, author_association: association, commit_sha: carry.headSha });
    }
  }
  return out;
}

export function toReview(r: ReviewResponse): PullRequestFacts["reviews"][number] {
  const isApp = r.user?.type === "Bot" || /\[bot\]$/.test(r.user?.login ?? "");
  const state = r.state as "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED";
  return {
    author: r.user?.login ?? "unknown",
    author_association: r.author_association as Association,
    state,
    submitted_at: r.submitted_at,
    ...(r.commit_id === undefined ? {} : { commit_sha: r.commit_id }),
    is_app: isApp,
  };
}

/** The static checks the sandbox record on the default branch declares; none when it has no record. */
async function declaredChecksOnDefault(gh: PolicyRunOptions["gh"]): Promise<readonly StaticCheck[]> {
  const raw = await gh.fileAtRef(".factory/sandbox/manifest.json", await gh.defaultBranch()).catch(ifBroken("the sandbox record on the default branch", null, "No declared check's config files are guarded this time; the guardrail paths in the policy still are."));
  if (raw === null || raw === undefined) return [];
  try {
    const m = JSON.parse(raw) as { static_checks?: readonly StaticCheck[] };
    return Array.isArray(m.static_checks) ? (m.static_checks as readonly StaticCheck[]) : [];
  } catch {
    return [];
  }
}

export async function runPolicyCommand(opts: PolicyRunOptions): Promise<PolicyResult> {
  // policy.yaml comes from the default branch, whatever the PR says.
  // The files each declared check reads as its config are guarded too, so no
  // tool's files have to be named in the policy template.
  const loaded = await loadPolicy(opts.loader);
  const declared = await declaredChecksOnDefault(opts.gh);
  const policy = withDeclaredConfigs(loaded, declared);
  const pr = await gatherPullFacts(opts.gh, opts.pr, policy.trust.associations);

  const settings = sandboxSettings(await opts.gh.fileAtRef(FACTORY_YAML, await opts.gh.defaultBranch()).catch(ifBroken("the factory's settings on the default branch", null, "The default settings are used.")));
  const amendment = await amendmentBlockers(opts.gh, opts.pr, settings.amendmentsAutoMerge ? (policy.sandbox_repairs ?? "automatic") : "reviewed", settings);
  const result = amendment === null ? runPolicy({ policy, pr, appLogins: opts.appLogins }) : amendmentPolicyResult(amendment);

  if (opts.report) {
    const report = policyCheckReport(result, await checksCanBeRequired(opts.gh));
    await opts.gh.reportCheck({
      name: opts.checkName,
      headSha: pr.head_sha,
      conclusion: report.conclusion,
      title: report.title,
      summary: report.summary,
    });
  }
  return result;
}

/**
 * Whether this repository can make a check required.
 *
 * A private repository on the free plan cannot. There the policy check used
 * to stay yellow forever ("awaiting approval") even though GitHub would never
 * block a merge on it, and setup waited on that yellow. "off" from enforcement
 * detection means the check should finish. Any error keeps the yellow: a
 * required check must not be completed as optional because a read failed.
 *
 * gh: the repository the pull request is in.
 */
async function checksCanBeRequired(gh: GitHub): Promise<boolean> {
  try {
    const branch = await gh.defaultBranch();
    // Setup decides this once and records it in the factory definition. That record is
    // what the rest of the factory reads (the dashboard, the merge queue), so
    // it is what this check reads too: detecting it again here answered "on"
    // for an audit-only repository whose protection read failed some other
    // way, and an amendment sat "Awaiting your approval" for good.
    const recorded = recordedEnforcement(await gh.fileAtRef(FACTORY_YAML, branch).catch(ifBroken("the factory's recorded enforcement setting", null, "It is detected from the branch instead.")));
    if (recorded !== null) return recorded === "on";
    return (await detectEnforcement(gh, branch)) === "on";
  } catch {
    return true;
  }
}

/**
 * `enforcement.branch_protection` as setup recorded it in the factory definition, or
 * null when it says `auto` or nothing (not decided yet).
 *
 * yaml: factory.yaml's text, or null when there is none.
 */
export function recordedEnforcement(yaml: string | null): "on" | "off" | null {
  if (yaml === null) return null;
  try {
    const doc = parseYaml(yaml) as { enforcement?: { branch_protection?: unknown } } | null;
    const v = doc?.enforcement?.branch_protection;
    return v === "on" || v === "off" ? v : null;
  } catch {
    return null;
  }
}

/**
 * The policy verdict on an amendment of the factory's sandbox.
 *
 * An amendment is judged by the landing rules (`landBlockers`), the same ones
 * `bsf sandbox land` applies before it merges one. The generic protected-path
 * rule used to judge it instead, so every amendment waited for an approval
 * even when the landing rules would have merged it, and under branch
 * protection the merge they attempted was refused. Now one rule decides:
 * nothing blocks it, the check passes; something does, a person is asked,
 * and told exactly what.
 *
 * blockers: what `landBlockers` found; empty when the amendment cannot widen the sandbox.
 */
export function amendmentPolicyResult(blockers: readonly string[]): PolicyResult {
  if (blockers.length === 0) {
    return { conclusion: "success", notes: ["A sandbox amendment that cannot widen what an agent may reach, by the same rules that let it merge itself."] };
  }
  return {
    conclusion: "failure",
    failures: [{ kind: "protected_path", files: [".factory/sandbox/manifest.json"], message: `This sandbox amendment waits for a person: ${blockers.join("; ")}.` }],
    notes: blockers.map((b) => `Waiting for a person because ${b}.`),
  };
}

/**
 * The check run to post for a policy verdict.
 *
 * Purpose:
 *   A pass is green. A wrong pull request is red. A pull request that only
 *   needs a trusted person's approval stays yellow where checks can be
 *   required, because that yellow is what branch protection waits on.
 *   Where checks cannot be required, that same pull request finishes as
 *   neutral. The words say it is not required here, so a setup run does not
 *   sit on a yellow check that will never turn green by itself.
 *
 * result: the policy verdict for this pull request.
 * checksRequired: true when this repository can require status checks.
 */
export function policyCheckReport(
  result: PolicyResult,
  checksRequired: boolean,
): { readonly conclusion: "success" | "failure" | "neutral" | "pending"; readonly title: string; readonly summary: string } {
  if (result.conclusion === "success") {
    return { conclusion: "success", title: "Policy passed", summary: summarize(result) };
  }
  if (awaitingApproval(result) && !checksRequired) {
    const files = result.failures.flatMap((f) => f.files).slice(0, 50);
    const listed = files.map((f) => `- \`${f}\``).join("\n");
    return {
      conclusion: "neutral",
      title: "Not required on this repository",
      summary:
        "This repository cannot require checks, so factory/policy is not a merge blocker. " +
        "Nothing is wrong with this pull request. It changes files that need a trusted person's approval " +
        "on a repository where checks can be required. Merge when factory/gates passes.\n\n" +
        listed,
    };
  }
  if (awaitingApproval(result)) {
    return { conclusion: "pending", title: "Awaiting your approval", summary: summarize(result) };
  }
  return { conclusion: "failure", title: "Policy failed", summary: summarize(result) };
}

/** Failures a trusted person's approval clears: the PR is fine, it is waiting on them. */
const APPROVAL_CLEARS = new Set(["definition_without_approval", "protected_path"]);

/**
 * True when the only thing between this PR and a pass is a trusted human's
 * approval. Then the check waits (yellow) rather than fails (red): red is for
 * a PR that is wrong, and this one is not.
 */
export function awaitingApproval(result: PolicyResult): boolean {
  return result.conclusion !== "success" && result.failures.length > 0 && result.failures.every((f) => APPROVAL_CLEARS.has(f.kind));
}

export function summarize(result: PolicyResult): string {
  const lines: string[] = [];
  if (result.conclusion === "success") {
    lines.push("Every changed path is one this pipeline may change.");
  } else if (awaitingApproval(result)) {
    lines.push(
      "Nothing is wrong with this PR. It changes files that need a trusted person's approval, so it waits for one: " +
        "approve the PR and this check turns green.",
      "",
    );
    for (const f of result.failures) {
      for (const file of f.files.slice(0, 50)) lines.push(`- \`${file}\``);
      if (f.files.length > 50) lines.push(`- …and ${f.files.length - 50} more`);
    }
    lines.push("");
  } else {
    lines.push(`${result.failures.length} problem(s):`, "");
    for (const f of result.failures) {
      lines.push(`**${f.kind}**`, "", f.message, "");
      if (f.files.length > 0) {
        for (const file of f.files.slice(0, 50)) lines.push(`- \`${file}\``);
        if (f.files.length > 50) lines.push(`- …and ${f.files.length - 50} more`);
        lines.push("");
      }
    }
  }
  if (result.notes.length > 0) {
    lines.push("---", "");
    for (const n of result.notes) lines.push(n, "");
  }
  return lines.join("\n");
}

/**
 * What stops a sandbox amendment from merging itself, or null when the PR is
 * not an amendment. An amendment is the factory App's PR on a
 * `factory/setup-<run>` branch after setup has landed.
 *
 * gh: the repository.
 * pr: the pull request number.
 * mode: `sandbox_repairs` from the default branch's policy.
 */
export async function amendmentBlockers(
  gh: GitHub,
  pr: number,
  mode: "automatic" | "reviewed",
  settings: { readonly openNetwork?: boolean; readonly secretsGuard?: boolean } = {},
): Promise<readonly string[] | null> {
  const pull = await gh.pull(pr);
  const isBot = pull.user.type === "Bot" || /\[bot\]$/.test(pull.user.login);
  const fromFork = (pull.head.repo?.full_name ?? null) !== pull.base.repo.full_name;
  const ref = pull.head.ref ?? "";
  // Only the factory's own App opens amendments: a label alone, which anyone
  // with triage rights can add, does not turn a PR into one.
  const labels = (pull.labels ?? []).map((l) => (typeof l === "string" ? l : l.name ?? ""));
  if (fromFork || !isBot || ref === "factory/setup") return null;
  if (prKind({ headRef: ref, labels, authorIsBot: isBot }) !== "sandbox_amendment" && !isSetupChange(ref, isBot, pr)) return null;
  const { landBlockers } = await import("./sandbox-land.js");
  const manifest = ".factory/sandbox/manifest.json";
  const branch = await gh.defaultBranch();
  const read = async (ref: string): Promise<SandboxManifest | null> => {
    const text = await gh.fileAtRef(manifest, ref).catch(ifBroken("the sandbox record", null, "It is taken as not there."));
    try {
      return text === null ? null : (JSON.parse(text) as SandboxManifest);
    } catch {
      return null;
    }
  };
  const candidate = await read(pull.head.sha);
  if (candidate === null) return [`its head has no readable ${manifest}`];
  const files = (await gh.pullFiles(pr)).map((f) => f.filename);
  return landBlockers({ mode, files, main: await read(branch), candidate, ...settings });
}
