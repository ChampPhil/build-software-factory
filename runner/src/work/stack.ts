import { execFileSync } from "node:child_process";
import type { GitHub } from "../lib/github.js";
import type { DiffStatSummary } from "./pr-body.js";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();
}

function gitOk(cwd: string, args: readonly string[]): boolean {
  try { execFileSync("git", args, { cwd, stdio: "ignore" }); return true; } catch { return false; }
}

/** The commit a branch points to, trying the copy on origin first (that is the copy GitHub compares). */
function tipOf(repoDir: string, branch: string): string | null {
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    try { return git(repoDir, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]); } catch { /* try the next */ }
  }
  return null;
}

export interface OpenPull {
  readonly number: number;
  readonly head: { readonly ref: string; readonly repo?: { readonly full_name?: string } | null };
  readonly base?: { readonly ref?: string };
  readonly draft?: boolean;
}

/**
 * The open pull request this work was built on top of, or null when it was built on the default branch.
 *
 * Work is "built on" a pull request when that pull request's branch is part of the new branch's history and has not
 * reached the default branch yet. Looking at the history (not at a name) means it holds however the work was started.
 * Only open pull requests from this repository count: one that merged or closed has nothing left to wait for.
 */
export async function findStackedOn(opts: {
  readonly gh: Pick<GitHub, "get" | "repo">;
  readonly repoDir: string;
  readonly workBranch: string;
  readonly defaultBranch: string;
}): Promise<{ readonly pr: number; readonly branch: string } | null> {
  let open: readonly OpenPull[] = [];
  try {
    const got = await opts.gh.get<OpenPull[]>(`repos/${opts.gh.repo}/pulls?state=open&per_page=100`, { paginate: true });
    if (!Array.isArray(got)) return null;
    open = got;
  } catch { return null; }
  const defaultTip = tipOf(opts.repoDir, opts.defaultBranch);
  const head = git(opts.repoDir, ["rev-parse", "HEAD"]);
  const found: { pr: number; branch: string; distance: number }[] = [];
  for (const p of open) {
    const ref = p.head.ref;
    if (ref === opts.workBranch || ref === opts.defaultBranch) continue;
    if (p.head.repo?.full_name !== undefined && p.head.repo.full_name !== opts.gh.repo) continue;
    const tip = tipOf(opts.repoDir, ref);
    if (tip === null || tip === head) continue;
    if (!gitOk(opts.repoDir, ["merge-base", "--is-ancestor", tip, head])) continue;
    if (defaultTip !== null && gitOk(opts.repoDir, ["merge-base", "--is-ancestor", tip, defaultTip])) continue;
    let distance = Number.MAX_SAFE_INTEGER;
    try { distance = Number(git(opts.repoDir, ["rev-list", "--count", `${tip}..${head}`])); } catch { /* keep the largest */ }
    found.push({ pr: p.number, branch: ref, distance });
  }
  // The nearest one: when several are stacked, the new work sits on the top of the stack.
  found.sort((a, b) => a.distance - b.distance || b.pr - a.pr);
  const top = found[0];
  return top ? { pr: top.pr, branch: top.branch } : null;
}

/**
 * Moves every open pull request that is built on `mergedBranch` to `defaultBranch`.
 * GitHub does this by itself only when the merged branch is deleted, so it is done here when a merge is seen.
 */
export async function retargetChildren(opts: {
  readonly gh: Pick<GitHub, "get" | "send" | "repo">;
  readonly mergedBranch: string;
  readonly defaultBranch: string;
}): Promise<readonly number[]> {
  let open: readonly OpenPull[] = [];
  try {
    const got = await opts.gh.get<OpenPull[]>(`repos/${opts.gh.repo}/pulls?state=open&base=${encodeURIComponent(opts.mergedBranch)}&per_page=100`);
    if (!Array.isArray(got)) return [];
    open = got;
  } catch { return []; }
  const moved: number[] = [];
  for (const p of open) {
    try {
      await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${p.number}`, { base: opts.defaultBranch });
      moved.push(p.number);
    } catch { /* GitHub may already have moved or closed it */ }
  }
  return moved;
}

/**
 * The changes in a pull request, counted the way GitHub counts them: from the point where the pull request's branch
 * left its base (the merge base), to the branch's last commit. Counting from the commit the run started on is not the
 * same, because the base moves while a run works and a stacked branch carries the commits of the branch below it.
 */
export function diffStatAgainst(repoDir: string, baseBranch: string, fallbackSha: string): { readonly stat: DiffStatSummary | null; readonly from: string } {
  let from = fallbackSha;
  const baseTip = tipOf(repoDir, baseBranch);
  if (baseTip !== null) {
    try { from = git(repoDir, ["merge-base", baseTip, "HEAD"]); } catch { /* unrelated histories: keep the fallback */ }
  }
  const short = git(repoDir, ["diff", "--shortstat", `${from}..HEAD`]);
  const files = /(\d+)\s+files?\s+changed/.exec(short);
  if (!files) return { stat: null, from };
  return {
    from,
    stat: {
      filesChanged: Number(files[1] ?? 0),
      insertions: Number(/(\d+)\s+insertions?\(\+\)/.exec(short)?.[1] ?? 0),
      deletions: Number(/(\d+)\s+deletions?\(-\)/.exec(short)?.[1] ?? 0),
      summaryLine: short.trim(),
    },
  };
}

/** GitHub's own count for a pull request, or null while GitHub has not worked it out yet. */
export async function githubDiffStat(gh: Pick<GitHub, "get" | "repo">, pr: number): Promise<DiffStatSummary | null> {
  try {
    const p = await gh.get<{ changed_files?: number; additions?: number; deletions?: number }>(`repos/${gh.repo}/pulls/${pr}`);
    if (typeof p.changed_files !== "number" || typeof p.additions !== "number" || typeof p.deletions !== "number") return null;
    if (p.changed_files === 0 && p.additions === 0 && p.deletions === 0) return null;
    return { filesChanged: p.changed_files, insertions: p.additions, deletions: p.deletions };
  } catch { return null; }
}

export function sameStat(a: DiffStatSummary | null, b: DiffStatSummary | null): boolean {
  return a !== null && b !== null && a.filesChanged === b.filesChanged && a.insertions === b.insertions && a.deletions === b.deletions;
}
