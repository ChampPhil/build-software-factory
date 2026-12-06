import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { withSecureOrigin } from "../src/commands/browser-host.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import {
  factoryPaths, checksToDrop, formatPlan, removeLocalFactory, removeLocalFactoryBranches,
  isFactoryIssueForm, isFactoryBranchName, isFactoryTrackingName, stripFactoryDependabot, dataRepoFromFactoryYaml,
  FACTORY_SECRETS, KEPT_SECRETS, applyUninstall, planUninstall,
  isFactorySurvey, factorySurveyFiles, hasOtherGhAwWorkflows, listFactoryWorktrees, removeFactoryWorktrees,
  stripGhAwGitattributes, stripFactoryLineEndings, stripFactoryPlaywrightConfig, FACTORY_DISABLED_FEATURES, GHAW_ACTIONS_LOCK,
  type UninstallPlan, type InstallRecord,
} from "../src/commands/uninstall.js";
import { renderSurvey } from "../src/commands/setup-shapes.js";
import type { GitHub } from "../src/lib/github.js";

/**
 * Nobody installs something into their repository that they cannot get out
 * again, and "how do I remove this?" is the first question a careful
 * developer asks. The shape that matters: uninstall takes the machinery out
 * and leaves everything the factory built, because the merged pull requests,
 * the commits and the run history are the repository's, not the factory's.
 */

const record = (over: Partial<InstallRecord> = {}): InstallRecord => ({
  schema: "install-record/1",
  branch_protection_existed: false,
  added_checks: ["factory/gates", "factory/policy"],
  created_labels: [],
  recorded_at: "2026-11-24T00:00:00Z",
  ...over,
});

describe("what uninstall removes", () => {
  it("takes the machinery and leaves the work", () => {
    const files = factoryPaths([
      ".factory/bin/bsf",
      ".factory/definition/factory.yaml",
      ".github/workflows/factory-run.lock.yml",
      ".github/workflows/factory-intake.lock.yml",
      // A form is not removed by filename. The repository may already have had one.
      ".github/ISSUE_TEMPLATE/bug.yml",
      "src/index.js",
      ".github/workflows/ci.yml",
      "docs/how-we-work.md",
    ]);
    expect(files).toEqual([
      ".factory/bin/bsf",
      ".factory/definition/factory.yaml",
      ".github/workflows/factory-run.lock.yml",
      ".github/workflows/factory-intake.lock.yml",
    ]);
  });

  it("never touches a workflow that merely starts with the same letters", () => {
    expect(factoryPaths([".github/workflows/factorial-build.yml"])).toEqual([]);
  });
});

describe("the pieces setup added under ordinary names", () => {
  const forms = join(dirname(fileURLToPath(import.meta.url)), "../../templates/issue-forms");

  it("recognises the forms setup copies, and leaves a form the repository already had", () => {
    const feature = readFileSync(join(forms, "feature.yml"), "utf8");
    const bug = readFileSync(join(forms, "bug.yml"), "utf8");
    const harden = readFileSync(join(forms, "harden.yml"), "utf8");
    const tidy = readFileSync(join(forms, "tidy.yml"), "utf8");
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/feature.yml", feature)).toBe(true);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/bug.yml", bug)).toBe(true);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/harden.yml", harden)).toBe(true);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/tidy.yml", tidy)).toBe(true);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/config.yml", "blank_issues_enabled: true\n")).toBe(true);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/bug.yml", "name: Bug\ndescription: Something our customers reported.\n")).toBe(false);
    expect(isFactoryIssueForm(".github/ISSUE_TEMPLATE/config.yml", "blank_issues_enabled: false\n")).toBe(false);
  });

  it("drops the runner entry and keeps the repository's other Dependabot entries", () => {
    const own = [
      "version: 2",
      "updates:",
      "  - package-ecosystem: npm",
      "    directory: /",
      "    schedule:",
      "      interval: weekly",
      "  # Added by the factory: opens a pull request when a new runner release is",
      "  # published. Only the runner; your other dependencies are not touched.",
      "  - package-ecosystem: github-actions",
      "    directory: /",
      "    labels:",
      "      - factory-runner-upgrade",
      '    commit-message:',
      '      prefix: "Upgrade the factory runner"',
      "",
    ].join("\n");
    const stripped = stripFactoryDependabot(own);
    expect(stripped.removed).toBe(true);
    expect(stripped.text).toContain("package-ecosystem: npm");
    expect(stripped.text).not.toContain("factory-runner-upgrade");
    expect(stripped.text).not.toContain("Added by the factory");
  });

  it("deletes a Dependabot file that only existed to track the runner", () => {
    const only = [
      "version: 2",
      "updates:",
      "  # Added by the factory: opens a pull request when a new runner release is",
      "  # published. Only the runner; your other dependencies are not touched.",
      "  - package-ecosystem: github-actions",
      '    commit-message:',
      '      prefix: "Upgrade the factory runner"',
      "",
    ].join("\n");
    expect(stripFactoryDependabot(only)).toEqual({ text: "", removed: true });
    expect(stripFactoryDependabot("version: 2\nupdates:\n  - package-ecosystem: npm\n")).toEqual({
      text: "version: 2\nupdates:\n  - package-ecosystem: npm\n",
      removed: false,
    });
  });

  it("reads the private data repository from factory.yaml", () => {
    expect(dataRepoFromFactoryYaml("data:\n  location: same_repo\n  repo: null\n")).toBe(null);
    expect(dataRepoFromFactoryYaml("data:\n  location: repo\n  repo: owner/factory-data\n")).toBe("owner/factory-data");
  });
});

