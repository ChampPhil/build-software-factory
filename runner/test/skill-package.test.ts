import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

/**
 * The `tar` to unpack with. On Windows that is the one Windows ships: the tar
 * that comes with Git for Windows reads `C:\...` as a machine called `C`.
 */
function tarCommand(): string {
  const system = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe");
  return process.platform === "win32" && existsSync(system) ? system : "tar";
}

/**
 * The digest of a runner directory's files: sha256 of the lines
 * `<sha256 of file>  <path>` for bsf.mjs, schema/ and vendor/, sorted as bytes.
 * The same recipe as `sha256sum`, so a shell can recompute it.
 *
 * dir: a folder holding bsf.mjs, schema/ and vendor/.
 */
function treeDigest(dir: string): string {
  const paths = ["bsf.mjs", ...listFiles(join(dir, "schema")).map((p) => `schema/${p}`), ...listFiles(join(dir, "vendor")).map((p) => `vendor/${p}`)];
  paths.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const lines = paths.map((p) => `${createHash("sha256").update(readFileSync(join(dir, p))).digest("hex")}  ${p}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

describe("the runner the skill ships is plain files, and the install packs it", () => {
  const runnerDir = join(skill, "runner");
  const install = (into: string, script = join(skill, "scripts/install-factory.mjs")) =>
    spawnSync("node", [script, "--into", into], { encoding: "utf8" });

  it("holds no archive, and bsf.mjs is readable text", () => {
    const names = listFiles(runnerDir);
    expect(names.filter((n) => /\.(tgz|tar|gz|zip|bz2|xz)$/i.test(n))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(["bsf", "bsf.cmd", "bsf.mjs", "VERSION"]));
    const js = readFileSync(join(runnerDir, "bsf.mjs"));
    expect(js.includes(0), "bsf.mjs has a NUL byte, so it is not text").toBe(false);
    expect(js.subarray(0, 2).toString()).toBe("#!");
    expect(js.toString("utf8").split("\n").length, "bsf.mjs is minified into few lines").toBeGreaterThan(1000);
  });

  it("records the digest of its own files in VERSION", () => {
    const [version, short] = readFileSync(join(runnerDir, "VERSION"), "utf8").trim().split(/\s+/);
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
    expect(treeDigest(runnerDir).startsWith(short ?? "no digest")).toBe(true);
  });

  it("installs launchers, VERSION and one archive, with no loose runner JavaScript", () => {
    const into = gitRepo();
    const r = install(into);
    expect(r.status, r.stderr).toBe(0);
    expect(listFiles(join(into, ".factory/bin"))).toEqual(["MANIFEST", "VERSION", "bsf", "bsf.cmd", "runner.tgz"]);
    for (const f of ["bsf", "bsf.cmd", "VERSION"]) {
      expect(readFileSync(join(into, ".factory/bin", f)).equals(readFileSync(join(runnerDir, f))), `${f} was changed on the way in`).toBe(true);
    }
    const loose = listFiles(into).filter((p) => /\.(mjs|cjs|js)$/.test(p) && !p.startsWith(".git/") && !p.startsWith(".factory/rules/"));
    expect(loose, "the install left runner JavaScript in the repository").toEqual([]);
  });

  it("packs exactly the skill's files: unpacked, they have the recorded digest", () => {
    const into = gitRepo();
    expect(install(into).status).toBe(0);
    const out = mkdtempSync(join(tmpdir(), "bsf-skillpkg-unpack-"));
    execFileSync(tarCommand(), ["-xzf", join(into, ".factory/bin/runner.tgz"), "-C", out]);
    expect(listFiles(out)).toEqual(listFiles(runnerDir).filter((p) => !["bsf", "bsf.cmd", "VERSION"].includes(p)));
    expect(treeDigest(out)).toBe(treeDigest(runnerDir));
    expect(readFileSync(join(out, "bsf.mjs")).equals(readFileSync(join(runnerDir, "bsf.mjs")))).toBe(true);
  });

  it("packs the same bytes every time", () => {
    const a = gitRepo();
    const b = gitRepo();
    expect(install(a).status).toBe(0);
    expect(install(b).status).toBe(0);
    expect(readFileSync(join(a, ".factory/bin/runner.tgz")).equals(readFileSync(join(b, ".factory/bin/runner.tgz")))).toBe(true);
  });

  it("the installed launcher runs the packed runner", () => {
    const into = gitRepo();
    expect(install(into).status).toBe(0);
    const cache = mkdtempSync(join(tmpdir(), "bsf-skillpkg-cache-"));
    const win = process.platform === "win32";
    const r = spawnSync(join(into, ".factory/bin", win ? "bsf.cmd" : "bsf"), ["--version"], { encoding: "utf8", shell: win, env: { ...process.env, TMPDIR: cache } });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe(readFileSync(join(runnerDir, "VERSION"), "utf8").trim().split(/\s+/)[0]);
    expect(existsSync(join(cache, `bsf-${(readFileSync(join(runnerDir, "VERSION"), "utf8").trim().split(/\s+/)[1])}`, "bsf.mjs"))).toBe(true);
  });

  it("an upgrade removes loose runner files an older install left, and replaces the archive", () => {
    const into = gitRepo();
    mkdirSync(join(into, ".factory/bin"), { recursive: true });
    writeFileSync(join(into, ".factory/bin/bsf.mjs"), "// loose\n");
    writeFileSync(join(into, ".factory/bin/runner.tgz"), "an older archive");
    const r = install(into);
    expect(r.status, r.stderr).toBe(0);
    expect(listFiles(join(into, ".factory/bin"))).toEqual(["MANIFEST", "VERSION", "bsf", "bsf.cmd", "runner.tgz"]);
    expect(readFileSync(join(into, ".factory/bin/runner.tgz")).length).toBeGreaterThan(1000);
  });

  it("refuses a runner whose files do not match its VERSION", () => {
    const parent = mkdtempSync(join(tmpdir(), "bsf-skillpkg-tampered-"));
    const copy = join(parent, "skill");
    cpSync(skill, copy, { recursive: true });
    appendFileSync(join(copy, "runner/bsf.mjs"), "\n// edited after it was built\n");
    const into = gitRepo();
    const r = install(into, join(copy, "scripts/install-factory.mjs"));
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("does not match its VERSION");
    expect(existsSync(join(into, ".factory/bin/runner.tgz"))).toBe(false);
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
    const said = execFileSync("node", [join(installed, "scripts/install-factory.mjs"), "--into", into], { encoding: "utf8", stdio: "pipe" });

    // The destinations are the installer's own mapping; the sources are the
    // repository's tested copies, not the bundle, so a stale bundle fails here.
    const dest: Record<string, string> = {
      "templates/definition": ".factory/definition",
      "templates/guardrails": ".factory/guardrails",
      "rules": ".factory/rules",
      "templates/issue-forms": ".github/ISSUE_TEMPLATE",
      "templates/workflows": ".github/workflows",
      "templates/compiled": ".github/workflows",
      // What each role is told, which its workflow imports when a run starts.
      "templates/bsf": ".github/bsf",
    };
    // The push workflows are filled in with the repository's own default
    // branch; with no remote yet, that is the branch the install started on.
    for (const [from, to] of Object.entries(dest)) {
      for (const f of listFiles(join(root, from))) {
        const got = join(into, to, f);
        expect(existsSync(got), `${to}/${f} was not installed`).toBe(true);
        const want = readFileSync(join(root, from, f), "utf8");
        const have = readFileSync(got, "utf8");
        if (want.includes("__DEFAULT_BRANCH__")) {
          expect(have, `${to}/${f} still names no branch`).not.toContain("__DEFAULT_BRANCH__");
          expect(have.replace(/branches: \[[^\]]+\]/g, "branches: [__DEFAULT_BRANCH__]"), `${to}/${f} differs from ${from}/${f}`).toBe(want);
          continue;
        }
        expect(readFileSync(got).equals(readFileSync(join(root, from, f))), `${to}/${f} differs from ${from}/${f}`).toBe(true);
      }
    }
    expect(existsSync(join(into, ".factory/bin/runner.tgz"))).toBe(true);
    // The pull request body is written outside the repository, where it cannot be committed.
    expect(existsSync(join(into, ".factory/bootstrap-pr.md"))).toBe(false);
    const body = /wrote the bootstrap PR body to (.+)$/m.exec(said)?.[1]?.trim() ?? "";
    expect(readFileSync(body, "utf8")).toContain("installed but not running");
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

// Each case installs the factory twice over a real git repository.
describe("an upgrade changes only what the release changed", { timeout: 60_000 }, () => {
  const script = join(skill, "scripts/install-factory.mjs");
  const run = (into: string) => execFileSync("node", [script, "--into", into], { encoding: "utf8", stdio: "pipe" });
  const git = (into: string, ...a: string[]) => execFileSync("git", ["-C", into, ...a], { encoding: "utf8" });

  /** An installed repository, committed, then given an older runner and one shipped workflow of the past. */
  function older(): { into: string; base: string } {
    const into = gitRepo();
    run(into);
    writeFileSync(join(into, ".factory/bin/VERSION"), "0.0.1 000000000000\n");
    writeFileSync(join(into, ".github/workflows/factory-role-gone.md"), "old\n");
    const audit = join(into, ".github/workflows/factory-audit.yml");
    writeFileSync(audit, `${readFileSync(audit, "utf8")}# old\n`);
    // A rule pack checked out with CRLF is the same rule pack.
    const pack = listFiles(join(into, ".factory/rules")).find((f) => /\.ya?ml$/.test(f))!;
    const at = join(into, ".factory/rules", pack);
    writeFileSync(at, readFileSync(at, "utf8").replace(/\r?\n/g, "\r\n"));
    git(into, "add", "-A");
    git(into, "commit", "-q", "-m", "an older factory");
    return { into, base: git(into, "rev-parse", "HEAD").trim() };
  }

  it("writes only real differences, an upgrade body outside the repository, and no removal of the pin", () => {
    const { into } = older();
    const said = run(into);
    expect(said).toMatch(/already as shipped/);
    expect(said).not.toMatch(/removed .*factory-runner-pin/);
    const changed = git(into, "status", "--porcelain").split("\n").filter(Boolean).map((l) => l.slice(3));
    expect(changed.sort()).toEqual([".factory/bin/VERSION", ".github/workflows/factory-audit.yml", ".github/workflows/factory-role-gone.md"]);
    const body = readFileSync(/wrote the upgrade PR body to (.+)$/m.exec(said)![1]!.trim(), "utf8");
    expect(body).toMatch(/Upgrade the factory from 0\.0\.1 to /);
    expect(body).toContain("untouched");
  });

  it("removes the setup body an older release committed, and leaves a file of the owner's", () => {
    const { into } = older();
    const body = join(into, ".factory/bootstrap-pr.md");
    writeFileSync(body, "## Notes of our own");
    run(into);
    expect(existsSync(body)).toBe(true);
    writeFileSync(body, "## The factory, installed but not running");
    expect(run(into)).toMatch(/removed 1 file/);
    expect(existsSync(body)).toBe(false);
  });

  it("is verified file by file against the release, and anything else is named", async () => {
    // @ts-expect-error plain JavaScript module with no type declarations
    const { changedFiles, differences } = await import("../../skill/scripts/verify-upgrade.mjs");
    const { into, base } = older();
    run(into);
    git(into, "add", "-A");
    git(into, "commit", "-q", "-m", "upgrade");
    const pinText = readFileSync(join(skill, "RUNNER_PIN"), "utf8").trim().split(/\s+/);
    // The repository the default branch trusts, the commit the pull request names, and the version it carries.
    const pin = { repo: pinText[0], sha: "a".repeat(40), version: pinText[1] };
    const check = () => differences({ changed: changedFiles(into, base), release: root, into, pin, base }) as string[];
    expect(check()).toEqual([]);
    appendFileSync(join(into, ".factory/definition/factory.yaml"), "\n# unexpected settings edit\n");
    git(into, "commit", "-q", "-am", "unexpected settings edit");
    expect(check()).toContain(".factory/definition/factory.yaml");
    git(into, "reset", "-q", "--hard", "HEAD~1");
    appendFileSync(join(into, ".github/workflows/factory-audit.yml"), "# slipped in\n");
    git(into, "commit", "-q", "-am", "tamper");
    expect(check()).toEqual([".github/workflows/factory-audit.yml"]);
    // A release that says another version than the pull request does is not the release it names.
    git(into, "reset", "-q", "--hard", "HEAD~1");
    expect(differences({ changed: changedFiles(into, base), release: root, into, pin: { ...pin, version: "v9.9.9" } })).toEqual([expect.stringContaining(".factory/bin/VERSION")]);
  });
});
