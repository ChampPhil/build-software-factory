import { describe, it, expect, beforeAll } from "vitest";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { staleLockFiles, runAuditCommand, blockingFindings } from "../src/commands/audit.js";
import type { GitHub as GitHubLike } from "../src/lib/github.js";

/**
 * The staleness check is only worth anything if it agrees with gh-aw's own
 * compiler. So it is tested against a real gh-aw workflow and its real lock
 * file, vendored into the fixtures: unchanged must be clean, and an edit to
 * either half must be caught.
 */

function fixtureDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, "fixtures/ghaw-lock");
    if (existsSync(candidate)) return candidate;
    dir = dirname(dir);
  }
  throw new Error("test/fixtures/ghaw-lock not found");
}

describe("staleLockFiles", () => {
  let root: string;
  let md: string;
  let original: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "audit-"));
    mkdirSync(join(root, ".github/workflows"), { recursive: true });
    cpSync(fixtureDir(), join(root, ".github/workflows"), { recursive: true });
    md = join(root, ".github/workflows/factory-role-probe.md");
    original = readFileSync(md, "utf8");
  });

  it("the fixture really is a matched pair, so a clean result means something", () => {
    const files = readdirSync(join(root, ".github/workflows"));
    expect(files).toContain("factory-role-probe.md");
    expect(files).toContain("factory-role-probe.lock.yml");
    expect(readFileSync(join(root, ".github/workflows/factory-role-probe.lock.yml"), "utf8"))
      .toContain("gh-aw-metadata");
  });

  it("reports nothing for an unmodified pair", async () => {
    writeFileSync(md, original);
    expect(await staleLockFiles(root, ".github/workflows")).toHaveLength(0);
  });

  it("catches an edit to the prompt, which is the body half", async () => {
    writeFileSync(md, `${original}\nOne extra instruction the compiler never saw.\n`);
    const findings = await staleLockFiles(root, ".github/workflows");
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("lock_file_stale");
    expect(findings[0]?.detail).toContain("body");
  });

  it("catches an edit to the frontmatter, which is the configuration half", async () => {
    writeFileSync(md, original.replace(/^---\n/, "---\ntimeout-minutes: 45\n"));
    const findings = await staleLockFiles(root, ".github/workflows");
    expect(findings[0]?.detail).toContain("frontmatter");
  });

  it("reports a source that has never been compiled", async () => {
    writeFileSync(md, original);
    const lock = join(root, ".github/workflows/factory-role-probe.lock.yml");
    const keep = readFileSync(lock, "utf8");
    rmSync(lock);
    const findings = await staleLockFiles(root, ".github/workflows");
    expect(findings[0]?.kind).toBe("lock_file_missing");
    writeFileSync(lock, keep);
  });

  it("does not use timestamps, which a fresh clone would make useless", async () => {
    // Touching the source without changing it must stay clean: git does not
    // preserve mtimes, so an mtime check would cry stale on every checkout.
    writeFileSync(md, original);
    expect(await staleLockFiles(root, ".github/workflows")).toHaveLength(0);
  });
});

describe("the App-rename check", () => {
  const gh = (slug: string | null): GitHubLike =>
    ({
      repo: "owner/repo",
      get: async (path: string) => {
        if (path === "app") {
          if (slug === null) throw new Error("not the App");
          return { slug };
        }
        if (path.includes("/check-runs")) return { check_runs: [] };
        if (path.includes("/commits/")) return { parents: [], commit: { message: "x" } };
        if (path.startsWith("search/issues")) return { total_count: 1, items: [{ number: 1 }] };
        throw new Error(`unexpected ${path}`);
      },
    }) as unknown as GitHubLike;

  it("says nothing when the configured login matches the App", async () => {
    const r = await runAuditCommand({
      gh: gh("factory-bsf"),
      commit: "abc1234",
      root: "/nonexistent",
      configuredAppLogins: ["factory-bsf[bot]"],
    });
    expect(r.findings.filter((f) => f.kind === "app_login_stale")).toHaveLength(0);
  });

  it("reports a rename, because the slug changes with the name", async () => {
    // Renaming the App in GitHub's settings changes its slug and therefore
    // its login. Nothing breaks loudly — the [bot] suffix check still stops
    // an App approval counting as a human's — but an App's request for
    // changes stops being read as a gate signal.
    const r = await runAuditCommand({
      gh: gh("build-software-factory-bsf-fixtures"),
      commit: "abc1234",
      root: "/nonexistent",
      configuredAppLogins: ["factory-bsf[bot]"],
    });
    const f = r.findings.find((x) => x.kind === "app_login_stale");
    expect(f?.detail).toContain("build-software-factory-bsf-fixtures[bot]");
    expect(f?.detail).toContain("Renaming a GitHub App changes its slug");
  });

  it("reports an unset variable rather than assuming it is fine", async () => {
    const r = await runAuditCommand({
      gh: gh("factory-bsf"),
      commit: "abc1234",
      root: "/nonexistent",
      configuredAppLogins: [],
    });
    expect(r.findings.find((x) => x.kind === "app_login_stale")?.detail).toContain(
      "FACTORY_APP_LOGINS was not passed to this step",
    );
  });

  it("says nothing when running as a user, where there is no App to ask about", async () => {
    const r = await runAuditCommand({
      gh: gh(null),
      commit: "abc1234",
      root: "/nonexistent",
      configuredAppLogins: ["factory-bsf[bot]"],
    });
    expect(r.findings.filter((f) => f.kind === "app_login_stale")).toHaveLength(0);
  });
});