describe("factory branches on this computer", () => {
  it("names a factory branch and a bookmark, and skips everything else", () => {
    expect(isFactoryBranchName("factory/setup")).toBe(true);
    expect(isFactoryBranchName("factory/fix-login")).toBe(true);
    expect(isFactoryBranchName("main")).toBe(false);
    expect(isFactoryBranchName("factory")).toBe(false);
    expect(isFactoryTrackingName("origin/factory/setup")).toBe(true);
    expect(isFactoryTrackingName("origin/main")).toBe(false);
  });

  it("deletes local factory branches and bookmarks, and leaves the one checked out", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-branches-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: "ignore" });
    git("init", "--quiet", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    writeFileSync(join(root, "README.md"), "keep\n");
    git("add", "README.md");
    git("commit", "--quiet", "-m", "init");
    git("branch", "factory/setup");
    git("branch", "factory/fix-login");
    git("update-ref", "refs/remotes/origin/factory/setup", "HEAD");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-b", "factory/uninstall");

    const removed = removeLocalFactoryBranches(root);
    expect(removed.deletedLocal).toEqual(["factory/fix-login", "factory/setup"]);
    expect(removed.deletedTracking).toEqual(["origin/factory/setup"]);
    expect(removed.keptCurrent).toBe("factory/uninstall");
    const left = execFileSync("git", ["-C", root, "branch"], { encoding: "utf8" });
    expect(left).toContain("factory/uninstall");
    expect(left).toContain("main");
    expect(left).not.toContain("factory/setup");
    expect(left).not.toContain("factory/fix-login");
    const bookmarks = execFileSync("git", ["-C", root, "branch", "-r"], { encoding: "utf8" });
    expect(bookmarks).toContain("origin/main");
    expect(bookmarks).not.toContain("origin/factory/setup");

    rmSync(root, { recursive: true, force: true });
  });
});

describe("the folder on this computer", () => {
  it("deletes .factory/, including files that were never committed", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-"));
    mkdirSync(join(root, ".factory", "bin"), { recursive: true });
    mkdirSync(join(root, ".factory", "sandbox"), { recursive: true });
    writeFileSync(join(root, ".factory", "bin", "bsf"), "launcher");
    writeFileSync(join(root, ".factory", ".setup-state.json"), "{}");
    writeFileSync(join(root, ".factory", "sandbox", "local.json"), "{}");
    writeFileSync(join(root, "README.md"), "keep");

    expect(removeLocalFactory(root)).toBe(join(root, ".factory"));
    expect(existsSync(join(root, ".factory"))).toBe(false);
    expect(existsSync(join(root, "README.md"))).toBe(true);
    expect(removeLocalFactory(root)).toBe(null);

    rmSync(root, { recursive: true, force: true });
  });
});

