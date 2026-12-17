import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareVersions, renderShippedFile, type StateWorkflowUpdate } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import { packRunner, runnerTreeDigest } from "../lib/pack-runner.js";
import { FactoryStore } from "../state/store.js";
import { readTrustedFactoryRepo } from "./official-files.js";

/** The branch an upgrade is written to. The policy check recognises an upgrade by this name. */
export const UPGRADE_BRANCH = "factory/update";
const WORKFLOW_DIR = ".github/workflows/";

interface TreeEntry { readonly path: string; readonly type: string; readonly sha: string }
interface Blob { readonly content?: string; readonly encoding?: string }
interface FileAt { readonly sha: string; readonly text: string }

const gitBlobSha = (bytes: Buffer): string => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
const lf = (text: string): string => text.replace(/\r\n/g, "\n");
const decode = (blob: Blob): Buffer => Buffer.from(blob.content ?? "", blob.encoding === "base64" ? "base64" : "utf8");

export interface UpgradeResult {
  readonly status: string;
  readonly pr?: number;
}

/**
 * Brings the factory's own files up to the newest release of the factory's repository, without a person.
 *
 * It compares the installed version with the newest release of the repository named in
 * factory-schedule.yml (the one place a person has to change to point upgrades somewhere else).
 * When the release is newer, or the installed files differ from it, it writes the release's files
 * to the branch `factory/update` and opens a pull request. The policy check passes that pull
 * request because every file in it is exactly what the release ships.
 *
 * Only the factory's own files are touched: the runner, the prompts and the workflows. The
 * owner's definition, guardrails and sandbox are never read as something to replace.
 *
 * The factory's app may not write `.github/workflows/`, which is GitHub's rule and by design.
 * Workflow files that differ are left out of the pull request and recorded in the state, and the
 * dashboard's Update button finishes them with the person's own sign-in.
 */
