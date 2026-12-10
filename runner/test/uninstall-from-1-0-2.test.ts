/**
 * Taking out a 1.0.2 install, completely.
 *
 * The owner goes from release 1.0.2 straight to 2.0.4: uninstall first, then
 * a fresh install. This lays what the `v1.0.2` installer put in a repository
 * (its `skill/scripts/install-factory.mjs` copies the folders of `skill/assets`
 * and the runner, writes the runner pin, a Dependabot entry and a line-endings
 * block), runs the uninstall code path the command runs, and checks that
 * nothing the factory owns is left.
 *
 * The file list below is `git ls-tree -r v1.0.2` of `skill/assets/` (definition,
 * guardrails, rules, issue-forms, workflows, compiled, aw), mapped to where the
 * installer copies each folder, plus the runner's files in `.factory/bin` and
 * the pin workflow. Setup's own files (`.factory/sandbox/`, context, guardrail
 * lists) are all under `.factory/`, so one is laid as well.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { GitHub } from "../src/lib/github.js";
import { LOCAL_FACTORY_DIR, planUninstall, removeLocalFactory, stripFactoryDependabot } from "../src/commands/uninstall.js";

/** Every file a 1.0.2 install copies in, relative to the repository root. */
const V1_0_2_FILES: readonly string[] = [
  ".factory/bin/MANIFEST",
  ".factory/bin/VERSION",
  ".factory/bin/bsf",
  ".factory/bin/bsf.cmd",
  ".factory/bin/runner.tgz",
  ".factory/definition/context/feature-map.md",
  ".factory/definition/context/fundamentals.md",
  ".factory/definition/context/history.md",
  ".factory/definition/context/practices.md",
  ".factory/definition/context/runbook.md",
  ".factory/definition/factory.yaml",
  ".factory/definition/policy.yaml",
  ".factory/definition/roles/briefer.yaml",
  ".factory/definition/roles/builder.yaml",
  ".factory/definition/roles/gardener.yaml",
  ".factory/definition/roles/hardener.yaml",
  ".factory/definition/roles/picture.yaml",
  ".factory/definition/roles/scorer.yaml",
  ".factory/definition/roles/spec.yaml",
  ".factory/definition/roles/triage.yaml",
  ".factory/definition/roles/verifier.yaml",
  ".factory/definition/rubrics/gardening.yaml",
  ".factory/definition/rubrics/hardening.yaml",
  ".factory/definition/rubrics/product_work.yaml",
  ".factory/definition/rubrics/shared.yaml",
  ".factory/guardrails/baselines.json",
  ".factory/guardrails/candidates.json",
  ".factory/guardrails/coverage.json",
  ".factory/rules/c.yaml",
  ".factory/rules/cpp.yaml",
  ".factory/rules/csharp.yaml",
  ".factory/rules/dart.yaml",
  ".factory/rules/elixir.yaml",
  ".factory/rules/go.yaml",
  ".factory/rules/java.yaml",
  ".factory/rules/javascript.yaml",
  ".factory/rules/kotlin.yaml",
  ".factory/rules/php.yaml",
  ".factory/rules/python.yaml",
  ".factory/rules/ruby.yaml",
  ".factory/rules/rust.yaml",
  ".factory/rules/scala.yaml",
  ".factory/rules/shell.yaml",
  ".factory/rules/swift.yaml",
  ".factory/rules/typescript.yaml",
  ".github/ISSUE_TEMPLATE/bug.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
  ".github/ISSUE_TEMPLATE/feature.yml",
  ".github/ISSUE_TEMPLATE/harden.yml",
  ".github/ISSUE_TEMPLATE/tidy.yml",
  ".github/aw/actions-lock.json",
  ".github/workflows/factory-audit.yml",
  ".github/workflows/factory-budget-settle.yml",
  ".github/workflows/factory-conflicts.yml",
  ".github/workflows/factory-drop.yml",
  ".github/workflows/factory-env-decide.yml",
  ".github/workflows/factory-garden.yml",
  ".github/workflows/factory-gates.yml",
  ".github/workflows/factory-intake.yml",
  ".github/workflows/factory-journeys.yml",
  ".github/workflows/factory-merge.yml",
  ".github/workflows/factory-policy.yml",
  ".github/workflows/factory-recompile.yml",
  ".github/workflows/factory-reverify.yml",
  ".github/workflows/factory-review.yml",
  ".github/workflows/factory-role-briefer.lock.yml",
  ".github/workflows/factory-role-briefer.md",
  ".github/workflows/factory-role-builder-host.lock.yml",
  ".github/workflows/factory-role-builder-host.md",
  ".github/workflows/factory-role-builder.lock.yml",
  ".github/workflows/factory-role-builder.md",
  ".github/workflows/factory-role-gardener.lock.yml",
  ".github/workflows/factory-role-gardener.md",
  ".github/workflows/factory-role-hardener.lock.yml",
  ".github/workflows/factory-role-hardener.md",
  ".github/workflows/factory-role-picture.lock.yml",
  ".github/workflows/factory-role-picture.md",
  ".github/workflows/factory-role-scorer.lock.yml",
  ".github/workflows/factory-role-scorer.md",
  ".github/workflows/factory-role-spec.lock.yml",
  ".github/workflows/factory-role-spec.md",
  ".github/workflows/factory-role-triage-light.lock.yml",
  ".github/workflows/factory-role-triage-light.md",
  ".github/workflows/factory-role-triage.lock.yml",
  ".github/workflows/factory-role-triage.md",
  ".github/workflows/factory-role-verifier-host.lock.yml",
  ".github/workflows/factory-role-verifier-host.md",
  ".github/workflows/factory-role-verifier.lock.yml",
  ".github/workflows/factory-role-verifier.md",
  ".github/workflows/factory-rollup.yml",
  ".github/workflows/factory-run.yml",
  ".github/workflows/factory-runner-pin.yml",
  ".github/workflows/factory-setup-agent.lock.yml",
  ".github/workflows/factory-setup-agent.md",
  ".github/workflows/factory-setup-boot.yml",
  ".github/workflows/factory-setup-journeys.yml",
  ".github/workflows/factory-setup-pr.yml",
  ".github/workflows/factory-setup-recipe.yml",
  ".github/workflows/factory-setup-rules.yml",
  ".github/workflows/factory-setup-trial.yml",
  ".github/workflows/factory-setup-walkthrough.lock.yml",
  ".github/workflows/factory-setup-walkthrough.md",
  ".github/workflows/factory-setup.yml",
  ".github/workflows/factory-sync.yml",
  ".github/workflows/factory-talk.yml",
];

