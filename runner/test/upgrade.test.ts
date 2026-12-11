import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import {
  AUTO_MERGE_OFF, NO_BRANCH_RULE, githubSaid, UPGRADE_BRANCH, WHAT_TO_DO_AUTO, closeUpgradePr, compareVersions, installedVersion, latestRelease, openOrUpdateUpgradePr, parseManifest, parseVersion, trustedRepository,
  MAJOR_JUMP_SAY, RELEASE_COMMIT_LABEL, applyUpgrade, planUpgrade, releaseCommitFromBody, upgradeBody, workflowChanges, type GitHubReader, type GitHubWriter, type UpgradeResult,
} from "../src/commands/upgrade.js";
import { COMMAND_NEEDS } from "../src/lib/command-needs.js";
import { REPO_ROOT } from "./helpers/role-text.js";

/**
 * The daily upgrade, with a fake GitHub. Nothing here reaches the network:
 * the plan reads GitHub through one `get`, and the pull request is opened
 * through one `get` and one `send`.
 */

const NEW_SHA = "b".repeat(40);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-upgrade-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

/** A repository with the factory installed at a version, and the pin workflow naming the repository it trusts. */
function installed(version: string): void {
  put(".factory/bin/VERSION", `${version} deadbeef\n`);
  put(".github/workflows/factory-runner-pin.yml", "jobs:\n  trusted-source:\n    env:\n      FACTORY_REPOSITORY: acme/factory\n");
}

/** GitHub as the plan sees it: the latest release's tag, and what that tag points at. */
function fakeGitHub(opts: { latest?: string | null; annotated?: boolean; open?: number[]; manifest?: string }): GitHubReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    repo: "me/app",
    calls,
    async get<T>(path: string): Promise<T> {
      calls.push(path);
      if (path.endsWith("/releases/latest")) {
        if (opts.latest === null || opts.latest === undefined) throw new Error("404");
        return { tag_name: opts.latest } as T;
      }
      if (path.includes("/git/ref/tags/")) return { object: opts.annotated === true ? { sha: "c".repeat(40), type: "tag" } : { sha: NEW_SHA, type: "commit" } } as T;
      if (path.includes("/git/tags/")) return { object: { sha: NEW_SHA } } as T;
      if (path.includes("/pulls?")) return (opts.open ?? []).map((number) => ({ number })) as T;
      if (path.includes("/contents/skill/assets/MANIFEST")) {
        if (opts.manifest === undefined) throw new Error("404");
        return { content: Buffer.from(opts.manifest).toString("base64"), encoding: "base64" } as T;
      }
      throw new Error(`unexpected ${path}`);
    },
  };
}

describe("versions", () => {
  it("reads plain versions and candidates, and nothing else", () => {
    expect(parseVersion("1.0.3")).toEqual({ core: [1, 0, 3], rc: null });
    expect(parseVersion("v1.0.3-rc.2")).toEqual({ core: [1, 0, 3], rc: 2 });
    for (const bad of ["main", "1.0", "1.0.3-beta", "", "v1.0.3.1"]) expect(parseVersion(bad), bad).toBeNull();
  });

  it("orders them, a candidate before its release", () => {
    const v = (s: string) => parseVersion(s)!;
    expect(compareVersions(v("1.0.3"), v("1.0.2"))).toBeGreaterThan(0);
    expect(compareVersions(v("1.0.2"), v("1.1.0"))).toBeLessThan(0);
    expect(compareVersions(v("2.0.0"), v("1.9.9"))).toBeGreaterThan(0);
    expect(compareVersions(v("1.0.3-rc.1"), v("1.0.3"))).toBeLessThan(0);
    expect(compareVersions(v("1.0.3"), v("1.0.3-rc.9"))).toBeGreaterThan(0);
    expect(compareVersions(v("1.0.3-rc.2"), v("1.0.3-rc.10"))).toBeLessThan(0);
    expect(compareVersions(v("1.0.3"), v("1.0.3"))).toBe(0);
  });

  it("takes the installed version from the first word of VERSION, and the repository from the pin", () => {
    expect(installedVersion(root)).toBeNull();
    expect(trustedRepository(root)).toBeNull();
    installed("1.0.2");
    expect(installedVersion(root)).toBe("1.0.2");
    expect(trustedRepository(root)).toBe("acme/factory");
  });

  it("reads no repository from a pin file that does not name one, or names something else", () => {
    put(".github/workflows/factory-runner-pin.yml", "env:\n  FACTORY_REPOSITORY: not a repo\n  OTHER: acme/factory\n");
    expect(trustedRepository(root)).toBeNull();
  });
});

