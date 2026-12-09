import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const execFileAsync = promisify(execFile);
import {
  GUARDRAILS_MD_PATH, GUARDRAILS_PATH, listFromText, renderGuardrailsMd, renderGuardrailsYaml, type Guardrail, type GuardrailList,
} from "../lib/guardrails.js";
import type { GitHub } from "../lib/github.js";
import { classKey } from "./mine.js";
import { REJECTED_PATH, parseRejected } from "./guardrails-decide.js";

/**
 * `bsf contribute-corrections` — a teammate adds the corrections from their
 * own machine to the factory's list of proposed guardrails.
 *
 * The whole point of mining is that a correction someone already made is a
 * rule they already wanted. Setup mines the person who ran it; everyone else
 * on the team has a different set of them, and nothing was collecting those.
 *
 * Two constraints shape this, and they pull against each other:
 *
 * 1. **The ideas come from private conversations.** So nothing is submitted
 *    by the command that mines: mining writes a file on their disk, prints
 *    exactly what would be shared, and stops. They read it, delete anything
 *    they would rather not share, and submit separately. Consent to read a
 *    session is not consent to publish from it.
 * 2. **The guardrail list is shared state.** Other people's entries are in
 *    it, some already active. A contribution adds proposals; it never
 *    replaces, and it never touches an entry that is already in the list or
 *    that people turned down.
 */

export interface Contribution {
  readonly schema: "contribution/1";
  readonly repo: string;
  readonly mined_at: string;
  readonly proposals: readonly Guardrail[];
}

export interface MergeResult {
  readonly merged: GuardrailList;
  /** Proposals that were not in the list before. */
  readonly added: readonly Guardrail[];
  /** Proposals that were already waiting in the list. */
  readonly folded: readonly { readonly into: string }[];
  /** Skipped because the same idea is already an active guardrail or was turned down. */
  readonly skipped: readonly { readonly title: string; readonly why: "active" | "rejected" }[];
}

/** Adds proposals to the list. A proposal whose id or wording is already there, or that people rejected, is not added again. */
export function mergeContribution(existing: GuardrailList, incoming: readonly Guardrail[], rejected: ReadonlySet<string> = new Set()): MergeResult {
  const byId = new Map(existing.guardrails.map((g) => [g.id, g]));
  const byKey = new Map(existing.guardrails.map((g) => [classKey(g.rule), g]));
  const out = [...existing.guardrails];
  const added: Guardrail[] = [];
  const folded: { into: string }[] = [];
  const skipped: { title: string; why: "active" | "rejected" }[] = [];
  for (const g of incoming) {
    if (rejected.has(g.id)) {
      skipped.push({ title: g.title, why: "rejected" });
      continue;
    }
    const match = byId.get(g.id) ?? byKey.get(classKey(g.rule));
    if (match === undefined) {
      out.push(g);
      added.push(g);
      byId.set(g.id, g);
      byKey.set(classKey(g.rule), g);
    } else if (match.status === "proposed") {
      folded.push({ into: match.id });
    } else {
      skipped.push({ title: g.title, why: "active" });
    }
  }
  return { merged: { schema: "guardrails/1", guardrails: out }, added, folded, skipped };
}

/** A branch name that cannot collide with another contribution's. */
export function contributionBranch(login: string | null, now = new Date()): string {
  const who = (login ?? "anon").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 24);
  const day = now.toISOString().slice(0, 10);
  return `factory/corrections-${who}-${day}-${randomBytes(3).toString("hex")}`;
}

export function contributionBody(result: MergeResult, login: string | null, repoPath: string): string {
  const lines: string[] = [];
  lines.push(
    `Ideas for guardrails, mined from agent sessions on ${login === null ? "a teammate's" : `@${login}'s`} machine, ` +
      `for \`${repoPath}\`.`,
    "",
    "Each one is a moment someone told an agent it had got something wrong. " +
      "They are added as proposals, so nothing is enforced yet. When a person " +
      "accepts one on the dashboard, the factory builds it as the kind of " +
      "guardrail that holds best and proves it works.",
    "",
  );

  if (result.added.length > 0) {
    lines.push(`### ${result.added.length} new proposal(s)`, "");
    lines.push("| Kind it may become | Idea |", "| --- | --- |");
    for (const g of result.added) lines.push(`| ${g.kind} | ${cell(g.title)} |`);
    lines.push("");
  }

  if (result.folded.length > 0) {
    lines.push(
      `### ${result.folded.length} already proposed`,
      "",
      "Seen on this machine too, so they were not listed twice:",
      "",
    );
    for (const f of result.folded) lines.push(`- \`${f.into}\``);
    lines.push("");
  }

  if (result.skipped.length > 0) {
    lines.push(`### ${result.skipped.length} skipped`, "", "Already decided, so not raised again:", "");
    for (const s of result.skipped) lines.push(`- ${cell(s.title)}: ${s.why === "active" ? "already a guardrail" : "turned down before"}`);
    lines.push("");
  }

  lines.push(
    "---",
    "",
    "These ideas come from private agent sessions on one person's machine. " +
      "They chose what to include before this was submitted, and they are the " +
      "person to ask about any of it.",
  );
  return lines.join("\n");
}