export async function runUpgrade(opts: { readonly gh: GitHub; readonly repoDir: string; readonly defaultBranch: string }): Promise<UpgradeResult> {
  const { gh, repoDir, defaultBranch } = opts;
  const store = new FactoryStore(gh);
  const upstream = readTrustedFactoryRepo(repoDir);
  if (!upstream) return { status: "skipped: the factory's own repository is not named in factory-schedule.yml" };
  const versionFile = join(repoDir, ".factory", "bin", "VERSION");
  if (!existsSync(versionFile)) return { status: "skipped: no installed version found" };
  const installed = readFileSync(versionFile, "utf8").trim();

  // A finished upgrade comes first: an open one is merged once its checks pass, then looked at again.
  const finished = await mergeOpenUpgrade(gh, defaultBranch);

  const release = await gh.get<{ tag_name?: string }>(`repos/${upstream}/releases/latest`).catch(() => null);
  const tag = release?.tag_name;
  if (!tag) return { status: `${finished ?? "nothing to do"}; ${upstream} has no release yet` };

  const tree = await gh.get<{ tree?: TreeEntry[]; truncated?: boolean }>(`repos/${upstream}/git/trees/${encodeURIComponent(tag)}?recursive=1`);
  if (tree.truncated || !tree.tree) throw new Error(`The file list of ${upstream} at ${tag} was too long to read.`);
  const blobs = new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e.sha]));
  const read = async (path: string): Promise<Buffer> => {
    const sha = blobs.get(path);
    if (!sha) throw new Error(`The release ${tag} of ${upstream} has no ${path}.`);
    return decode(await gh.get<Blob>(`repos/${upstream}/git/blobs/${sha}`));
  };

  const shippedVersion = lf((await read("cli/runner/VERSION")).toString("utf8")).trim();
  if (compareVersions(shippedVersion, installed) < 0) return { status: `${finished ?? "nothing to do"}; this factory (${installed.split(/\s+/)[0]}) is newer than the release ${tag}` };
  const sameRunner = shippedVersion === installed;

  // What the release ships, where it goes, and whether it is the owner's to keep.
  const wanted = new Map<string, Buffer>();
  const mode = new Map<string, string>();
  for (const f of ["bsf", "bsf.cmd", "VERSION"]) wanted.set(`.factory/bin/${f}`, await read(`cli/runner/${f}`));
  mode.set(".factory/bin/bsf", "100755");
  if (blobs.has("cli/assets/MANIFEST")) wanted.set(".factory/bin/MANIFEST", await read("cli/assets/MANIFEST"));
  for (const path of blobs.keys()) {
    const prompt = /^cli\/assets\/prompts\/([\w.-]+)$/.exec(path);
    if (prompt) wanted.set(`.factory/prompts/${prompt[1]}`, await read(path));
  }

  if (!sameRunner) {
    const files = new Map<string, Buffer>();
    for (const path of blobs.keys()) {
      if (path === "cli/runner/bsf.mjs" || path.startsWith("cli/runner/schema/")) files.set(path.slice("cli/runner/".length), await read(path));
    }
    const digest = shippedVersion.split(/\s+/)[1] ?? "";
    if (!/^[0-9a-f]{12,}$/.test(digest) || !runnerTreeDigest(files).startsWith(digest)) {
      throw new Error(`The runner in release ${tag} does not match the digest its VERSION file records, so it was not installed.`);
    }
    wanted.set(".factory/bin/runner.tgz", packRunner(files));
  }

  // Workflows keep the owner's cron times, so they are rendered against what is installed now.
  const defaultHead = (await gh.get<{ sha: string; commit: { tree: { sha: string } } }>(`repos/${gh.repo}/commits/${encodeURIComponent(defaultBranch)}`));
  const current = async (path: string): Promise<FileAt | null> => {
    const blob = await gh.get<Blob & { sha: string }>(`repos/${gh.repo}/contents/${path}?ref=${defaultHead.sha}`).catch(() => null);
    return blob ? { sha: blob.sha, text: decode(blob).toString("utf8") } : null;
  };
  for (const path of blobs.keys()) {
    const wf = /^cli\/assets\/workflows\/(factory-[\w.-]+\.ya?ml)$/.exec(path);
    if (!wf) continue;
    const dest = `${WORKFLOW_DIR}${wf[1]}`;
    const now = await current(dest);
    wanted.set(dest, Buffer.from(renderShippedFile(lf((await read(path)).toString("utf8")), { upstream, defaultBranch, current: now?.text ?? null })));
  }

  const changes: { path: string; bytes: Buffer }[] = [];
  for (const [path, bytes] of wanted) {
    if (path === ".factory/bin/runner.tgz") { changes.push({ path, bytes }); continue; }
    const now = await current(path);
    if (now === null || now.sha !== gitBlobSha(bytes)) changes.push({ path, bytes });
  }
  // A release that differs only in workflows leaves the runner as it is; the archive was not packed then.
  const workflowFiles = changes.filter((c) => c.path.startsWith(WORKFLOW_DIR));
  const mine = changes.filter((c) => !c.path.startsWith(WORKFLOW_DIR));

  const version = shippedVersion.split(/\s+/)[0]!;
  await recordPending(store, workflowFiles.length === 0 ? null : {
    version, upstream, ref: tag, files: workflowFiles.map((c) => c.path).sort(), noticed_at: new Date().toISOString(),
  });
  const waiting = workflowFiles.length === 0 ? "" : ` ${workflowFiles.length} workflow file(s) wait for the Update button on the dashboard.`;
  if (mine.length === 0) return { status: `${finished ?? "up to date"} (${version}).${waiting}`.trim() };

  // The same upgrade already waits in an open pull request: leave it be, so its checks are not started over every day.
  const waitingPr = await openUpgrade(gh);
  if (waitingPr?.sha) {
    const onBranch = await gh.get<Blob>(`repos/${gh.repo}/contents/.factory/bin/VERSION?ref=${waitingPr.sha}`).then((b) => lf(decode(b).toString("utf8")).trim(), () => "");
    if (onBranch === shippedVersion) return { status: `${finished ?? `upgrade pull request #${waitingPr.number} is waiting for its checks`}.${waiting}`, pr: waitingPr.number };
  }

  const from = installed.split(/\s+/)[0] ?? "";
  const pr = await writeUpgradePull({ gh, defaultBranch, defaultHead, files: mine, mode, from, to: version, waitingWorkflows: workflowFiles.length });
  return { status: `opened upgrade pull request #${pr} for ${version}.${waiting}`, pr };
}

/** Records, or clears, the workflow files only a person's sign-in can finish. Written only when it changes. */
async function recordPending(store: FactoryStore, pending: StateWorkflowUpdate | null): Promise<void> {
  const state = await store.readState();
  const had = state.workflow_update;
  const same = had !== undefined && pending !== null && had.version === pending.version && had.ref === pending.ref && had.files.join() === pending.files.join();
  if (same || (had === undefined && pending === null)) return;
  await store.setWorkflowUpdate(pending);
}

