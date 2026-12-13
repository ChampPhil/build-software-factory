import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PROMPTS_DIR, REPO_ROOT, WORKFLOWS_DIR, importedPrompt, promptOf, workflowBody, workflowSource } from "./helpers/role-text.js";

/**
 * A role's prompt lives in `templates/bsf/<name>.md`, and its workflow imports
 * it when a run starts. That is what lets a new prompt reach an installed
 * repository without recompiling a workflow, which the factory's App may not push.
 */

const roles = readdirSync(WORKFLOWS_DIR).filter((f) => /^factory-(role|setup)-.*\.md$/.test(f)).map((f) => f.replace(/\.md$/, ""));

describe("every role workflow imports its prompt", () => {
  it("covers the builder and verifier role variants", () => {
    expect(roles).toEqual(expect.arrayContaining([
      "factory-role-builder", "factory-role-builder-host", "factory-role-verifier", "factory-role-verifier-host",
    ]));
  });

  for (const role of roles) {
    it(`${role}: the body is one import line, naming a file that exists`, () => {
      expect(workflowBody(role).trim()).toMatch(/^\{\{#runtime-import \.github\/bsf\/[A-Za-z0-9._-]+\.md\}\}$/);
      const file = importedPrompt(role);
      expect(file).not.toBeNull();
      expect(existsSync(join(PROMPTS_DIR, file!)), `${file} is missing from templates/bsf`).toBe(true);
    });

    it(`${role}: names itself, since the heading that used to name it moved with the prompt`, () => {
      expect(workflowSource(role)).toMatch(/^name: .+$/m);
    });

    it(`${role}: the prompt expands no expression except the repository's name`, () => {
      const exprs = [...promptOf(role).matchAll(/\$\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]);
      for (const e of exprs) expect(e).toBe("github.repository");
    });

    // gh-aw's settings fingerprint, recorded in the compiled workflow and checked when every run
    // starts, takes in the expressions of the prompt the workflow imports. The daily upgrade writes
    // new prompts but cannot write workflows, so a prompt that gained or lost an expression would
    // stop every run of that role until the owner updated by hand. Whether a prompt uses the
    // repository's name is therefore fixed: change it only together with a workflow change.
    it(`${role}: uses the repository's name exactly as the installed workflow expects`, () => {
      const uses = /\$\{\{\s*github\.repository\s*\}\}/.test(promptOf(role));
      expect(uses, "a prompt's expressions are part of its workflow's fingerprint").toBe(!/walkthrough/.test(role));
    });
  }

  it("a host-access variant imports the same prompt as its base", () => {
    for (const role of roles.filter((r) => r.endsWith("-host"))) {
      expect(importedPrompt(role), role).toBe(importedPrompt(role.replace(/-host$/, "")));
    }
  });

  it("no prompt file is left that no workflow imports", () => {
    const used = new Set(roles.map((r) => importedPrompt(r)));
    for (const f of readdirSync(PROMPTS_DIR)) expect(used.has(f) || roles.some((r) => workflowSource(r).includes("  - .github/bsf/" + f)), `${f} is imported by no workflow`).toBe(true);
  });
});

describe("the prompts reach an installed repository", () => {
  it("the installer copies templates/bsf to .github/bsf, owns that folder, and the bundle and uninstall know it", () => {
    const installer = readFileSync(join(REPO_ROOT, "skill/scripts/install-factory.mjs"), "utf8");
    expect(installer).toMatch(/\[join\(assets, "bsf"\), "\.github\/bsf"\]/);
    expect(installer).toMatch(/dir: "\.github\/bsf"/);
    const bundle = readFileSync(join(REPO_ROOT, "scripts/bundle-skill.mjs"), "utf8");
    expect(bundle).toContain('["templates/bsf", "bsf"]');
    expect(bundle).toContain('["bsf", ".github/bsf"]');
    expect(readFileSync(join(REPO_ROOT, "runner/src/commands/uninstall.ts"), "utf8")).toContain(".github/bsf/");
  });
});