function cell(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 160);
}

export interface SubmitResult {
  readonly pull: number;
  readonly url: string;
  readonly branch: string;
  readonly merge: MergeResult;
}

export async function submitContribution(opts: {
  readonly gh: GitHub;
  readonly contribution: Contribution;
  readonly repoPath: string;
  readonly now?: Date;
  readonly git?: (args: readonly string[], cwd: string) => Promise<string>;
}): Promise<SubmitResult | { readonly nothing: string }> {
  const { gh, contribution } = opts;
  const git = opts.git ?? runGit;
  const base = await gh.defaultBranch();
  const login = await gh.viewer();

  // The branch and the commit are made with git in a throwaway worktree, not
  // through the API. A teammate running this is in a clone of the repo
  // anyway, and git is the one route that works the same whether the data
  // repo is public, private, or behind a proxy that refuses ref writes.
  await git(["fetch", "--quiet", "origin", base], opts.repoPath);

  // Read the list from the fetched base, not from the working tree: a local
  // checkout may be behind, and merging into stale state would drop whatever
  // the team added since.
  const existing = listFromText(await readAtRef(git, opts.repoPath, `origin/${base}`, GUARDRAILS_PATH));
  const rejected = parseRejected(await readAtRef(git, opts.repoPath, `origin/${base}`, REJECTED_PATH));

  const merge = mergeContribution(existing, contribution.proposals, rejected);
  if (merge.added.length === 0) {
    return {
      nothing:
        merge.skipped.length > 0 || merge.folded.length > 0
          ? `every idea here is already in the list or was decided (${merge.skipped.length + merge.folded.length}); nothing to submit`
          : "nothing to submit",
    };
  }

  const branch = contributionBranch(login, opts.now);
  const work = mkdtempSync(join(tmpdir(), "bsf-contribution-"));
  try {
    await git(["worktree", "add", "--quiet", "-b", branch, work, `origin/${base}`], opts.repoPath);
    for (const [path, text] of [[GUARDRAILS_PATH, renderGuardrailsYaml(merge.merged)], [GUARDRAILS_MD_PATH, renderGuardrailsMd(merge.merged)]] as const) {
      const file = join(work, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    await git(["add", "--", GUARDRAILS_PATH, GUARDRAILS_MD_PATH], work);
    await git(
      ["commit", "--quiet", "-m", `Propose ${merge.added.length} guardrail(s) from ${login ?? "a teammate"}'s sessions`],
      work,
    );
    await git(["push", "--quiet", "origin", `${branch}:${branch}`], work);
  } finally {
    // Always, even on a failed push: a left-behind worktree makes the next
    // run fail on a branch name that already exists locally.
    await git(["worktree", "remove", "--force", work], opts.repoPath).catch(() => "");
    rmSync(work, { recursive: true, force: true });
  }

  let pull;
  try {
    pull = await gh.openPull({
      title: `Guardrail ideas from ${login === null ? "a teammate" : `@${login}`}'s sessions`,
      head: branch,
      base,
      body: contributionBody(merge, login, contribution.repo),
    });
  } catch (err) {
    // The branch is already pushed at this point. Saying so matters: without
    // it the obvious move is to run the whole thing again, which pushes a
    // second branch with the same contents and leaves the first behind.
    throw new Error(
      `the branch ${branch} was pushed, but opening the pull request failed: ${String(err)}\n` +
        `Open it by hand from ${branch} into ${base}, or delete that branch and run --submit again.`,
    );
  }

  return { pull: pull.number, url: pull.html_url, branch, merge };
}

async function runGit(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd, encoding: "utf8" });
  return String(stdout);
}

/** A file's contents at a ref, or null when the ref does not have it. */
async function readAtRef(
  git: (args: readonly string[], cwd: string) => Promise<string>,
  repoPath: string,
  ref: string,
  path: string,
): Promise<string | null> {
  try {
    const out = await git(["show", `${ref}:${path}`], repoPath);
    // A ref that does not have the path makes git exit non-zero, but an empty
    // result is treated the same way rather than parsed as JSON.
    return out.trim() === "" ? null : out;
  } catch {
    return null;
  }
}