/** The first lines of the four request forms 1.0.2 shipped (the rest of each form is the person's to read, not the uninstaller's). */
const FORM_HEADS: Readonly<Record<string, string>> = {
  ".github/ISSUE_TEMPLATE/bug.yml": "name: Bug\ndescription: Something is broken. The factory will try to reproduce it first.\n",
  ".github/ISSUE_TEMPLATE/feature.yml": "name: Feature\ndescription: Ask the factory to add or change something.\n",
  ".github/ISSUE_TEMPLATE/harden.yml": "name: Harden this\ndescription: A mistake the factory (or anyone) keeps making. The factory changes the codebase so it cannot happen again.\n",
  ".github/ISSUE_TEMPLATE/tidy.yml": "name: Tidy this\ndescription: Clean something up without changing what it does.\n",
  ".github/ISSUE_TEMPLATE/config.yml": "blank_issues_enabled: true\n",
};

/** What 1.0.2's installer wrote into `.github/dependabot.yml`, for the runner's repository. */
const DEPENDABOT_ENTRY = [
  "  # Added by the factory: opens a pull request when a new runner release is",
  "  # published. Only the runner; your other dependencies are not touched.",
  "  - package-ecosystem: github-actions",
  "    directory: /",
  "    allow:",
  '      - dependency-name: "ChampPhil/build-software-factory*"',
  "    schedule:",
  "      interval: daily",
  "    cooldown:",
  "      default-days: 3",
  "    labels:",
  "      - factory-runner-upgrade",
  "    commit-message:",
  '      prefix: "Upgrade the factory runner"',
  "",
].join("\n");

const LINE_ENDINGS = [
  "# >>> software factory: line endings",
  ".github/workflows/*.lock.yml text eol=lf",
  ".github/workflows/factory-*.md text eol=lf",
  "# <<< software factory: line endings",
  "",
].join("\n");

const GHAW_LINE = ".github/workflows/*.lock.yml linguist-generated=true merge=ours\n";

/** A repository that holds only what the 1.0.2 install and setup put in it, plus a few files of the owner's. */
function lay102(root: string, opts: { dependabotOnlyFactory: boolean }): void {
  const put = (rel: string, text: string): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  for (const f of V1_0_2_FILES) put(f, FORM_HEADS[f] ?? `# laid by the test: ${f}\n`);
  // What setup wrote afterwards, all under the factory's folder, some of it never committed.
  put(".factory/sandbox/manifest.json", "{}\n");
  put(".factory/definition/context/feature-map.md", "# the app\n");
  put(".factory/guardrails/guardrails.yaml", "schema: guardrails/1\nguardrails: []\n");
  put(".factory/env-decisions.json", "{}\n");
  put(".factory/first-request.json", "{}\n");
  put(".factory/bin/runner-cache/untracked.tmp", "x\n");
  // The owner's own files.
  put("src/index.js", "console.log(1);\n");
  put("README.md", "# the app\n");
  put(".github/workflows/ci.yml", "name: ci\non: push\n");
  put(".github/workflows/deploy.yml", "name: deploy\non: push\n");
  put(".github/ISSUE_TEMPLATE/question.yml", "name: Question\ndescription: Ask us\n");
  put(".gitattributes", `* text=auto\n\n${GHAW_LINE}\n${LINE_ENDINGS}`);
  put(
    ".github/dependabot.yml",
    opts.dependabotOnlyFactory
      ? `version: 2\nupdates:\n${DEPENDABOT_ENTRY}`
      : `version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n${DEPENDABOT_ENTRY}`,
  );
}

