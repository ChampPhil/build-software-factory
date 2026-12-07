/**
 * One branch and one PR per work item, across attempts (FEEDBACK_V3 F5).
 *
 * A later attempt of the same work item continues on the branch and PR the
 * first one opened. A new PR is opened only when the old one cannot take a
 * push: it is closed or merged, its branch is gone, or it is not a factory
 * branch (a person's, which the factory does not push to).
 *
 * What the factory can and cannot do about it, from the compiled builder lock
 * (gh-aw v1.3.1): `create_pull_request` always makes a fresh
 * `factory/<slug>-<suffix>` branch, and `push_to_pull_request_branch` is bound
 * to one PR through `target: ${{ inputs.pr_number }}`, fixed when the run is
 * dispatched, not chosen by the agent. So reuse is decided here, before the
 * dispatch, and passed in as `pr_number`. gh-aw has no setting that makes
 * `create_pull_request` reuse a branch. Rebasing is not a safe output either:
 * the builder rebases its own workspace onto the base before it submits.
 */

import type { GitHub, PullResponse } from "./github.js";

export interface ExistingPr {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly merged: boolean;
  /** The PR's head branch. */
  readonly headRef: string;
  /** GitHub's mergeable_state: clean, behind, dirty, blocked, unknown... */
  readonly mergeableState?: string;
}

export type AttemptBranchChoice =
  | { readonly action: "push"; readonly pr: number; readonly branch: string; readonly rebase: boolean; readonly reason: string }
  | { readonly action: "open-new"; readonly reason: string; readonly supersedes?: number };

export interface ChooseInput {
  readonly item: { readonly id: string; readonly pr?: number | null };
  readonly existingPr: ExistingPr | null;
  /** Branch names that exist on the remote (at least the PR's head, if it still has one). */
  readonly branches: readonly string[];
}

export const FACTORY_BRANCH_PREFIX = "factory/";

export function chooseAttemptBranch(i: ChooseInput): AttemptBranchChoice {
  const pr = i.existingPr;
  if (pr === null) return { action: "open-new", reason: `${i.item.id} has no earlier pull request, so this attempt opens the first one` };
  if (pr.merged) return { action: "open-new", supersedes: pr.number, reason: `#${pr.number} was merged, so there is nothing to push to` };
  if (pr.state !== "open") return { action: "open-new", supersedes: pr.number, reason: `#${pr.number} is closed, so it cannot take this attempt; a new PR is opened` };
  if (!pr.headRef.startsWith(FACTORY_BRANCH_PREFIX)) {
    return { action: "open-new", supersedes: pr.number, reason: `#${pr.number} is on ${pr.headRef}, which is not a factory branch, so the factory does not push to it` };
  }
  if (!i.branches.includes(pr.headRef)) {
    return { action: "open-new", supersedes: pr.number, reason: `the branch ${pr.headRef} of #${pr.number} no longer exists, so it cannot take a push` };
  }
  const rebase = pr.mergeableState === "dirty" || pr.mergeableState === "behind";
  return {
    action: "push",
    pr: pr.number,
    branch: pr.headRef,
    rebase,
    reason: rebase
      ? `#${pr.number} is ${pr.mergeableState === "dirty" ? "in conflict with" : "behind"} the base: this attempt rebases ${pr.headRef} onto it and pushes to the same PR`
      : `#${pr.number} is open, so this attempt pushes to ${pr.headRef} instead of opening another PR`,
  };
}

export function existingPrFrom(p: PullResponse): ExistingPr {
  return {
    number: p.number,
    state: p.state === "closed" ? "closed" : "open",
    merged: p.merged === true || (typeof p.merged_at === "string" && p.merged_at !== ""),
    headRef: p.head.ref ?? "",
    ...(p.mergeable_state === undefined ? {} : { mergeableState: p.mergeable_state }),
  };
}

/**
 * The PR number a dispatched attempt should push to, or 0 when it should open
 * a new one. Looks the earlier PR up; any lookup that fails means "open new",
 * never a guess at a branch.
 */
export async function attemptPrNumber(
  gh: Pick<GitHub, "pull" | "get" | "repo">,
  item: { readonly id: string; readonly pr?: number | null },
): Promise<{ readonly pr: number; readonly choice: AttemptBranchChoice }> {
  const n = typeof item.pr === "number" && item.pr > 0 ? item.pr : null;
  if (n === null) {
    const choice = chooseAttemptBranch({ item, existingPr: null, branches: [] });
    return { pr: 0, choice };
  }
  let existing: ExistingPr | null = null;
  try {
    existing = existingPrFrom(await gh.pull(n));
  } catch {
    existing = null;
  }
  let branches: string[] = [];
  if (existing !== null && existing.state === "open" && existing.headRef !== "") {
    const ref = existing.headRef;
    const found = await gh.get<unknown>(`repos/${gh.repo}/branches/${ref.split("/").map(encodeURIComponent).join("/")}`).then(
      () => true,
      () => false,
    );
    branches = found ? [ref] : [];
  }
  const choice = chooseAttemptBranch({ item, existingPr: existing, branches });
  return { pr: choice.action === "push" ? choice.pr : 0, choice };
}