describe("the plan", () => {
  it("does nothing when no factory is installed, and says why", async () => {
    const plan = await planUpgrade({ root, gh: fakeGitHub({ latest: "v9.9.9" }) });
    expect(plan.state).toBe("no-factory");
  });

  it("does nothing, and says where to look, when it cannot tell where releases come from", async () => {
    put(".factory/bin/VERSION", "1.0.2 x\n");
    const plan = await planUpgrade({ root, gh: fakeGitHub({ latest: "v9.9.9" }) });
    expect(plan.state).toBe("no-source");
    expect(plan.say).toContain("factory-runner-pin.yml");
    put(".github/workflows/factory-runner-pin.yml", "jobs: {}\n");
    expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v9.9.9" }) })).state).toBe("no-source");
  });

  it("does not take a major jump: it says, in one line, that the setup skill runs its guardrail step again", async () => {
    installed("1.0.3");
    const plan = await planUpgrade({ root, gh: fakeGitHub({ latest: "v2.0.0" }) });
    expect(plan.state).toBe("major");
    expect(plan.say).toBe(MAJOR_JUMP_SAY);
    expect(plan.say).toContain("changes how guardrails work");
    expect(plan.say).not.toContain("\n");
    // A minor or a patch step is still taken.
    expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.1.0" }) })).state).toBe("newer");
  });

  it("does nothing when the newest release is the one installed, or older", async () => {
    installed("1.0.3");
    for (const latest of ["v1.0.3", "v1.0.2"]) {
      expect((await planUpgrade({ root, gh: fakeGitHub({ latest }) })).state, latest).toBe("current");
    }
    expect((await planUpgrade({ root, gh: fakeGitHub({ latest: null }) })).state).toBe("no-release");
  });

  describe("the same version number", () => {
    // The number does not change when the factory does, so the list of installed files is what tells a newer build.
    it("is a newer build when the release installs different files, and says so", async () => {
      installed("1.0.0");
      put(".factory/bin/MANIFEST", "aaa  .factory/bin/VERSION\n");
      const plan = await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.0", manifest: "bbb  .factory/bin/VERSION\n" }) });
      expect(plan).toMatchObject({ state: "newer", tag: "v1.0.0", sha: NEW_SHA });
      expect(plan.say).toContain("newer build of v1.0.0");
    });
    it("is current when the release installs the same files, even if line endings differ", async () => {
      installed("1.0.0");
      put(".factory/bin/MANIFEST", "aaa  .factory/bin/VERSION\n");
      expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.0", manifest: "aaa  .factory/bin/VERSION\r\n" }) })).state).toBe("current");
    });
    it("is current when it cannot tell: no installed list, or the release's list cannot be read", async () => {
      installed("1.0.0");
      expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.0", manifest: "bbb  x\n" }) })).state).toBe("current");
      put(".factory/bin/MANIFEST", "aaa  x\n");
      expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.0" }) })).state).toBe("current");
    });
    it("applies a release that is the same number and a different build, and does nothing for the same build", () => {
      const version = readFileSync(join(REPO_ROOT, "skill/runner/VERSION"), "utf8").trim().split(/\s+/)[0]!;
      installed(version);
      put(".factory/bin/MANIFEST", "aaa  .factory/bin/VERSION\n");
      expect(applyUpgrade({ root, release: REPO_ROOT, sha: NEW_SHA, dryRun: true }).status).toBe("applied");
      put(".factory/bin/MANIFEST", readFileSync(join(REPO_ROOT, "skill/assets/MANIFEST"), "utf8"));
      const same = applyUpgrade({ root, release: REPO_ROOT, sha: NEW_SHA, dryRun: true });
      expect(same.status).toBe("nothing");
      expect(same.say).toContain("this build");
    });
  });

  it("does not move to a candidate", async () => {
    installed("1.0.2");
    expect((await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.3-rc.1" }) })).state).toBe("no-release");
  });

  it("names the newer release and the commit it points at, through an annotated tag too", async () => {
    installed("1.0.2");
    for (const annotated of [false, true]) {
      const plan = await planUpgrade({ root, gh: fakeGitHub({ latest: "v1.0.3", annotated, open: [7] }) });
      expect(plan).toMatchObject({ state: "newer", tag: "v1.0.3", sha: NEW_SHA, repo: "acme/factory", installed: "1.0.2", openPull: 7 });
    }
  });

  it("reads the release from the source repository, the open pull request from this one", async () => {
    installed("1.0.2");
    const gh = fakeGitHub({ latest: "v1.0.3" });
    await planUpgrade({ root, gh });
    expect(gh.calls.find((c) => c.includes("releases/latest"))).toBe("repos/acme/factory/releases/latest");
    expect(gh.calls.find((c) => c.includes("/pulls?"))).toContain(`repos/me/app/pulls?state=open&head=me:${UPGRADE_BRANCH}`);
  });

  it("refuses a commit that is not a full hash", async () => {
    const gh: GitHubReader = {
      repo: "me/app",
      async get<T>(p: string): Promise<T> {
        if (p.endsWith("/releases/latest")) return { tag_name: "v1.0.3" } as T;
        return { object: { sha: "abc", type: "commit" } } as T;
      },
    };
    expect(await latestRelease(gh, "acme/factory")).toBeNull();
  });
});

describe("which workflow files a release changes", () => {
  const line = (hash: string, path: string) => `${hash.repeat(64).slice(0, 64)}  ${path}`;
  const manifest = (...rows: string[]) => `${rows.join("\n")}\n`;

  it("reads a manifest", () => {
    expect([...parseManifest(manifest(line("1", ".factory/bin/VERSION"), "not a line"))]).toEqual([[".factory/bin/VERSION", "1".repeat(64)]]);
  });

  it("lists changed, added and removed workflow files, and only those", () => {
    const before = manifest(line("1", ".github/workflows/a.yml"), line("1", ".github/workflows/b.yml"), line("1", ".github/workflows/gone.yml"), line("1", ".github/bsf/p.md"));
    const after = manifest(line("1", ".github/workflows/a.yml"), line("2", ".github/workflows/b.yml"), line("1", ".github/workflows/new.yml"), line("2", ".github/bsf/p.md"));
    expect(workflowChanges(before, after)).toEqual({ known: true, changed: [".github/workflows/b.yml"], added: [".github/workflows/new.yml"], removed: [".github/workflows/gone.yml"] });
  });

  it("finds none when only prompts changed, and cannot tell without the old manifest", () => {
    const before = manifest(line("1", ".github/workflows/a.yml"), line("1", ".github/bsf/p.md"));
    const after = manifest(line("1", ".github/workflows/a.yml"), line("2", ".github/bsf/p.md"));
    expect(workflowChanges(before, after)).toEqual({ known: true, changed: [], added: [], removed: [] });
    expect(workflowChanges(null, after).known).toBe(false);
  });
});

describe("the pull request text", () => {
  const result = (workflows: UpgradeResult["workflows"]): UpgradeResult => ({
    status: "applied", say: "", from: "1.0.2", to: "1.0.3", written: [".github/bsf/factory-role-spec.md", ".factory/bin/VERSION"], removed: [], executable: [],
    moved: [], kept: [{ path: "models.verifier", label: "verifier model", value: "mine", newDefault: "theirs" }], added: [], policyAdded: [], workflows, problems: [], sha: NEW_SHA, body: "",
  });

  it("says a newer build, not a new release, when the number is the same", () => {
    const body = upgradeBody({ ...result({ known: true, changed: [], added: [], removed: [] }), from: "1.0.0", to: "1.0.0" }, []);
    expect(body).toContain("The factory has a newer build of 1.0.0");
    expect(body).toContain("an older build of 1.0.0");
  });

  it("asks for one thing, Approve, and lists a setting it kept", () => {
    const body = upgradeBody(result({ known: true, changed: [], added: [], removed: [] }), []);
    expect(body).toContain("press Approve");
    expect(body).toContain("ept your choice: verifier model = mine; the new default is theirs");
    expect(body).not.toContain("npx skills update");
  });

  it("names the exact commit the checks compare with, on a line of its own that reads back", () => {
    const body = upgradeBody(result({ known: true, changed: [], added: [], removed: [] }), []);
    expect(body).toContain(`${RELEASE_COMMIT_LABEL}${NEW_SHA}`);
    expect(releaseCommitFromBody(body)).toBe(NEW_SHA);
    expect(releaseCommitFromBody(body.replace(NEW_SHA, "abc"))).toBeNull();
    expect(releaseCommitFromBody(`see Release commit: ${NEW_SHA} here`)).toBeNull();
    expect(upgradeBody({ ...result({ known: true, changed: [], added: [], removed: [] }), sha: null }, [])).not.toContain(RELEASE_COMMIT_LABEL);
  });

  // Seen live: an upgrade deleted the rule pack the repository wrote for its
  // own lint rules, and the next check said those guardrails pointed at nothing.
  it("keeps a rule pack the repository wrote, and removes one an earlier release shipped and this one dropped", () => {
    // A candidate of the release being applied: always older than it, in the same major, whatever number the release has.
    installed(`${readFileSync(join(REPO_ROOT, "skill/runner/VERSION"), "utf8").trim().split(/\s+/)[0]}-rc.1`);
    put(".factory/rules/mine.yaml", "rules: []\n");
    put(".factory/rules/dropped.yaml", "rules: []\n");
    put(".factory/bin/MANIFEST", `${"a".repeat(64)}  .factory/rules/dropped.yaml\n`);
    const dry = applyUpgrade({ root, release: REPO_ROOT, sha: NEW_SHA, dryRun: true });
    expect(dry.status).toBe("applied");
    expect(dry.removed).toContain(".factory/rules/dropped.yaml");
    expect(dry.removed).not.toContain(".factory/rules/mine.yaml");
  });

  it("is refused for a major jump and for a commit that is not a full hash, and writes nothing", () => {
    installed("1.0.3");
    const release = join(root, "release");
    const put2 = (rel: string, text: string): void => {
      mkdirSync(dirname(join(release, rel)), { recursive: true });
      writeFileSync(join(release, rel), text);
    };
    put2("skill/runner/VERSION", "2.0.0 abc\n");
    put2("skill/runner/bsf.mjs", "x\n");
    put2("skill/assets/MANIFEST", "");
    const major = applyUpgrade({ root, release, sha: NEW_SHA, dryRun: true });
    expect(major).toMatchObject({ status: "refused", say: MAJOR_JUMP_SAY, written: [] });
    put2("skill/runner/VERSION", "1.0.4 abc\n");
    expect(applyUpgrade({ root, release, sha: "abc", dryRun: true }).status).toBe("refused");
  });

  it("gives one line with the exact command when workflow files changed, and never says they were updated", () => {
    const body = upgradeBody(result({ known: true, changed: [".github/workflows/factory-gates.yml"], added: [], removed: [] }), []);
    expect(body).toContain("npx skills update -g");
    expect(body.split("\n").filter((l) => l.includes("npx skills update -g")).length).toBe(1);
    expect(body).toMatch(/stay as they are/);
  });

  it("says the same when it cannot tell", () => {
    expect(upgradeBody(result({ known: false, changed: [], added: [], removed: [] }), [])).toContain("npx skills update -g");
  });
});

describe("opening the pull request", () => {
  interface Sent { method: string; path: string; body: Record<string, unknown> }
  function fakeWriter(opts: { open?: boolean; graphql?: (n: number) => unknown; autoMergeAllowed?: boolean }): GitHubWriter & { sent: Sent[] } {
    const sent: Sent[] = [];
    let graphqlCalls = 0;
    return {
      repo: "me/app",
      sent,
      async get<T>(path?: string): Promise<T> {
        if (path === "repos/me/app") return { allow_auto_merge: opts.autoMergeAllowed } as T;
        return (opts.open === true ? [{ number: 5, html_url: "u5", node_id: "N5" }] : []) as T;
      },
      async send<T>(method: string, path: string, body: unknown): Promise<T> {
        sent.push({ method, path, body: body as Record<string, unknown> });
        if (path === "graphql") {
          const r = opts.graphql?.(++graphqlCalls);
          if (r instanceof Error) throw r;
          return (r ?? {}) as T;
        }
        if (method === "POST" && path.endsWith("/pulls")) return { number: 9, html_url: "u9", node_id: "N9" } as T;
        return {} as T;
      },
    };
  }

  it("opens one pull request from the fixed branch and turns on merge-when-ready", async () => {
    const gh = fakeWriter({});
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: "B" });
    expect(r).toMatchObject({ number: 9, created: true, autoMerge: true });
    expect(gh.sent[0]).toMatchObject({ method: "POST", path: "repos/me/app/pulls", body: { head: UPGRADE_BRANCH, base: "main", body: "B" } });
    expect(gh.sent.filter((s) => s.path === "graphql")).toHaveLength(1);
  });

  it("updates the open one instead of opening another", async () => {
    const gh = fakeWriter({ open: true });
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: "B2" });
    expect(r).toMatchObject({ number: 5, created: false });
    expect(gh.sent.some((s) => s.method === "POST" && s.path.endsWith("/pulls"))).toBe(false);
    expect(gh.sent[0]).toMatchObject({ method: "PATCH", path: "repos/me/app/pulls/5" });
  });

  it("tries another merge method when the repository refuses one", async () => {
    const gh = fakeWriter({ graphql: (n) => (n === 1 ? { errors: [{ message: "Squash merge method is not allowed" }] } : {}) });
    expect((await openOrUpdateUpgradePr({ gh, base: "main", body: "B" })).autoMerge).toBe(true);
    expect(gh.sent.filter((s) => s.path === "graphql")).toHaveLength(2);
  });

  // Seen live: an approved pull request with every check done is "clean", and GitHub refuses to wait for it.
  it("merges a pull request that is already ready, because GitHub will not wait for one", async () => {
    const gh = fakeWriter({ graphql: () => ({ errors: [{ message: "Pull request Pull request is in clean status" }] }) });
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: "B" });
    expect(r.autoMerge).toBe(true);
    const merge = gh.sent.find((s) => s.method === "PUT");
    expect(merge?.path).toMatch(/\/pulls\/\d+\/merge$/);
    expect(merge?.body["merge_method"]).toBe("squash");
  });

  it("counts auto-merge already on as on", async () => {
    const gh = fakeWriter({ graphql: () => ({ errors: [{ message: "Pull request Auto merge is already enabled" }] }) });
    expect((await openOrUpdateUpgradePr({ gh, base: "main", body: "B" })).autoMerge).toBe(true);
  });

  it("tells the person to merge it themselves when auto-merge cannot be turned on, and does not bypass anything", async () => {
    const gh = fakeWriter({ graphql: () => ({ errors: [{ message: "Auto merge is not allowed for this repository" }] }) });
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: "B" });
    expect(r.autoMerge).toBe(false);
    expect(r.autoMergeWhy).toContain("not allowed");
    const note = gh.sent.find((s) => s.method === "PATCH");
    // The line the owner acts on now says to press Merge, so the page never says both.
    expect(String(note?.body["body"])).toContain("press Approve, then press Merge");
    expect(String(note?.body["body"])).not.toContain(WHAT_TO_DO_AUTO);
    // Only the pull request and its own auto-merge were touched: no merge call, no branch rule change.
    expect(gh.sent.every((s) => s.path === "graphql" || /\/pulls(\/\d+)?$/.test(s.path))).toBe(true);
  });

  // Seen live: a repository with no branch rule made GitHub refuse, and the page said only "graphql".
  it("gives GitHub's real reason, in plain words, when the branch has no rule", async () => {
    const err = new Error('GitHub request failed: graphql\n{"errors":[{"message":"Pull request Protected branch rules not configured for this branch"}]}\ngh: Pull request Protected branch rules not configured for this branch');
    const gh = fakeWriter({ graphql: () => err });
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: ["intro", WHAT_TO_DO_AUTO].join("\n\n") });
    expect(r.autoMerge).toBe(false);
    expect(r.autoMergeWhy).toBe(NO_BRANCH_RULE);
    expect(String(gh.sent.find((s) => s.method === "PATCH")?.body["body"])).toContain("has no rule");
    expect(githubSaid(new Error("GitHub request failed: graphql\ngh: boom"))).toBe("boom");
  });

  // Seen on a real upgrade: the repository had auto-merge off, and the page said both "that is all" and "merge it yourself", with "graphql" as the reason.
  it("says plainly, at the top, that auto-merge is off in this repository and which setting turns it on", async () => {
    const gh = fakeWriter({ autoMergeAllowed: false });
    const r = await openOrUpdateUpgradePr({ gh, base: "main", body: ["intro", WHAT_TO_DO_AUTO, "rest"].join("\n\n") });
    expect(r).toMatchObject({ autoMerge: false, autoMergeWhy: AUTO_MERGE_OFF });
    expect(gh.sent.filter((s) => s.path === "graphql")).toHaveLength(0);
    const body = String(gh.sent.find((s) => s.method === "PATCH")?.body["body"]);
    expect(body).toContain("press Approve, then press Merge");
    expect(body).toContain("Allow auto-merge");
    expect(body).not.toContain("That is all");
    expect(body.indexOf("press Merge")).toBeLessThan(body.indexOf("rest"));
  });

  it("closes a pull request that is no longer needed, saying why", async () => {
    const gh = fakeWriter({});
    await closeUpgradePr(gh, 5, "1.0.3");
    expect(gh.sent.map((s) => s.method + " " + s.path)).toEqual(["POST repos/me/app/issues/5/comments", "PATCH repos/me/app/pulls/5"]);
    expect(String(gh.sent[0]!.body["body"])).toContain("1.0.3");
  });
});