/** Every file under a folder, relative to the repository root. */
function walk(root: string, rel = ""): string[] {
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === "" ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? walk(root, p) : [p];
  });
}

/** A repository with no labels, no protection and no App: only the files matter here. */
const gh = {
  repo: "o/r",
  get: async () => {
    throw new Error("404");
  },
  send: async () => undefined,
} as unknown as GitHub;

/** What `bsf uninstall --apply` does to files (cli.ts: `uninstallCommand`), after the plan is made. */
async function uninstall(root: string): Promise<void> {
  const tracked = walk(root);
  const plan = await planUninstall({ gh, root, branch: "main", files: tracked });
  for (const f of plan.files) {
    if (f === LOCAL_FACTORY_DIR || f.startsWith(`${LOCAL_FACTORY_DIR}/`)) continue;
    rmSync(join(root, f), { force: true, recursive: true });
  }
  for (const r of plan.rewrites) {
    if (r.text === null) rmSync(join(root, r.path), { force: true });
    else writeFileSync(join(root, r.path), r.text);
  }
  removeLocalFactory(root);
}

describe("uninstalling a copy of a 1.0.2 install", () => {
  it("lists the files the 1.0.2 installer wrote, so the test is about the real thing", () => {
    // 5 request forms, the runner's 5 files, the pin, the lock file gh-aw pins, and the rest of the asset folders.
    expect(V1_0_2_FILES.length).toBeGreaterThan(100);
    expect(V1_0_2_FILES).toContain(".factory/bin/bsf");
    expect(V1_0_2_FILES).toContain(".github/workflows/factory-runner-pin.yml");
    expect(V1_0_2_FILES).toContain(".github/workflows/factory-role-builder.lock.yml");
    expect(V1_0_2_FILES).toContain(".github/ISSUE_TEMPLATE/bug.yml");
  });

  it("leaves no factory file behind, and every file of the owner's stays", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-102-"));
    try {
      lay102(root, { dependabotOnlyFactory: false });
      await uninstall(root);
      const left = walk(root).sort();
      // Nothing under the factory's own folder or the prompts folder, no factory workflow, no request form of ours, no gh-aw lock file.
      expect(left.filter((f) => f.startsWith(".factory/") || f.startsWith(".github/bsf/"))).toEqual([]);
      expect(left.filter((f) => /^\.github\/workflows\/factory-/.test(f))).toEqual([]);
      expect(left.filter((f) => f.startsWith(".github/aw/"))).toEqual([]);
      expect(left.filter((f) => V1_0_2_FILES.includes(f))).toEqual([]);
      // The owner's files, untouched.
      expect(left).toEqual([
        ".gitattributes",
        ".github/ISSUE_TEMPLATE/question.yml",
        ".github/dependabot.yml",
        ".github/workflows/ci.yml",
        ".github/workflows/deploy.yml",
        "README.md",
        "src/index.js",
      ]);
      expect(existsSync(join(root, LOCAL_FACTORY_DIR))).toBe(false);
      // Shared files lose only the factory's part.
      expect(readFileSync(join(root, ".gitattributes"), "utf8")).toBe("* text=auto\n");
      const dependabot = readFileSync(join(root, ".github", "dependabot.yml"), "utf8");
      expect(dependabot).toBe("version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n");
      expect(dependabot).not.toMatch(/factory/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("deletes dependabot.yml and .gitattributes when the factory's part was all of them", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-uninstall-102-"));
    try {
      lay102(root, { dependabotOnlyFactory: true });
      writeFileSync(join(root, ".gitattributes"), LINE_ENDINGS);
      await uninstall(root);
      expect(existsSync(join(root, ".github", "dependabot.yml"))).toBe(false);
      expect(existsSync(join(root, ".gitattributes"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("taking the runner entry out of dependabot.yml", () => {
  it("leaves a file with no factory entry exactly as it is", () => {
    const text = "version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n";
    expect(stripFactoryDependabot(text)).toEqual({ text, removed: false });
  });

  it("keeps the line endings of the file", () => {
    const text = `version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n${DEPENDABOT_ENTRY}`.replace(/\n/g, "\r\n");
    const r = stripFactoryDependabot(text);
    expect(r.removed).toBe(true);
    expect(r.text).toBe("version: 2\r\nupdates:\r\n  - package-ecosystem: npm\r\n    directory: /\r\n");
  });
});