describe("branch protection", () => {
  it("removes only the checks the factory added", () => {
    // A check somebody else added is theirs. sync-settings only ever adds, so
    // whatever the factory put there is identified by name and nothing else
    // is disturbed.
    const drop = checksToDrop(record(), ["build", "factory/gates", "factory/policy", "lint"]);
    expect(drop).toEqual(["factory/gates", "factory/policy"]);
  });

  it("falls back to the known names when there is no install record", () => {
    expect(checksToDrop(null, ["factory/gates", "build"])).toEqual(["factory/gates"]);
  });

  it("leaves a check the record does not claim", () => {
    const drop = checksToDrop(record({ added_checks: ["factory/gates"] }), ["factory/gates", "factory/policy"]);
    expect(drop).toEqual(["factory/gates"]);
  });
});

describe("what it says to the person", () => {
  const plan = (over: Partial<UninstallPlan> = {}): UninstallPlan => ({
    files: [".factory/bin/bsf"],
    labels: ["factory:accept"],
    checksToDrop: ["factory/gates"],
    dropProtectionEntirely: false,
    dataRef: "kept",
    appInstallationId: 42,
    appSettingsUrl: "https://github.com/settings/installations/42",
    secrets: [...FACTORY_SECRETS],
    variables: ["FACTORY_APP_ID"],
    dependabot: { action: "keep" },
    rewrites: [],
    caches: [],
    localHook: false,
    localHookAgents: [],
    dataRepo: null,
    localBranches: [],
    trackingBranches: [],
    currentFactoryBranch: null,
    worktrees: [],
    leftForYou: ["Uninstall the GitHub App."],
    ...over,
  });

  it("promises plainly that the work survives", () => {
    const out = formatPlan(plan(), false);
    expect(out).toContain("Your pull requests, commits and issues are untouched");
    expect(out).toContain("Keeping the run record");
    expect(out).toContain("Would remove the .factory/ folder on this computer");
  });

  it("names the secrets it removes and the Anthropic key it keeps", () => {
    const planned = formatPlan(plan(), false);
    expect(planned).toMatch(/Would remove the factory's Actions secrets and variables: .*FACTORY_SANDBOX_ENV/);
    expect(planned).not.toMatch(/Would remove the factory's Actions secrets[^\n]*ANTHROPIC_API_KEY/);
    expect(planned).toContain("Would keep ANTHROPIC_API_KEY on the repository");
    expect(formatPlan(plan(), true)).toContain("Kept ANTHROPIC_API_KEY on the repository");
  });

  it("says the folder on this computer was removed once it has run, without saving a backup copy", () => {
    const out = formatPlan(plan(), true);
    expect(out).toContain("Removed the .factory/ folder on this computer");
    expect(out).not.toMatch(/copy of those files/i);
    expect(formatPlan(plan(), false)).not.toMatch(/copy of those files/i);
  });

  it("says what is left for a person, since the App is not ours to remove", () => {
    expect(formatPlan(plan(), true)).toContain("Uninstall the GitHub App.");
  });

  it("is explicit when the run history really is being deleted", () => {
    expect(formatPlan(plan({ dataRef: "purged" }), true)).toContain("refs/factory/media");
  });

  it("reads as a plan, not as a result, until it has run", () => {
    expect(formatPlan(plan(), false)).toContain("Would remove");
    expect(formatPlan(plan(), true)).toContain("Removed");
  });
});

describe("which Actions secrets uninstall deletes and which it leaves", () => {
  /** A GitHub client that records what was deleted and answers no read, as a repo with nothing set would. */
  const fakeGh = (): { gh: GitHub; deleted: string[] } => {
    const deleted: string[] = [];
    const gh = {
      repo: "o/r",
      get: async () => {
        throw new Error("404");
      },
      send: async (method: string, path: string) => {
        if (method === "DELETE") deleted.push(path);
        return undefined;
      },
    } as unknown as GitHub;
    return { gh, deleted };
  };

  it("lists FACTORY_SANDBOX_ENV as the factory's own and ANTHROPIC_API_KEY as kept", () => {
    // The sandbox env is a copy of the developer's .env; it holds real credentials and has no other use.
    expect(FACTORY_SECRETS).toContain("FACTORY_SANDBOX_ENV");
    // The Anthropic key may predate the factory and be used elsewhere.
    expect(FACTORY_SECRETS).not.toContain("ANTHROPIC_API_KEY");
    expect(KEPT_SECRETS).toEqual(["ANTHROPIC_API_KEY"]);
  });

  it("deletes FACTORY_SANDBOX_ENV and the App keys, and never touches ANTHROPIC_API_KEY", async () => {
    const { gh, deleted } = fakeGh();
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-secrets-"));
    try {
      const plan = await planUninstall({ gh, root, branch: "main", files: [] });
      expect(plan.secrets).toContain("FACTORY_SANDBOX_ENV");
      expect(plan.secrets).not.toContain("ANTHROPIC_API_KEY");
      await applyUninstall(gh, "main", plan);
      const secrets = deleted.filter((p) => p.includes("/actions/secrets/")).map((p) => p.split("/").pop());
      expect(secrets).toContain("FACTORY_SANDBOX_ENV");
      expect(secrets).toContain("FACTORY_APP_PRIVATE_KEY");
      expect(secrets).not.toContain("ANTHROPIC_API_KEY");
      expect(deleted.some((p) => p.includes("ANTHROPIC"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("tells the person the Anthropic key was left, and how to remove it if it was the factory's alone", async () => {
    const { gh } = fakeGh();
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-note-"));
    try {
      const plan = await planUninstall({ gh, root, branch: "main", files: [] });
      const note = plan.leftForYou.find((l) => l.includes("ANTHROPIC_API_KEY")) ?? "";
      expect(note).toMatch(/left on the repository/);
      expect(note).toMatch(/may have been there before the factory/);
      expect(note).toMatch(/console\.anthropic\.com/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the survey setup leaves at the repository root", () => {
  const survey = renderSurvey({}, null);
  const surveyJson = JSON.stringify({ schema: "survey/1", coverage: "x" });

  it("recognises the factory's assessment.md and assessment.json", () => {
    expect(isFactorySurvey("assessment.md", survey)).toBe(true);
    expect(isFactorySurvey("assessment.md", survey.replace(/\n/g, "\r\n"))).toBe(true);
    expect(isFactorySurvey("assessment.json", surveyJson)).toBe(true);
  });

  it("leaves a document of the same name that is somebody's own", () => {
    expect(isFactorySurvey("assessment.md", "# Assessment of the Q3 vendors\n\n## Summary\n")).toBe(false);
    // A "Survey" with only some of the factory's headings is not the factory's.
    expect(isFactorySurvey("assessment.md", "# Survey\n\n## Coverage\n\nhello\n")).toBe(false);
    expect(isFactorySurvey("assessment.json", JSON.stringify({ schema: "something/2" }))).toBe(false);
    expect(isFactorySurvey("assessment.json", "[1, 2")).toBe(false);
    expect(isFactorySurvey("notes.md", survey)).toBe(false);
  });

  it("finds them whether or not git tracks them, and puts them in the plan's files", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-survey-"));
    try {
      writeFileSync(join(root, "assessment.md"), survey);
      writeFileSync(join(root, "assessment.json"), surveyJson);
      expect(factorySurveyFiles(root)).toEqual(["assessment.md", "assessment.json"]);
      const gh = { repo: "o/r", get: async () => { throw new Error("404"); }, send: async () => undefined } as unknown as GitHub;
      const plan = await planUninstall({ gh, root, branch: "main", files: [] });
      expect(plan.files).toEqual(expect.arrayContaining(["assessment.md", "assessment.json"]));

      writeFileSync(join(root, "assessment.md"), "# My own assessment\n");
      expect(factorySurveyFiles(root)).toEqual(["assessment.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the labels setup and gh-aw add", () => {
  const ghWithLabels = (names: string[]): { gh: GitHub; deleted: string[] } => {
    const deleted: string[] = [];
    const gh = {
      repo: "o/r",
      get: async (path: string) => {
        if (path.includes("/labels")) return names.map((name) => ({ name }));
        throw new Error("404");
      },
      send: async (method: string, path: string) => {
        if (method === "DELETE" && path.includes("/labels/")) deleted.push(decodeURIComponent(path.split("/labels/")[1] ?? ""));
        return undefined;
      },
    } as unknown as GitHub;
    return { gh, deleted };
  };
  const root = () => mkdtempSync(join(tmpdir(), "bsf-uninstall-labels-"));

  it("deletes factory-setup-agent and agentic-workflows, and leaves labels it does not own", async () => {
    const { gh, deleted } = ghWithLabels(["bug", "factory:accept", "factory-runner-upgrade", "factory-setup-agent", "agentic-workflows", "help wanted"]);
    const dir = root();
    try {
      const plan = await planUninstall({ gh, root: dir, branch: "main", files: [".github/workflows/factory-setup.lock.yml"] });
      await applyUninstall(gh, "main", plan);
      expect(deleted.sort()).toEqual(["agentic-workflows", "factory-runner-upgrade", "factory-setup-agent", "factory:accept"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps agentic-workflows when the repository has gh-aw workflows of its own, and says so", async () => {
    const { gh, deleted } = ghWithLabels(["agentic-workflows", "factory-setup-agent"]);
    const dir = root();
    try {
      const plan = await planUninstall({
        gh, root: dir, branch: "main",
        files: [".github/workflows/factory-setup.lock.yml", ".github/workflows/daily-triage.lock.yml"],
      });
      await applyUninstall(gh, "main", plan);
      expect(deleted).toEqual(["factory-setup-agent"]);
      expect(plan.leftForYou.some((l) => /agentic-workflows.*actions-lock.json are kept/.test(l))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tells the factory's own gh-aw workflows from anyone else's", () => {
    expect(hasOtherGhAwWorkflows([".github/workflows/factory-role-triage.lock.yml"])).toBe(false);
    expect(hasOtherGhAwWorkflows([".github/workflows/ci.yml", ".github/workflows/factory-x.lock.yml"])).toBe(false);
    expect(hasOtherGhAwWorkflows([".github/workflows/daily-triage.lock.yml"])).toBe(true);
  });
});

describe("extra git worktrees tied to the factory", () => {
  /** A repository with one commit, and a folder beside it to hold worktrees. */
  const repo = (): { root: string; side: string; git: (...a: string[]) => string } => {
    const base = mkdtempSync(join(tmpdir(), "bsf-uninstall-wt-"));
    const root = join(base, "repo");
    mkdirSync(root);
    const git = (...a: string[]): string => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    git("init", "--quiet", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    writeFileSync(join(root, "README.md"), "keep\n");
    git("add", "-A");
    git("commit", "--quiet", "-m", "init");
    return { root, side: base, git };
  };
  const names = (list: readonly { path: string }[]): string[] => list.map((w) => w.path.split(/[\\/]/).pop() ?? "").sort();

  it("lists a worktree with a factory/ branch out and one inside .factory/, and no other", () => {
    const { root, side, git } = repo();
    try {
      git("worktree", "add", "-b", "factory/setup", join(side, "wt-factory"));
      git("worktree", "add", "-b", "feature/mine", join(side, "wt-mine"));
      mkdirSync(join(root, ".factory"));
      git("worktree", "add", "-b", "scratch", join(root, ".factory", "wt-inside"));
      const found = listFactoryWorktrees(root);
      expect(names(found)).toEqual(["wt-factory", "wt-inside"]);
      expect(found.find((w) => w.path.endsWith("wt-factory"))?.branch).toBe("factory/setup");
    } finally {
      rmSync(side, { recursive: true, force: true });
    }
  });

  it("does not list the checkout it is run from, even when that is a linked worktree", () => {
    const { root, side, git } = repo();
    try {
      const linked = join(side, "wt-factory");
      git("worktree", "add", "-b", "factory/setup", linked);
      expect(names(listFactoryWorktrees(linked))).toEqual([]);
      expect(names(listFactoryWorktrees(root))).toEqual(["wt-factory"]);
    } finally {
      rmSync(side, { recursive: true, force: true });
    }
  });

  it("removes the clean ones, keeps one with uncommitted work and says why, and frees the branch", () => {
    const { root, side, git } = repo();
    try {
      git("worktree", "add", "-b", "factory/clean", join(side, "wt-clean"));
      git("worktree", "add", "-b", "factory/dirty", join(side, "wt-dirty"));
      git("worktree", "add", "-b", "feature/mine", join(side, "wt-mine"));
      writeFileSync(join(side, "wt-dirty", "unsaved.txt"), "somebody's work\n");
      const out = removeFactoryWorktrees(root);
      expect(names(out.removed.map((path) => ({ path })))).toEqual(["wt-clean"]);
      expect(out.kept.map((k) => k.path.split(/[\\/]/).pop())).toEqual(["wt-dirty"]);
      expect(out.kept[0]?.why).not.toBe("");
      expect(existsSync(join(side, "wt-clean"))).toBe(false);
      expect(existsSync(join(side, "wt-dirty", "unsaved.txt"))).toBe(true);
      expect(existsSync(join(side, "wt-mine"))).toBe(true);
      // With its worktree gone, the branch can finally be deleted.
      const branches = removeLocalFactoryBranches(root);
      expect(branches.deletedLocal).toContain("factory/clean");
      expect(branches.deletedLocal).not.toContain("factory/dirty");
    } finally {
      rmSync(side, { recursive: true, force: true });
    }
  });

  it("prunes a worktree whose folder is already gone, as deleting .factory/ leaves it", () => {
    const { root, side, git } = repo();
    try {
      mkdirSync(join(root, ".factory"));
      git("worktree", "add", "-b", "scratch", join(root, ".factory", "wt-inside"));
      rmSync(join(root, ".factory"), { recursive: true, force: true });
      const out = removeFactoryWorktrees(root);
      expect(out.kept).toEqual([]);
      expect(git("worktree", "list", "--porcelain")).not.toContain("wt-inside");
    } finally {
      rmSync(side, { recursive: true, force: true });
    }
  });

  it("puts them in the plan and says so", async () => {
    const { root, side, git } = repo();
    try {
      git("worktree", "add", "-b", "factory/setup", join(side, "wt-factory"));
      const gh = { repo: "o/r", get: async () => { throw new Error("404"); }, send: async () => undefined } as unknown as GitHub;
      const plan = await planUninstall({ gh, root, branch: "main", files: [] });
      expect(names(plan.worktrees)).toEqual(["wt-factory"]);
      expect(formatPlan(plan, false)).toContain("Would remove extra git worktree(s) tied to the factory");
    } finally {
      rmSync(side, { recursive: true, force: true });
    }
  });
});

describe("what setup and gh-aw leave outside the factory's own folders", () => {
  const ghaw = ".github/workflows/*.lock.yml linguist-generated=true";

  it("takes gh-aw's lock-file line out of .gitattributes, and the file when that was all of it", () => {
    expect(stripGhAwGitattributes(`${ghaw}`)).toEqual({ text: null, removed: true });
    const nl = "\n";
    const crlf = "\r\n";
    expect(stripGhAwGitattributes(`${ghaw} merge=ours${nl}`)).toEqual({ text: null, removed: true });
    expect(stripGhAwGitattributes(`*.png binary${nl}${ghaw}${nl}`)).toEqual({ text: `*.png binary${nl}`, removed: true });
    expect(stripGhAwGitattributes(`*.png binary${crlf}${ghaw}${crlf}`).text).toBe(`*.png binary${crlf}`);
    expect(stripGhAwGitattributes(`*.png binary${nl}`)).toEqual({ text: `*.png binary${nl}`, removed: false });
  });

  it("takes out exactly the installer's line-ending block, on any line ending, and the file when that was all of it", () => {
    const nl = "\n";
    const crlf = "\r\n";
    const block = (e: string) =>
      ["# >>> software factory: line endings", ".github/workflows/*.lock.yml text eol=lf", ".github/workflows/factory-*.md text eol=lf", "# <<< software factory: line endings"].join(e) + e;
    expect(stripFactoryLineEndings(block(nl))).toEqual({ text: null, removed: true });
    expect(stripFactoryLineEndings(`*.png binary${nl}${nl}${block(nl)}`)).toEqual({ text: `*.png binary${nl}`, removed: true });
    expect(stripFactoryLineEndings(`*.png binary${crlf}${crlf}${block(crlf)}`).text).toBe(`*.png binary${crlf}`);
    expect(stripFactoryLineEndings(`*.png binary${nl}`)).toEqual({ text: `*.png binary${nl}`, removed: false });
  });

  it("deletes the walkthrough's Playwright config when it holds only the factory's settings", () => {
    const flag = `--disable-features=${FACTORY_DISABLED_FEATURES.join(",")}`;
    const walkthrough = JSON.stringify({ browser: { launchOptions: { args: [flag] } } }, null, 2);
    expect(stripFactoryPlaywrightConfig(walkthrough)).toEqual({ text: null, removed: true });
    // The address the factory's private copy is served on, made a secure origin so sign-in works.
    const secure = JSON.stringify({
      browser: { browserName: "chromium", launchOptions: { args: ["--unsafely-treat-insecure-origin-as-secure=http://host.docker.internal:8787"] } },
    });
    expect(stripFactoryPlaywrightConfig(secure)).toEqual({ text: null, removed: true });
    // What `bsf browser serve` writes: the channel goes with the switch.
    expect(stripFactoryPlaywrightConfig(withSecureOrigin(null))).toEqual({ text: null, removed: true });
  });

  it("keeps what the repository put in that config itself", () => {
    const flag = `--disable-features=${["Translate", ...FACTORY_DISABLED_FEATURES].join(",")}`;
    const theirs = JSON.stringify({ browser: { browserName: "firefox", launchOptions: { headless: false, args: ["--lang=fr", flag] } } }, null, 2);
    const out = stripFactoryPlaywrightConfig(theirs);
    expect(out.removed).toBe(true);
    expect(JSON.parse(out.text ?? "")).toEqual({
      browser: { browserName: "firefox", launchOptions: { headless: false, args: ["--lang=fr", "--disable-features=Translate"] } },
    });
    // Without the factory's marker, a --disable-features list is theirs alone.
    const none = JSON.stringify({ browser: { launchOptions: { args: ["--disable-features=Translate"] } } });
    expect(stripFactoryPlaywrightConfig(none)).toEqual({ text: none, removed: false });
    expect(stripFactoryPlaywrightConfig("not json")).toEqual({ text: "not json", removed: false });
    const elsewhere = JSON.stringify({ browser: { launchOptions: { args: ["--unsafely-treat-insecure-origin-as-secure=http://staging.example:80"] } } });
    expect(stripFactoryPlaywrightConfig(elsewhere).removed).toBe(false);
  });

  it("knows every feature the walkthrough disables", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const md = readFileSync(join(here, "../../templates/workflows/factory-setup-walkthrough.md"), "utf8");
    const step = md.slice(md.indexOf("const playwrights"), md.indexOf("const flag"));
    const names = [...step.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    for (const n of [...names, "AutofillServerCommunication"]) expect(FACTORY_DISABLED_FEATURES).toContain(n);
  });

  const repoWith = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-uninstall-extra-"));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
    return dir;
  };

  it("plans those files, and keeps gh-aw's when the repository has gh-aw workflows of its own", async () => {
    const gh = { repo: "o/r", get: async () => { throw new Error("404"); }, send: async () => undefined } as unknown as GitHub;
    const files = {
      ".gitattributes": `${ghaw}
`,
      [GHAW_ACTIONS_LOCK]: "{}",
      ".playwright/cli.config.json": JSON.stringify({ browser: { launchOptions: { args: ["--disable-features=AutofillServerCommunication"] } } }),
    };
    const dir = repoWith(files);
    try {
      const plan = await planUninstall({ gh, root: dir, branch: "main", files: [] });
      expect(plan.files).toContain(GHAW_ACTIONS_LOCK);
      expect(plan.rewrites).toEqual([
        { path: ".gitattributes", text: null },
        { path: ".playwright/cli.config.json", text: null },
      ]);
      const out = formatPlan(plan, false);
      expect(out).toMatch(/Would remove \.gitattributes/);
      expect(out).toMatch(/actions-lock\.json/);

      const theirs = await planUninstall({ gh, root: dir, branch: "main", files: [".github/workflows/their-own.lock.yml"] });
      expect(theirs.files).not.toContain(GHAW_ACTIONS_LOCK);
      expect(theirs.rewrites.map((r) => r.path)).toEqual([".playwright/cli.config.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("deletes the factory's Actions caches and no others", async () => {
    const deleted: string[] = [];
    const gh = {
      repo: "o/r",
      get: async (path: string) => {
        if (path.includes("/actions/caches")) {
          return [{ actions_caches: [
            { id: 1, key: "bsf-command-cache-123", size_in_bytes: 300 * 1024 * 1024 },
            { id: 2, key: "bsf-command-cache-456", size_in_bytes: 100 * 1024 * 1024 },
            { id: 3, key: "node-cache-Linux-abc", size_in_bytes: 5 },
          ] }];
        }
        throw new Error("404");
      },
      send: async (method: string, path: string) => {
        if (method === "DELETE") deleted.push(path);
        return undefined;
      },
    } as unknown as GitHub;
    const dir = repoWith({});
    try {
      const plan = await planUninstall({ gh, root: dir, branch: "main", files: [] });
      expect(plan.caches.map((c) => c.id)).toEqual([1, 2]);
      expect(formatPlan(plan, false)).toMatch(/2 Actions cache\(s\).*400 MB/);
      await applyUninstall(gh, "main", plan);
      const caches = deleted.filter((p) => p.includes("/actions/caches/"));
      expect(caches).toEqual(["repos/o/r/actions/caches/1", "repos/o/r/actions/caches/2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