/** Commits `files` onto the upgrade branch on top of the default branch and opens (or refreshes) its pull request. */
async function writeUpgradePull(a: {
  readonly gh: GitHub; readonly defaultBranch: string; readonly defaultHead: { sha: string; commit: { tree: { sha: string } } };
  readonly files: readonly { path: string; bytes: Buffer }[]; readonly mode: ReadonlyMap<string, string>;
  readonly from: string; readonly to: string; readonly waitingWorkflows: number;
}): Promise<number> {
  const { gh } = a;
  const entries: { path: string; mode: string; type: "blob"; sha: string }[] = [];
  for (const f of a.files) {
    const blob = await gh.send<{ sha: string }>("POST", `repos/${gh.repo}/git/blobs`, { content: f.bytes.toString("base64"), encoding: "base64" });
    entries.push({ path: f.path, mode: a.mode.get(f.path) ?? "100644", type: "blob", sha: blob.sha });
  }
  const tree = await gh.send<{ sha: string }>("POST", `repos/${gh.repo}/git/trees`, { base_tree: a.defaultHead.commit.tree.sha, tree: entries });
  const commit = await gh.send<{ sha: string }>("POST", `repos/${gh.repo}/git/commits`, {
    message: `Update the factory to ${a.to}`, tree: tree.sha, parents: [a.defaultHead.sha],
  });
  const ref = `heads/${UPGRADE_BRANCH}`;
  const exists = await gh.get(`repos/${gh.repo}/git/ref/${ref}`).then(() => true, () => false);
  if (exists) await gh.send("PATCH", `repos/${gh.repo}/git/refs/${ref}`, { sha: commit.sha, force: true });
  else await gh.send("POST", `repos/${gh.repo}/git/refs`, { ref: `refs/${ref}`, sha: commit.sha });

  const body = [
    `## Update the factory${a.from ? ` from ${a.from}` : ""} to ${a.to}`,
    "",
    "The factory found a newer version of itself and prepared this change by itself.",
    "It only changes the factory's own files: the runner in `.factory/bin` and the prompts in `.factory/prompts`.",
    "Your settings, guardrails and test machine are not touched.",
    ...(a.waitingWorkflows > 0 ? ["", `${a.waitingWorkflows} workflow file(s) also changed. GitHub does not let the factory edit those, so the dashboard shows an Update button that finishes them with your own sign-in.`] : []),
    "",
    "The factory checks this change and merges it once the checks pass.",
  ].join("\n");
  const title = `Update the factory to ${a.to}`;
  const open = await gh.get<{ number: number; node_id?: string }[]>(`repos/${gh.repo}/pulls?state=open&head=${encodeURIComponent(`${gh.repo.split("/")[0]}:${UPGRADE_BRANCH}`)}`);
  let pr = open[0];
  if (pr) await gh.send("PATCH", `repos/${gh.repo}/pulls/${pr.number}`, { title, body });
  else pr = await gh.send<{ number: number; node_id?: string }>("POST", `repos/${gh.repo}/pulls`, { title, body, head: UPGRADE_BRANCH, base: a.defaultBranch });
  // Auto-merge only exists where GitHub requires checks; elsewhere the next daily run merges it once they pass.
  if (pr.node_id) {
    await gh.send("POST", "graphql", {
      query: "mutation($id: ID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: SQUASH }) { pullRequest { number } } }",
      variables: { id: pr.node_id },
    }).catch(() => undefined);
  }
  return pr.number;
}

async function openUpgrade(gh: GitHub): Promise<{ number: number; sha?: string; base?: string } | null> {
  const open = await gh.get<{ number: number; base?: { ref?: string }; head?: { sha?: string } }[]>(
    `repos/${gh.repo}/pulls?state=open&head=${encodeURIComponent(`${gh.repo.split("/")[0]}:${UPGRADE_BRANCH}`)}`,
  ).catch(() => []);
  const pr = open[0];
  return pr ? { number: pr.number, ...(pr.head?.sha ? { sha: pr.head.sha } : {}), ...(pr.base?.ref ? { base: pr.base.ref } : {}) } : null;
}

/**
 * Merges the open upgrade pull request when every check on it has passed, including the factory's
 * own (Factory-Clear). Returns a sentence about what it did, or null when there is none open.
 */
export async function mergeOpenUpgrade(gh: GitHub, defaultBranch: string): Promise<string | null> {
  const pr = await openUpgrade(gh);
  if (!pr?.sha || (pr.base && pr.base !== defaultBranch)) return null;
  const runs = (await gh.get<{ check_runs?: { name: string; status: string; conclusion: string | null }[] }>(`repos/${gh.repo}/commits/${pr.sha}/check-runs?per_page=100`).catch(() => ({ check_runs: [] }))).check_runs ?? [];
  const unfinished = runs.some((r) => r.status !== "completed");
  const failed = runs.some((r) => r.status === "completed" && !["success", "neutral", "skipped"].includes(r.conclusion ?? ""));
  const cleared = runs.some((r) => r.name === "Factory-Clear" && r.conclusion === "success");
  if (failed) return `upgrade pull request #${pr.number} has a failing check and was left for a person`;
  if (unfinished || !cleared) return `upgrade pull request #${pr.number} is still being checked`;
  try {
    await gh.send("PUT", `repos/${gh.repo}/pulls/${pr.number}/merge`, { merge_method: "squash" });
    await gh.send("DELETE", `repos/${gh.repo}/git/refs/heads/${UPGRADE_BRANCH}`).catch(() => undefined);
    return `merged upgrade pull request #${pr.number}`;
  } catch {
    return `upgrade pull request #${pr.number} passed its checks but GitHub wants more before it merges`;
  }
}
