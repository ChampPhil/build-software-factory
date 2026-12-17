import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cronsOf, DEFAULT_SCHEDULE_CRONS, renderShippedFile } from "@bsf/shared";
import type { GitHub } from "../src/lib/github.js";

const saved: { pending: unknown; calls: number } = { pending: "unset", calls: 0 };
vi.mock("../src/state/store.js", async (orig) => {
  const real = await orig<typeof import("../src/state/store.js")>();
  class FakeStore {
    async readState() { return real.emptyState(); }
    async setWorkflowUpdate(p: unknown) { saved.pending = p; saved.calls++; }
  }
  return { ...real, FactoryStore: FakeStore };
});

const { jobForCron } = await import("../src/commands/schedule.js");
const { runUpgrade } = await import("../src/commands/upgrade.js");
const { planSandbox, planOutput, jobMinutes } = await import("../src/sandbox/plan.js");
const { failingWorkflowName, readPullSettled } = await import("../src/commands/check-pr.js");

const factory = resolve(__dirname, "..", "..");
const blobSha = (b: Buffer): string => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
}

let root: string;
let repo: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-sched-"));
  repo = join(root, "repo");
  const origin = join(root, "origin.git");
  execFileSync("git", ["init", "--bare", "-b", "main", origin], { stdio: "ignore" });
  execFileSync("git", ["clone", origin, repo], { stdio: "ignore" });
  const git = (...a: string[]): void => void execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("config", "user.name", "t"); git("config", "user.email", "t@example.com");
  git("commit", "--allow-empty", "-m", "start"); git("push", "-u", "origin", "main"); git("remote", "set-head", "origin", "main");
  execFileSync(process.execPath, [join(factory, "cli", "scripts", "install-factory.mjs"), "--into", repo, "--no-branch"], { stdio: "ignore" });
}, 60_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const scheduleFile = (): string => join(repo, ".github", "workflows", "factory-schedule.yml");

describe("each scheduled time runs its own job", () => {
  it("ships five distinct times and the runner maps each by position", () => {
    const crons = cronsOf(readFileSync(scheduleFile(), "utf8"));
    expect(crons).toEqual([...DEFAULT_SCHEDULE_CRONS]);
    expect(new Set(crons).size).toBe(5);
    expect(crons.map((c) => jobForCron(repo, c))).toEqual(["garden", "harden", "upgrade", "sandbox", "resume"]);
    expect(jobForCron(repo, "1 2 3 4 5")).toBeNull();
  });

  it("keeps the job when the owner moves the cleanup hour", () => {
    const moved = readFileSync(scheduleFile(), "utf8").replace('"0 6 * * *"', '"0 3 * * *"');
    writeFileSync(scheduleFile(), moved);
    expect(jobForCron(repo, "0 3 * * *")).toBe("garden");
    expect(jobForCron(repo, "0 6 * * *")).toBeNull();
    writeFileSync(scheduleFile(), moved.replace('"0 3 * * *"', '"0 6 * * *"'));
  });

  it("does not run all three jobs from the workflow any more", () => {
    const wf = readFileSync(join(factory, "templates/workflows/factory-schedule.yml"), "utf8");
    expect(wf).not.toMatch(/inputs\.job \|\| 'all'/);
    expect(wf).toContain('--cron "$CRON"');
  });
});

describe("an upgrade keeps the owner's cron times", () => {
  it("the installer carries them over, and the shared renderer agrees byte for byte", () => {
    const before = readFileSync(scheduleFile(), "utf8");
    writeFileSync(scheduleFile(), before.replace('"0 6 * * *"', '"0 2 * * *"').replace('"30 5 * * *"', '"45 4 * * *"'));
    execFileSync(process.execPath, [join(factory, "cli", "scripts", "install-factory.mjs"), "--into", repo, "--no-branch"], { stdio: "ignore" });
    const after = readFileSync(scheduleFile(), "utf8");
    expect(cronsOf(after)).toEqual(["0 2 * * *", "0 8 */2 * *", "17 9 * * *", "45 4 * * *", "41 * * * *"]);
    expect(after).toContain("github.event.schedule == '45 4 * * *'");
    const upstream = /FACTORY_REPOSITORY:\s*(\S+)/.exec(after)![1]!;
    const shipped = readFileSync(join(factory, "cli/assets/workflows/factory-schedule.yml"), "utf8").replace(/\r\n/g, "\n");
    expect(renderShippedFile(shipped, { upstream, defaultBranch: "main", current: after })).toBe(after.replace(/\r\n/g, "\n"));
    writeFileSync(scheduleFile(), before);
  }, 30_000);

  it("ignores a time that holds anything but a time", () => {
    const shipped = readFileSync(join(factory, "cli/assets/workflows/factory-schedule.yml"), "utf8").replace(/\r\n/g, "\n");
    const evil = shipped.replace('"0 6 * * *"', '"0 6 * * *\\"; curl x"');
    expect(cronsOf(renderShippedFile(shipped, { upstream: "a/b", defaultBranch: "main", current: evil }))[0]).toBe("0 6 * * *");
  });
});

