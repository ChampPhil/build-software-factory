import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * Which repository the factory trusts for its releases is written in one
 * workflow file, because GitHub will not let the factory's App change a
 * workflow file: an upgrade pull request can never redirect where later
 * upgrades come from. The file names the repository and nothing else. These
 * tests hold that, and the installer that puts it in a repository.
 */
const root = resolve(__dirname, "../..");
const template = readFileSync(join(root, "templates/runner-pin/factory-runner-pin.yml"), "utf8");
const PIN = "ChampPhil/build-software-factory v0.1.0";

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "bsf-pin-"));
  const git = (...a: string[]) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  writeFileSync(join(d, "a"), "x");
  git("add", "a");
  git("commit", "-qm", "i");
  return d;
}
function install(into: string, pin: string): string {
  const pinFile = join(into, "..", `pin-${Math.random().toString(36).slice(2)}`);
  writeFileSync(pinFile, pin);
  return execFileSync("node", [join(root, "skill/scripts/install-factory.mjs"), "--into", into, "--pin-file", pinFile], { encoding: "utf8" });
}

describe("the pin workflow", () => {
  const doc = parseYaml(template) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { env?: Record<string, string>; steps: { uses?: string; run?: string }[] }> };

  it("is one job that names the trusted repository, and nothing else", () => {
    expect(Object.keys(doc.jobs)).toEqual(["trusted-source"]);
    expect(doc.jobs["trusted-source"]!.env).toEqual({ FACTORY_REPOSITORY: "__RUNNER_REPO__" });
    // No release, commit or version is written down: the daily upgrade looks them up.
    expect(template).not.toMatch(/__RUNNER_(SHA|VERSION)__|runner@|\bsync\b|create-github-app-token|\.factory\/bin/);
  });

  it("only reads, uses no action and no secret, and never runs on pull_request_target", () => {
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(doc.jobs["trusted-source"]!.steps.every((st) => st.uses === undefined)).toBe(true);
    expect(template).not.toMatch(/secrets\.|pull_request_target|github\.token/);
  });

  it("leaves no pin step, no second pull request and no Dependabot entry behind", () => {
    expect(existsSync(join(root, "templates/runner-pin/dependabot-entry.md"))).toBe(false);
    expect(existsSync(join(root, "scripts/pin-release.mjs"))).toBe(false);
    expect(existsSync(join(root, "runner/action.yml"))).toBe(false);
  });
});

describe("the release pin", () => {
  it("is the repository and the version, and the version is the runner this release ships", () => {
    const [repository, version, ...more] = readFileSync(join(root, "skill/RUNNER_PIN"), "utf8").trim().split(/\s+/);
    expect(more).toEqual([]);
    expect(repository).toMatch(/^[\w.-]+\/[\w.-]+$/);
    // Written in the release's own commit, so installing from a tag never names another release.
    expect(version).toBe(`v${readFileSync(join(root, "skill/runner/VERSION"), "utf8").trim().split(/\s+/)[0]}`);
  });
});

describe("installing the upgrade path", () => {
  it("writes the pin workflow naming the repository, and no Dependabot entry", () => {
    const d = repo();
    install(d, PIN);
    const wf = readFileSync(join(d, ".github/workflows/factory-runner-pin.yml"), "utf8");
    expect(wf).toContain("FACTORY_REPOSITORY: ChampPhil/build-software-factory");
    expect(wf).not.toContain("__RUNNER_");
    expect(existsSync(join(d, ".github/dependabot.yml"))).toBe(false);
  });

  it("takes an old Dependabot runner entry out and keeps the other entries", () => {
    const d = repo();
    mkdirSync(join(d, ".github"), { recursive: true });
    const mine = "version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n";
    const old = [
      "  # Added by the factory: opens a pull request when a new runner release is",
      "  # published. Only the runner; your other dependencies are not touched.",
      "  - package-ecosystem: github-actions",
      "    directory: /",
      "    labels:",
      "      - factory-runner-upgrade",
      "    commit-message:",
      '      prefix: "Upgrade the factory runner"',
      "",
    ].join("\n");
    writeFileSync(join(d, ".github/dependabot.yml"), mine + old);
    install(d, PIN);
    expect(readFileSync(join(d, ".github/dependabot.yml"), "utf8")).toBe(mine);
    // A file that held only that entry goes.
    writeFileSync(join(d, ".github/dependabot.yml"), `version: 2\nupdates:\n${old}`);
    install(d, PIN);
    expect(existsSync(join(d, ".github/dependabot.yml"))).toBe(false);
  });

  it("leaves a Dependabot file with no runner entry exactly as it was", () => {
    const d = repo();
    mkdirSync(join(d, ".github"), { recursive: true });
    const mine = "version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    schedule:\n      interval: weekly\n";
    writeFileSync(join(d, ".github/dependabot.yml"), mine);
    install(d, PIN);
    expect(readFileSync(join(d, ".github/dependabot.yml"), "utf8")).toBe(mine);
  });

  it("keeps the factory's workflows LF in .gitattributes, once, beside what was there", () => {
    const d = repo();
    writeFileSync(join(d, ".gitattributes"), "*.png binary\n");
    install(d, PIN);
    install(d, PIN);
    const attrs = readFileSync(join(d, ".gitattributes"), "utf8");
    expect(attrs.startsWith("*.png binary\n")).toBe(true);
    expect(attrs.match(/software factory: line endings/g)).toHaveLength(2);
    expect(attrs).toContain(".github/workflows/*.lock.yml text eol=lf");
    expect(attrs).toContain(".github/workflows/factory-*.md text eol=lf");
  });

  it("stops, and says why, when the release pin does not name a repository and a version", () => {
    const d = repo();
    expect(() => install(d, "unreleased")).toThrow();
    expect(existsSync(join(d, ".github/workflows/factory-runner-pin.yml"))).toBe(false);
  });
});