describe("a lock file with no gh-aw metadata", () => {
  it("is named as uncompiled-by-an-older-gh-aw, not reported as drift", async () => {
    // The extractor returns "" rather than null for a lock file with no
    // metadata comment, so a null-only check fell through to the hash
    // comparison. Both verdicts are "do not trust this lock file", but only
    // one of them tells the user why.
    const dir = mkdtempSync(join(tmpdir(), "bsf-lock-"));
    const wf = join(dir, ".github/workflows");
    mkdirSync(wf, { recursive: true });
    writeFileSync(join(wf, "factory-role-spec.md"), "---\non: issues\n---\n\nA prompt.\n");
    writeFileSync(join(wf, "factory-role-spec.lock.yml"), "name: x\non: {}\njobs: {}\n");
    const findings = await staleLockFiles(dir, ".github/workflows");
    expect(findings).toHaveLength(1);
    expect(findings[0]?.detail).toContain("no gh-aw-metadata hashes");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("a commit that arrived through a merged pull request", () => {
  // The gates run on the PR's head. A merge, squash or rebase commit is a new
  // commit that no check ever reports on, so the audit has to read the head.
  const MERGE = "m".repeat(40);
  const HEAD = "h".repeat(40);
  const gh = (headRuns: { name: string; conclusion: string | null; status?: string }[], opts: { parents?: number; prs?: unknown } = {}): GitHubLike =>
    ({
      repo: "owner/repo",
      get: async (path: string) => {
        if (path === "app") throw new Error("not the App");
        if (path.includes(`/commits/${MERGE}/check-runs`)) return { check_runs: [] };
        if (path.includes(`/commits/${HEAD}/check-runs`)) return { check_runs: headRuns };
        if (path.includes(`/commits/${MERGE}/pulls`)) {
          return opts.prs ?? [{ number: 31, merged_at: "2026-11-22T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }];
        }
        if (path.includes(`/commits/${MERGE}`)) return { parents: Array.from({ length: opts.parents ?? 2 }, (_, i) => ({ sha: `p${i}` })), commit: { message: "Merge pull request #31" } };
        if (path.startsWith("search/issues")) return { total_count: 0, items: [] };
        throw new Error(`unexpected ${path}`);
      },
    }) as unknown as GitHubLike;
  const audit = (g: GitHubLike) =>
    runAuditCommand({
      gh: g,
      commit: MERGE,
      root: "/nonexistent",
      configuredAppLogins: ["factory-bsf[bot]"],
      // The retry must not really sleep in a unit test.
      waitMs: async () => {},
    });
  const green = [
    { name: "factory/gates", conclusion: "success" },
    { name: "factory/policy", conclusion: "success" },
  ];

  it("finds the gates on the PR's head, so a normal merge is not reported as a bypass", async () => {
    const r = await audit(gh(green));
    expect(r.findings.filter((f) => f.kind === "gate_not_run" || f.kind === "direct_push")).toEqual([]);
  });

  it("works for a squash merge, which has one parent", async () => {
    const r = await audit(gh(green, { parents: 1 }));
    expect(r.findings.filter((f) => f.kind === "gate_not_run" || f.kind === "direct_push")).toEqual([]);
  });

  it("still reports a gate that failed on the head the PR merged with", async () => {
    const r = await audit(gh([{ name: "factory/gates", conclusion: "failure" }, { name: "factory/policy", conclusion: "success" }]));
    expect(r.findings.map((f) => f.kind)).toContain("gate_failed_but_merged");
  });

  it("still reports a gate that never ran on the PR at all", async () => {
    const r = await audit(gh([{ name: "factory/policy", conclusion: "success" }]));
    expect(r.findings.some((f) => f.kind === "gate_not_run" && f.detail.startsWith("factory/gates"))).toBe(true);
  });

  it("does not call a check that has not concluded a failure", async () => {
    // The live install's factory-audit failed on every push, six for six,
    // because factory/policy sits at in_progress forever on a private
    // repository on GitHub Free — a check can be reported there but never
    // required. Reading "has not concluded" as "concluded badly" meant the
    // one signal worth having, a commit that really bypassed the gates, was
    // buried under a red run on every merge.
    const r = await audit(
      gh([
        { name: "factory/gates", conclusion: "success", status: "completed" },
        { name: "factory/policy", conclusion: null, status: "in_progress" },
      ]),
    );
    expect(r.findings.map((f) => f.kind)).not.toContain("gate_failed_but_merged");
    expect(r.findings.some((f) => f.kind === "gate_pending" && f.detail.startsWith("factory/policy"))).toBe(true);
    expect(blockingFindings(r.findings)).toEqual([]);
  });

  it("says it could not confirm, rather than accusing, when GitHub has not linked the PR yet", async () => {
    // This audit is triggered by the very merge it is auditing, and GitHub
    // links a commit to its pull request a moment later. Asking once and
    // believing the first empty answer reported that the gates had never run
    // on a commit whose gates had passed seconds earlier.
    const r = await audit(gh(green, { prs: [] }));
    expect(blockingFindings(r.findings)).toEqual([]);
    expect(r.findings.some((f) => f.kind === "unconfirmed")).toBe(true);
  });

  it("asks again before giving up on the association", async () => {
    let calls = 0;
    const flaky = {
      repo: "owner/repo",
      get: async (path: string) => {
        if (path === "app") throw new Error("not the App");
        if (path.includes(`/commits/${MERGE}/check-runs`)) return { check_runs: [] };
        if (path.includes(`/commits/${HEAD}/check-runs`)) return { check_runs: green };
        if (path.includes(`/commits/${MERGE}/pulls`)) {
          calls += 1;
          // Empty the first time, as GitHub really answers just after a merge.
          return calls === 1 ? [] : [{ number: 31, merged_at: "2026-11-22T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }];
        }
        if (path.includes(`/commits/${MERGE}`)) return { parents: [{ sha: "p0" }], commit: { message: "Squash" } };
        if (path.startsWith("search/issues")) return { total_count: 0, items: [] };
        throw new Error(`unexpected ${path}`);
      },
    } as unknown as GitHubLike;
    const r = await audit(flaky);
    expect(calls).toBeGreaterThan(1);
    expect(blockingFindings(r.findings)).toEqual([]);
    expect(r.findings.map((f) => f.kind)).not.toContain("gate_not_run");
  });

  it("a real bypass still fails the audit", async () => {
    const r = await audit(gh([{ name: "factory/gates", conclusion: "failure", status: "completed" }, { name: "factory/policy", conclusion: "success", status: "completed" }]));
    expect(blockingFindings(r.findings).map((f) => f.kind)).toContain("gate_failed_but_merged");
  });

  it("still reports a one-parent commit that no merged PR brought in", async () => {
    const r = await audit(gh(green, { parents: 1, prs: [] }));
    expect(r.findings.map((f) => f.kind)).toContain("direct_push");
  });

  it("does not fail the audit when factory/policy is missing on an unprotected branch and factory/gates passed", async () => {
    const unprotected = {
      repo: "owner/repo",
      get: async (path: string) => {
        if (path === "app") throw new Error("not the App");
        if (path === "repos/owner/repo") return { default_branch: "main" };
        if (path === "repos/owner/repo/branches/main") return { name: "main", protected: false };
        if (path.includes(`/commits/${MERGE}/check-runs`)) return { check_runs: [] };
        if (path.includes(`/commits/${HEAD}/check-runs`)) {
          return { check_runs: [{ name: "factory/gates", conclusion: "success", status: "completed" }] };
        }
        if (path.includes(`/commits/${MERGE}/pulls`)) {
          return [{ number: 70, merged_at: "2026-11-30T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }];
        }
        if (path.includes(`/commits/${MERGE}`)) return { parents: [{ sha: "p0" }], commit: { message: "Squash #70" } };
        if (path.startsWith("search/issues")) return { total_count: 0, items: [] };
        throw new Error(`unexpected ${path}`);
      },
    } as unknown as GitHubLike;
    const r = await audit(unprotected);
    expect(r.findings.some((f) => f.kind === "policy_not_required")).toBe(true);
    expect(blockingFindings(r.findings)).toEqual([]);
  });

  it("still fails the audit when factory/policy is missing on a branch that requires it", async () => {
    const enforced = {
      repo: "owner/repo",
      get: async (path: string) => {
        if (path === "app") throw new Error("not the App");
        if (path === "repos/owner/repo") return { default_branch: "main" };
        if (path === "repos/owner/repo/branches/main") {
          return {
            name: "main",
            protected: true,
            protection: { enabled: true, required_status_checks: { contexts: ["factory/gates", "factory/policy"] } },
          };
        }
        if (path.includes(`/commits/${MERGE}/check-runs`)) return { check_runs: [] };
        if (path.includes(`/commits/${HEAD}/check-runs`)) {
          return { check_runs: [{ name: "factory/gates", conclusion: "success", status: "completed" }] };
        }
        if (path.includes(`/commits/${MERGE}/pulls`)) {
          return [{ number: 70, merged_at: "2026-11-30T00:00:00Z", merge_commit_sha: MERGE, head: { sha: HEAD } }];
        }
        if (path.includes(`/commits/${MERGE}`)) return { parents: [{ sha: "p0" }], commit: { message: "Squash #70" } };
        if (path.startsWith("search/issues")) return { total_count: 0, items: [] };
        throw new Error(`unexpected ${path}`);
      },
    } as unknown as GitHubLike;
    const r = await audit(enforced);
    expect(blockingFindings(r.findings).some((f) => f.kind === "gate_not_run" && f.detail.startsWith("factory/policy"))).toBe(true);
  });
});