/** The factory's own repository as GitHub would show it at one release, read from this checkout. */
function fakeGitHub(opts: { releaseTag: string | null; head?: string }) {
  const upstream = /FACTORY_REPOSITORY:\s*(\S+)/.exec(readFileSync(scheduleFile(), "utf8"))![1]!;
  const treeFiles = walk(join(factory, "cli")).filter((f) => !f.includes("node_modules")).map((f) => relative(factory, f).replace(/\\/g, "/"));
  const byBlob = new Map<string, Buffer>();
  const tree = treeFiles.filter((p) => p.startsWith("cli/runner/") || p.startsWith("cli/assets/")).map((p) => {
    const bytes = readFileSync(join(factory, p));
    byBlob.set(blobSha(bytes), bytes);
    return { path: p, type: "blob", sha: blobSha(bytes) };
  });
  const posted: { blobs: Buffer[]; treeEntries: { path: string; mode: string; sha: string }[]; prs: unknown[]; refs: string[] } = { blobs: [], treeEntries: [], prs: [], refs: [] };
  const b64 = (b: Buffer): string => b.toString("base64");
  const gh = {
    repo: "owner/app",
    get: async (path: string): Promise<unknown> => {
      if (path === `repos/${upstream}/releases/latest`) { if (opts.releaseTag === null) throw new Error("none"); return { tag_name: opts.releaseTag }; }
      if (path.startsWith(`repos/${upstream}/git/trees/`)) return { tree, truncated: false };
      if (path.startsWith(`repos/${upstream}/git/blobs/`)) return { content: b64(byBlob.get(path.split("/").pop()!)!), encoding: "base64" };
      if (path.startsWith("repos/owner/app/commits/main")) return { sha: "headsha", commit: { tree: { sha: "treesha" } } };
      const m = /^repos\/owner\/app\/contents\/([^?]+)/.exec(path);
      if (m) {
        const file = join(repo, m[1]!);
        try { let bytes = readFileSync(file); if (/\.(ya?ml|md)$/.test(file)) bytes = Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n")); return { sha: blobSha(bytes), content: b64(bytes), encoding: "base64" }; } catch { throw new Error("404"); }
      }
      if (path.includes("/git/ref/")) throw new Error("404");
      if (path.startsWith("repos/owner/app/pulls?")) return [];
      throw new Error(`unexpected GET ${path}`);
    },
    send: async (method: string, path: string, body?: { content?: string; tree?: { path: string; mode: string; sha: string }[] }): Promise<unknown> => {
      if (path.endsWith("/git/blobs")) { const b = Buffer.from(body!.content!, "base64"); posted.blobs.push(b); byBlob.set(blobSha(b), b); return { sha: blobSha(b) }; }
      if (path.endsWith("/git/trees")) { posted.treeEntries = body!.tree!; return { sha: "newtree" }; }
      if (path.endsWith("/git/commits")) return { sha: "newcommit" };
      if (path.endsWith("/git/refs")) { posted.refs.push(method); return {}; }
      if (path.endsWith("/pulls")) { posted.prs.push(body); return { number: 7, node_id: "PR_node" }; }
      if (path === "graphql") return {};
      throw new Error(`unexpected ${method} ${path}`);
    },
  } as unknown as GitHub;
  return { gh, posted, upstream };
}

describe("the automatic upgrade", () => {
  it("opens one pull request of official files and records the workflow files that wait for a person", async () => {
    // An older install: an old version, an old prompt, and an old workflow with the owner's cleanup hour.
    const version = join(repo, ".factory/bin/VERSION");
    const realVersion = readFileSync(version, "utf8");
    const prompt = join(repo, ".factory/prompts/builder.md");
    const realPrompt = readFileSync(prompt);
    const wf = join(repo, ".github/workflows/factory-work.yml");
    const realWf = readFileSync(wf);
    writeFileSync(version, "0.0.1 aaaaaaaaaaaa\n");
    writeFileSync(prompt, "old prompt\n");
    writeFileSync(wf, "name: old\n");
    saved.pending = "unset";
    try {
      const { gh, posted } = fakeGitHub({ releaseTag: "v1.0.0" });
      const r = await runUpgrade({ gh, repoDir: repo, defaultBranch: "main" });
      expect(r.pr).toBe(7);
      const paths = posted.treeEntries.map((e) => e.path);
      expect(paths).toContain(".factory/bin/runner.tgz");
      expect(paths).toContain(".factory/bin/VERSION");
      expect(paths).toContain(".factory/prompts/builder.md");
      // GitHub's rule: the factory's app may not write workflow files, so none are in the pull request.
      expect(paths.filter((p) => p.startsWith(".github/workflows/"))).toEqual([]);
      expect(posted.treeEntries.find((e) => e.path === ".factory/bin/bsf")?.mode ?? "100755").toBe("100755");
      expect(posted.refs).toEqual(["POST"]);
      const pending = saved.pending as { files: string[]; version: string; ref: string };
      expect(pending.files).toContain(".github/workflows/factory-work.yml");
      expect(pending.ref).toBe("v1.0.0");
      expect(pending.version).toMatch(/^\d+\.\d+\.\d+/);
      expect((posted.prs[0] as { head: string }).head).toBe("factory/update");
    } finally {
      writeFileSync(version, realVersion); writeFileSync(prompt, realPrompt); writeFileSync(wf, realWf);
    }
  }, 60_000);

  it("changes nothing when the factory is current, and clears nothing it never set", async () => {
    saved.pending = "unset";
    const { gh, posted } = fakeGitHub({ releaseTag: "v1.0.0" });
    const r = await runUpgrade({ gh, repoDir: repo, defaultBranch: "main" });
    expect(r.status).toMatch(/up to date/);
    expect(posted.prs).toEqual([]);
    expect(saved.pending).toBe("unset");
  }, 60_000);

  it("says plainly that there is no release yet", async () => {
    const { gh } = fakeGitHub({ releaseTag: null });
    expect((await runUpgrade({ gh, repoDir: repo, defaultBranch: "main" })).status).toMatch(/no release/);
  });
});

describe("the sandbox's plan", () => {
  function recipe(dir: string, r: object): void {
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    writeFileSync(join(dir, ".factory/sandbox/sandbox.json"), JSON.stringify({ schema: "sandbox/2", runs_on: "ubuntu-24.04", setup: [], services: [], daemons: [], checks: [], env: [], cache_inputs: ["lock.json"], caches: ["~/.cache/x", "node_modules"], ...r }));
  }
  it("uses the recipe's machine and caches, keyed on the files they are built from", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-plan-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      recipe(dir, {});
      writeFileSync(join(dir, "lock.json"), "1");
      execFileSync("git", ["add", "-A"], { cwd: dir });
      const a = planSandbox(dir);
      expect(a.runsOn).toBe('"ubuntu-24.04"');
      expect(a.cachePaths).toEqual(["~/.cache/x", "node_modules"]);
      writeFileSync(join(dir, "lock.json"), "2");
      expect(planSandbox(dir).cacheKey).not.toBe(a.cacheKey);
      recipe(dir, { runs_on: ["self-hosted", "gpu"] });
      expect(planSandbox(dir).runsOn).toBe('["self-hosted","gpu"]');
      const out = planOutput(a);
      expect(out).toMatch(/^runs_on="ubuntu-24.04"$/m);
      expect(out).toMatch(/cache_paths<<bsf_[0-9a-f]+\n~\/\.cache\/x\nnode_modules\nbsf_[0-9a-f]+\n/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("falls back to the plain defaults when there is no recipe", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-plan-"));
    try { expect(planSandbox(dir)).toMatchObject({ runsOn: '"ubuntu-latest"', cachePaths: [], timeoutMinutes: 90 }); } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("allows the time the settings can spend, up to GitHub's six hours", () => {
    expect(jobMinutes({ step_time_budget_sec: 600, max_attempts: 3 })).toBe(80);
    expect(jobMinutes({ step_time_budget_sec: 3600, max_attempts: 3 })).toBe(360);
    expect(jobMinutes({ step_time_budget_sec: 14400, max_attempts: 5 })).toBe(360);
  });
});

describe("mainline failures and conflicts", () => {
  const fake = (runs: unknown[]) => ({ repo: "o/r", get: async () => ({ workflow_runs: runs }) }) as unknown as GitHub;
  it("names the workflow that failed, not the app that owns every workflow", async () => {
    const gh = fake([{ name: "Unit tests", path: ".github/workflows/test.yml", conclusion: "failure" }, { name: "lint", path: ".github/workflows/lint.yml", conclusion: "success" }]);
    expect(await failingWorkflowName(gh, 5, "GitHub Actions")).toBe("Unit tests");
  });
  it("skips the factory's own workflows", async () => {
    expect(await failingWorkflowName(fake([{ name: "factory-check", path: ".github/workflows/factory-check.yml", conclusion: "failure" }]), 5, "GitHub Actions")).toBeNull();
  });
  it("reads again while GitHub is still working out whether a pull request merges", async () => {
    const answers = [{ mergeable: null }, { mergeable: null }, { mergeable: false, mergeable_state: "dirty" }];
    let n = 0;
    const gh = { repo: "o/r", get: async () => answers[Math.min(n++, 2)] } as unknown as GitHub;
    const pr = await readPullSettled(gh, 1, async () => undefined);
    expect(pr.mergeable).toBe(false);
    expect(n).toBe(3);
  });
  it("stops waiting after a few tries", async () => {
    let n = 0;
    const gh = { repo: "o/r", get: async () => { n++; return { mergeable: null }; } } as unknown as GitHub;
    expect((await readPullSettled(gh, 1, async () => undefined)).mergeable).toBeNull();
    expect(n).toBe(5);
  });
});
