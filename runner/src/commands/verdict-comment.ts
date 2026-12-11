import type { GitHub } from "../lib/github.js";
import type { Finding } from "./pr-report.js";
import { acceptanceSection, JUDGE_MEANS, whoSaidNo } from "../lib/acceptance.js";
import type { VerifierOutcome } from "./verdict.js";

/**
 * The verifier's rejection, on the pull request, before any bookkeeping.
 *
 * The findings used to reach a person only through `bsf run decide`, which
 * runs after the verdict and does the run's bookkeeping first. When that step
 * crashed, the findings stayed in a run artifact: the PR was red and nobody
 * looking at it could see why. Posting them from `bsf gates record`, the step
 * that reads the verdict, means a crash in anything later can no longer hide
 * them. Every rejected commit gets one comment, and re-running the step does
 * not post it twice.
 */

/** The hidden marker naming the commit a verdict comment is about. */
export const verdictMarker = (commit: string): string => `<!-- bsf:verdict ${commit} -->`;

/**
 * The comment body for a rejected commit.
 *
 * @param commit - the commit the verifier judged
 * @param outcome - the verdict and findings it stored
 */
export function verdictBody(commit: string, outcome: VerifierOutcome): string {
  const findings: readonly Finding[] = outcome.findings;
  const lines: string[] = [verdictMarker(commit)];
  if (outcome.verdict === "could_not_verify") {
    const needs = outcome.needs ?? [];
    if (needs.length === 0) {
      lines.push(`**The verifier could not check \`${commit.slice(0, 7)}\`.** It ran, but could not run its checks, so nothing is known about this commit yet.`);
      return lines.join("\n");
    }
    // It checked what it could; these are what it could not, each with what was missing.
    lines.push(`**The verifier checked \`${commit.slice(0, 7)}\` but could not check ${needs.length === 1 ? "one thing" : `${needs.length} things`}.** Only a person can give what is missing:`, "");
    for (const n of needs) lines.push(`- ${n}`);
    return lines.join("\n");
  }
  // Name the role that said no: the judge looks at what was made, the verifier runs the app.
  const said = whoSaidNo(findings.length, outcome.acceptance);
  const items = acceptanceSection(outcome.acceptance)?.items ?? [];
  const count = findings.length + items.length;
  lines.push(
    said === "judge"
      ? `**The acceptance judge said no to \`${commit.slice(0, 7)}\`${items.length === 0 ? "" : ` (${items.length} problem${items.length === 1 ? "" : "s"})`}.** ${JUDGE_MEANS} It would not accept this as finished. `
      : said === "both"
        ? `**The verifier and the acceptance judge both said no to \`${commit.slice(0, 7)}\` (${count} problems).** `
        : `**The verifier rejected \`${commit.slice(0, 7)}\`${findings.length === 0 ? "" : ` with ${findings.length} finding${findings.length === 1 ? "" : "s"}`}.** `,
  );
  lines[lines.length - 1] += "The factory hands these to the builder for its next attempt.";
  lines.push("");
  if (findings.length > 0 && said === "both") lines.push("What the verifier found by using the app:", "");
  for (const f of findings) {
    lines.push(`- **${f.check}**${f.route === undefined ? "" : ` (\`${f.route}\`)`}: expected ${f.expected.replace(/\.$/, "")}; saw ${f.observed.replace(/\.$/, "")}.`);
    for (const e of f.evidence ?? []) lines.push(`  - ${e}`);
  }
  if (items.length > 0) {
    if (said === "both") lines.push("", `What the acceptance judge saw when it looked at what was made:`, "");
    for (const i of items) lines.push(`- ${i.surface === "" ? "" : `**${i.surface}**${i.where === undefined || i.where === i.surface ? "" : ` (\`${i.where}\`)`}: `}${i.what}${i.still_there === true ? " This was named before and is still there." : ""}`);
  }
  if (count === 0) lines.push("It gave no itemised findings; its report on this PR has the details.");
  return lines.join("\n");
}

/**
 * Post the verifier's rejection of a commit on its PR, once.
 *
 * Does nothing when the verifier passed the commit or left no verdict for it.
 * Never throws: failing to comment must not change the gate's verdict, so a
 * failure is returned as a sentence for the job log.
 *
 * @param gh - repository client
 * @param pr - the pull request number
 * @param commit - the commit the verdict is about
 * @param outcome - what the verifier stored for that commit
 * @returns a line saying what happened
 */
export async function postVerdict(
  gh: Pick<GitHub, "get" | "send" | "repo">,
  pr: number,
  commit: string,
  outcome: VerifierOutcome,
): Promise<string> {
  if (outcome.verdict !== "fail" && outcome.verdict !== "could_not_verify") return "no rejection to post";
  try {
    const marker = verdictMarker(commit);
    const existing = await gh.get<{ body?: string }[]>(`repos/${gh.repo}/issues/${pr}/comments?per_page=100`);
    if (existing.some((c) => (c.body ?? "").includes(marker))) return `the verdict on ${commit.slice(0, 7)} is already on PR #${pr}`;
    await gh.send("POST", `repos/${gh.repo}/issues/${pr}/comments`, { body: verdictBody(commit, outcome) });
    return `posted the verifier's verdict on ${commit.slice(0, 7)} to PR #${pr}`;
  } catch (e) {
    return `could not post the verifier's verdict to PR #${pr} (${e instanceof Error ? e.message : String(e)})`;
  }
}