describe("the upgrade workflow", () => {
  const text = readFileSync(join(REPO_ROOT, "templates/workflows/factory-upgrade.yml"), "utf8");
  const doc = parse(text) as {
    on: Record<string, unknown>;
    permissions?: Record<string, string>;
    jobs: Record<string, { steps: { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }[] }>;
  };
  const steps = Object.values(doc.jobs).flatMap((j) => j.steps);

  it("runs once a day and on request, and reads only by default", () => {
    expect(doc.on).toHaveProperty("schedule");
    expect(doc.on).toHaveProperty("workflow_dispatch");
    expect(doc.permissions).toEqual({ contents: "read", "pull-requests": "read" });
  });

  it("gives every bsf upgrade step the environment the needs table asks for, and the apply step no token", () => {
    const upgrade = steps.filter((s) => /\bbsf upgrade\b/.test(s.run ?? ""));
    expect(upgrade.length).toBeGreaterThanOrEqual(4);
    expect(COMMAND_NEEDS["upgrade"]).toBeDefined();
    for (const s of upgrade) {
      const sub = /bsf upgrade (\w+)/.exec(s.run!)![1]!;
      const local = sub === "apply" || sub === "merge";
      if (local) {
        expect(JSON.stringify(s.env ?? {}), `${sub} must hold no token`).not.toMatch(/TOKEN|secrets\./);
      } else {
        expect(s.env?.["GH_TOKEN"], `${sub} needs GH_TOKEN`).toBeDefined();
      }
    }
  });

  it("never stages a workflow file, and checks that it did not", () => {
    const push = steps.find((s) => /git push/.test(s.run ?? ""))!;
    expect(push.run).not.toMatch(/git add[^\n]*\.github(\/workflows)?(\s|$)/);
    expect(push.run).toMatch(/\.github\/workflows\//);
    expect(push.run).toContain("exit 1");
  });

  it("pins every action to a full commit", () => {
    for (const s of steps) if (s.uses !== undefined && !s.uses.startsWith("./")) expect(s.uses, s.uses).toMatch(/@[0-9a-f]{40}\b/);
  });

  it("hands the apply step the commit the plan found, as data, so the pull request can name it", () => {
    const apply = steps.find((s) => /bsf upgrade apply/.test(s.run ?? ""))!;
    expect(apply.run).toContain('--sha "$SHA"');
    expect(apply.env?.["SHA"]).toBe("${{ steps.plan.outputs.sha }}");
  });

  it("puts nothing a person typed into a shell command", () => {
    expect(text).not.toMatch(/run:[^\n]*\$\{\{\s*(github\.event|inputs)\./);
  });
});
