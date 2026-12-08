#!/usr/bin/env node
// A clean restart of the factory's records: everything the factory has done is
// cleared, and what setup decided and what was spent this month are kept.
//   node restart-records.mjs OWNER/REPO            (prints the plan, changes nothing)
//   node restart-records.mjs OWNER/REPO --apply
// Keeps env/ (setup's records) and budget.json (this month's spend) from
// refs/factory/data; everything else there starts empty. refs/factory/media
// starts empty. refs/factory/live/* are deleted. Old commits stay reachable
// by SHA only until GitHub collects them: print and keep the old SHAs.
import { execFileSync } from "node:child_process";

const [repo, flag] = process.argv.slice(2);
if (repo === "--help" || repo === "-h") {
  console.log(`Clear the factory's records for a clean restart, keeping what setup decided.

  node restart-records.mjs OWNER/REPO           print what it keeps and the old SHAs; change nothing
  node restart-records.mjs OWNER/REPO --apply   do it

Keeps env/ (setup's records) and budget.json (this month's spend) on
refs/factory/data. Everything else there, everything on refs/factory/media,
and every refs/factory/live/* ref is cleared.`);
  process.exit(0);
}
if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) { console.error("usage: node restart-records.mjs OWNER/REPO [--apply]"); process.exit(2); }
const apply = flag === "--apply";
const gh = (args, input) => JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] }) || "null");
const post = (path, body) => gh(["-X", "POST", path, "--input", "-"], JSON.stringify(body));
const blob = (content) => post(`repos/${repo}/git/blobs`, { content, encoding: "utf-8" }).sha;
const now = new Date().toISOString();

const dataSha = gh([`repos/${repo}/git/ref/factory/data`]).object.sha;
const oldTree = gh([`repos/${repo}/git/trees/${gh([`repos/${repo}/git/commits/${dataSha}`]).tree.sha}`]).tree;
const keep = oldTree.filter((e) => e.path === "env" || e.path === "budget.json");
const mediaSha = gh([`repos/${repo}/git/ref/factory/media`]).object.sha;
let live = [];
try { live = gh([`repos/${repo}/git/matching-refs/factory/live/`]).map((r) => r.ref); } catch {}

console.log(`old refs/factory/data  ${dataSha}`);
console.log(`old refs/factory/media ${mediaSha}`);
console.log(`keeping: ${keep.map((e) => e.path).join(", ") || "nothing (no env/ or budget.json found)"}`);
console.log(`deleting: ${live.length} live ref(s)`);
if (!apply) { console.log("dry run: pass --apply to do it"); process.exit(0); }

// The same empty index and ledger setup writes (skill/scripts/init-data-refs.mjs),
// keeping the old index's `factory` block so setup still reads as done.
const old = (p) => { try { return JSON.parse(Buffer.from(gh([`repos/${repo}/contents/${p}?ref=${dataSha}`]).content, "base64").toString("utf8")); } catch { return null; } };
const oi = old("index.json");
const index = {
  schema: "index/1",
  updated_at: now,
  factory: oi?.factory ?? { runner: "v1.0.0", harness: "claude-code", setup_completed_at: now },
  metrics: { window_days: 30, runs: 0, merged: 0, escalated: 0, by_pipeline: {} },
  daily: [],
  recent_runs: [],
  guardrails: oi?.guardrails ?? { rules: 0, baselined: 0, coverage_floor_pct: 0, candidates_pending: 0 },
  health: { gardening_schedule_active: true, lock_files_current: true },
  _repo: repo,
};
const ledger = { schema: "ledger/1", updated_at: now, open: [], recent: [], merge_queue: [] };

const tree = post(`repos/${repo}/git/trees`, {
  tree: [
    ...keep.map((e) => ({ path: e.path, mode: e.mode, type: e.type, sha: e.sha })),
    { path: "index.json", mode: "100644", type: "blob", sha: blob(`${JSON.stringify(index, null, 2)}\n`) },
    { path: "ledger.json", mode: "100644", type: "blob", sha: blob(`${JSON.stringify(ledger, null, 2)}\n`) },
    { path: "runs/.gitkeep", mode: "100644", type: "blob", sha: blob("") },
    { path: "work-items/.gitkeep", mode: "100644", type: "blob", sha: blob("") },
  ],
}).sha;
const commit = post(`repos/${repo}/git/commits`, { message: "factory: clean restart (kept setup's records and this month's spend)", tree, parents: [] }).sha;
gh(["-X", "PATCH", `repos/${repo}/git/refs/factory/data`, "--input", "-"], JSON.stringify({ sha: commit, force: true }));

const mtree = post(`repos/${repo}/git/trees`, { tree: [{ path: "README.md", mode: "100644", type: "blob", sha: blob("# factory-media\n\nScreenshots and clips a verifier agent captured.\n") }] }).sha;
const mcommit = post(`repos/${repo}/git/commits`, { message: "factory: clean restart", tree: mtree, parents: [] }).sha;
gh(["-X", "PATCH", `repos/${repo}/git/refs/factory/media`, "--input", "-"], JSON.stringify({ sha: mcommit, force: true }));
for (const r of live) execFileSync("gh", ["api", "-X", "DELETE", `repos/${repo}/git/${r}`], { stdio: "ignore" });
console.log(`new refs/factory/data  ${commit}`);
console.log(`new refs/factory/media ${mcommit}`);
