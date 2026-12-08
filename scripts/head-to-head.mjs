#!/usr/bin/env node
/**
 * The factory against one strong local agent, on the same request (fix 8, part C).
 *
 * Run this AFTER the fixes are released. It measures; it changes nothing.
 *
 * How to take the measurement:
 *   1. Pick one real request the factory has already built before (the
 *      measuring request), and note its text.
 *   2. Give that request to the factory on a fresh branch of the same repo, and
 *      let it finish. Its PR is "factory". Its cost is what the dashboard shows
 *      for the run.
 *   3. Give the same text to one local Claude Code session on the same base
 *      commit, in the repo's own checkout, with nothing else. Let it open a PR.
 *      That is "local". Its cost is the number the session's own usage reports.
 *   4. Run this with both PR numbers and both costs:
 *
 *        node scripts/head-to-head.mjs --repo OWNER/REPO \
 *          --factory 123 --local 124 --factory-cost 4.20 --local-cost 1.90
 *
 *   5. Read both PRs yourself against the request's promises. The table below
 *      is the size and cost of each change; it cannot say which one is right.
 *
 * Reading the result:
 *   - factory as good or better: the structure was not the problem.
 *   - factory worse: the next change is fewer hand-offs (for example the spec
 *     and the builder as one agent, with the promises as their contract with
 *     the verifier).
 * Keep the output with both PR links and both costs, in the release notes.
 */
import { execFileSync } from "node:child_process";

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]?.replace(/^--/, ""), process.argv[i + 1]);
const need = ["repo", "factory", "local"];
const missing = need.filter((k) => !args.get(k));
if (missing.length > 0) {
  process.stderr.write(`missing: ${missing.map((k) => `--${k}`).join(", ")}\nsee the comment at the top of this file\n`);
  process.exit(2);
}

function pr(number) {
  const out = execFileSync(
    "gh",
    ["pr", "view", number, "--repo", args.get("repo"), "--json", "url,state,title,additions,deletions,changedFiles,commits,reviews,statusCheckRollup"],
    { encoding: "utf8" },
  );
  const p = JSON.parse(out);
  const checks = p.statusCheckRollup ?? [];
  const failing = checks.filter((c) => (c.conclusion ?? c.state) === "FAILURE").length;
  return { url: p.url, state: p.state, files: p.changedFiles, added: p.additions, removed: p.deletions, commits: p.commits.length, failing_checks: failing, checks: checks.length };
}

const rows = [
  ["factory", pr(args.get("factory")), args.get("factory-cost")],
  ["local", pr(args.get("local")), args.get("local-cost")],
];
process.stdout.write("| | PR | files | +lines | -lines | commits | failing checks | cost (USD) |\n|---|---|---|---|---|---|---|---|\n");
for (const [name, p, cost] of rows) {
  process.stdout.write(`| ${name} | ${p.url} | ${p.files} | ${p.added} | ${p.removed} | ${p.commits} | ${p.failing_checks} of ${p.checks} | ${cost ?? "not recorded"} |\n`);
}
