import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
// @ts-expect-error plain JavaScript module with no type declarations
import { BUNDLE, bundleSkill as bundleSkillUntyped } from "../../scripts/bundle-skill.mjs";

const bundleSkill = bundleSkillUntyped as (out: string, root?: string) => number;

/**
 * `npx skills add ChampPhil/build-software-factory` copies only the skill's own
 * folder (skill/) onto a person's machine. The installer used to read templates/
 * and rules/ from the repository root, so a skill installed that way failed on
 * its first script. These tests hold the property that fixed it: the skill folder
 * carries everything the installer copies, it is the same bytes as the sources
 * that are tested and compiled, and the installer works with nothing but that
 * folder beside it.
 */
const root = resolve(__dirname, "../..");
const skill = join(root, "skill");

/** Every file under a folder, as forward-slash paths relative to it, sorted. */
function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split("\\").join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

/** A fresh git repository with one commit, standing in for a user's checkout. */
function gitRepo(): string {
  const d = mkdtempSync(join(tmpdir(), "bsf-skillpkg-repo-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "i");
  return d;
}

describe("the skill folder carries the factory's own files", () => {
  it("skill/assets is exactly what scripts/bundle-skill.mjs produces from the sources", () => {
    const fresh = mkdtempSync(join(tmpdir(), "bsf-skillpkg-bundle-"));
    bundleSkill(fresh);
    const committed = join(skill, "assets");
    expect(existsSync(committed), "skill/assets is missing; run: npm run bundle:skill").toBe(true);
    const want = listFiles(fresh);
    expect(listFiles(committed), "skill/assets is stale; run: npm run bundle:skill").toEqual(want);
    for (const f of want) {
      expect(readFileSync(join(committed, f)).equals(readFileSync(join(fresh, f))), `${f} differs from its source; run: npm run bundle:skill`).toBe(true);
    }
  });

  it("bundles every folder the installer reads, and nothing else", () => {
    // The installer's PLAN names these under skill/assets; a folder renamed on
    // one side only would install nothing for it.
    const installer = readFileSync(join(skill, "scripts/install-factory.mjs"), "utf8");
    const named = [...installer.matchAll(/join\(assets, "([\w-]+)(?:\/[^"]*)?"\)/g)].map((m) => m[1]);
    const bundled = (BUNDLE as [string, string][]).map((pair) => pair[1]);
    expect(new Set(named)).toEqual(new Set(bundled));
  });

  it("refuses to bundle from a repository with a template folder missing", () => {
    const empty = mkdtempSync(join(tmpdir(), "bsf-skillpkg-empty-"));
    expect(() => bundleSkill(join(empty, "out"), empty)).toThrow(/missing/);
  });
});

describe("the skill works with nothing of this repository beside it", () => {
  let installed: string;
  beforeAll(() => {
    // What `npx skills add` leaves on a machine: the skill folder, alone.
    const parent = mkdtempSync(join(tmpdir(), "bsf-skillpkg-copy-"));
    installed = join(parent, "build-software-factory");
    cpSync(skill, installed, { recursive: true });
  });

  it("installs the same files the repository's templates and rules hold", () => {
    const into = gitRepo();
    execFileSync("node", [join(installed, "scripts/install-factory.mjs"), "--into", into], { stdio: "pipe" });

    // The destinations are the installer's own mapping; the sources are the
    // repository's tested copies, not the bundle, so a stale bundle fails here.
    const dest: Record<string, string> = {
      "templates/definition": ".factory/definition",
      "templates/guardrails": ".factory/guardrails",
      "rules": ".factory/rules",
      "templates/issue-forms": ".github/ISSUE_TEMPLATE",
      "templates/workflows": ".github/workflows",
      "templates/compiled": ".github/workflows",
    };
    for (const [from, to] of Object.entries(dest)) {
      for (const f of listFiles(join(root, from))) {
        const got = join(into, to, f);
        expect(existsSync(got), `${to}/${f} was not installed`).toBe(true);
        expect(readFileSync(got).equals(readFileSync(join(root, from, f))), `${to}/${f} differs from ${from}/${f}`).toBe(true);
      }
    }
    expect(existsSync(join(into, ".factory/bin/runner.tgz"))).toBe(true);
    expect(existsSync(join(into, ".factory/bootstrap-pr.md"))).toBe(true);
  });

  it("explains how to recover when its bundle is incomplete", () => {
    const broken = mkdtempSync(join(tmpdir(), "bsf-skillpkg-broken-"));
    cpSync(skill, join(broken, "s"), { recursive: true });
    const into = gitRepo();
    // Remove one folder the installer needs.
    execFileSync("node", ["-e", `require("fs").rmSync(${JSON.stringify(join(broken, "s/assets/definition"))}, { recursive: true })`]);
    let out = "";
    try {
      execFileSync("node", [join(broken, "s/scripts/install-factory.mjs"), "--into", into], { stdio: "pipe" });
    } catch (e) {
      out = String((e as { stderr?: Buffer }).stderr ?? "");
    }
    expect(out).toContain("npx skills add ChampPhil/build-software-factory");
  });

  it("no script reads a file from outside the skill folder", () => {
    for (const name of readdirSync(join(skill, "scripts"))) {
      if (!name.endsWith(".mjs") || name.endsWith(".test.mjs")) continue;
      const src = readFileSync(join(skill, "scripts", name), "utf8");
      // Two levels up from a script is the repository root, which an installed
      // skill does not have.
      expect(src, `${name} reads above the skill folder`).not.toMatch(/"\.\.",\s*"\.\."|\.\.\/\.\.\//);
      expect(src, `${name} reads from the repository root`).not.toMatch(/\brepoRoot\b/);
    }
  });
});
