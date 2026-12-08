import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, limit, useLimits } from "../src/lib/limits.js";
import { modelFor, modelForAny } from "../src/lib/models.js";
import { comparisonRefs, knownDefaultBranch } from "../src/lib/default-branch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const walk = (dir: string, keep: (p: string) => boolean): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === "node_modules" || n === "dist" || n === "compiled") return [];
    return statSync(p).isDirectory() ? walk(p, keep) : keep(p) ? [p] : [];
  });

describe("every behaviour limit is in the schema", () => {
  const schema = JSON.parse(readFileSync(join(ROOT, "schema/factory.json"), "utf8")) as {
    properties: { limits: { properties: Record<string, { default?: number; description?: string; minimum?: number }> } };
  };
  const props = schema.properties.limits.properties;

  it("with the same default and a one-line meaning", () => {
    for (const [name, spec] of Object.entries(LIMITS)) {
      const p = props[name];
      expect(p, name).toBeDefined();
      expect(p?.default, name).toBe(spec.default);
      expect(p?.description, name).toContain(spec.means);
      expect(p?.description?.includes("\n"), name).toBe(false);
    }
  });

  it("and the template factory.yaml sets the same defaults", () => {
    const text = readFileSync(join(ROOT, "templates/definition/factory.yaml"), "utf8");
    for (const [name, spec] of Object.entries(LIMITS)) {
      if (name === "retry_cap" || name === "request_attempts") continue;
      expect(new RegExp(`^  ${name}: ${String(spec.default).replace(".", "\\.")}\\b`, "m").test(text), name).toBe(true);
    }
  });

  it("and code reads limits only by names the registry has", () => {
    const names = new Set(Object.keys(LIMITS));
    const used: string[] = [];
    for (const f of walk(join(ROOT, "runner/src"), (p) => p.endsWith(".ts"))) {
      for (const m of readFileSync(f, "utf8").matchAll(/\blimit\("([a-z_]+)"\)/g)) used.push(`${relative(ROOT, f)}: ${m[1]}`);
    }
    expect(used.length).toBeGreaterThan(10);
    for (const u of used) expect(names.has(u.split(": ")[1] as string), u).toBe(true);
  });
});

describe("limits in force", () => {
  afterEach(() => useLimits(undefined));

  it("are the defaults until a factory.yaml sets them", () => {
    expect(limit("revisions")).toBe(3);
    useLimits({ revisions: 5, reverifies: "many", files_per_tidy_pr: 0, nonsense: 9 });
    expect(limit("revisions")).toBe(5);
    expect(limit("reverifies")).toBe(2);
    expect(limit("files_per_tidy_pr")).toBe(20);
  });
});

describe("models are named only in factory.yaml", () => {
  it("answers with the configured model", () => {
    expect(modelFor({ models: { judge: "m-1" } }, "judge")).toBe("m-1");
    expect(modelForAny({ models: { triage: "t" } }, ["brainstorm", "triage"])).toBe("t");
  });

  it("stops with the role's name when none is set", () => {
    expect(() => modelFor({ models: {} }, "judge")).toThrow(/names no model for "judge".*models\.judge/);
    expect(() => modelFor(undefined, "scorer")).toThrow(/"scorer"/);
    expect(() => modelForAny({}, ["brainstorm", "triage"])).toThrow(/"brainstorm".*"triage"/);
  });

  it("is not guessed anywhere in the runner's code", () => {
    // Prices and the threat-detection mirror (tested against the compiled roles) are the only places that name one.
    // past-defaults.ts is the record of what earlier releases shipped, so an upgrade can tell an old default from an owner's choice.
    const allowed = new Set(["lib/prices.ts", "commands/budget.ts", "lib/past-defaults.ts"]);
    const found: string[] = [];
    for (const f of walk(join(ROOT, "runner/src"), (p) => p.endsWith(".ts"))) {
      const rel = relative(join(ROOT, "runner/src"), f).split("\\").join("/");
      if (allowed.has(rel)) continue;
      const code = readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      if (/["'`]claude-(haiku|sonnet|opus)-\d/.test(code)) found.push(rel);
    }
    expect(found).toEqual([]);
  });
});

describe("the default branch is read, never guessed", () => {
  it("comes from DEFAULT_BRANCH, then from the checkout", () => {
    expect(knownDefaultBranch(".", { DEFAULT_BRANCH: "develop" })).toBe("develop");
    expect(comparisonRefs(".", undefined, { DEFAULT_BRANCH: "develop", GITHUB_BASE_REF: "release" })).toEqual(["origin/release", "origin/develop", "develop"]);
  });

  it("is not known when nothing says, and no name is made up", () => {
    const empty = mkdtempSync(join(tmpdir(), "bsf-nogit-"));
    expect(knownDefaultBranch(empty, {})).toBeNull();
    expect(comparisonRefs(empty, undefined, {})).toEqual([]);
  });

  it("reads GitHub's event file in any Actions job, even one whose step did not pass DEFAULT_BRANCH", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-event-"));
    const event = join(dir, "event.json");
    writeFileSync(event, JSON.stringify({ repository: { default_branch: "trunk" } }));
    expect(knownDefaultBranch(dir, { GITHUB_EVENT_PATH: event })).toBe("trunk");
    expect(knownDefaultBranch(dir, { GITHUB_EVENT_PATH: event, DEFAULT_BRANCH: "develop" })).toBe("develop");
    expect(knownDefaultBranch(dir, { GITHUB_EVENT_PATH: join(dir, "missing.json") })).toBeNull();
  });

  it("reads origin/HEAD of a checkout", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-git-"));
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    expect(knownDefaultBranch(dir, {})).toBe("trunk");
  });

  it("is not named as main or master in the runner's code", () => {
    const found: string[] = [];
    for (const f of walk(join(ROOT, "runner/src"), (p) => p.endsWith(".ts"))) {
      const rel = relative(ROOT, f).split("\\").join("/");
      const code = readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join("\n");
      if (/["'`](origin\/)?(main|master)["'`]/.test(code.replace(/args\["main"\]/g, ""))) found.push(rel);
    }
    expect(found).toEqual([]);
  });
});

describe("strict mode and the firewall program", () => {
  const roles = ["builder", "builder-host", "verifier", "verifier-host"].map((r) => `factory-role-${r}`).concat("factory-setup-walkthrough");

  it("every role workflow is strict", () => {
    for (const r of roles) {
      const text = readFileSync(join(ROOT, `templates/workflows/${r}.md`), "utf8");
      expect(/^strict: true$/m.test(text), r).toBe(true);
    }
  });

  it("no workflow swaps the firewall program or keeps a list of hosts for it", () => {
    for (const f of walk(join(ROOT, "templates/workflows"), (p) => /\.(md|ya?ml)$/.test(p))) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/awf\.real|FACTORY_EGRESS_HOSTS|sudo[^\n]*\bawf\b/);
    }
  });
});

describe("the installed workflows name no branch of their own", () => {
  it("leave the push filter for the installer to fill with the repository's default branch", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const dirs = [join(here, "../../templates/workflows"), join(here, "../../templates/runner-pin")];
    for (const dir of dirs) {
      for (const f of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
        const text = readFileSync(join(dir, f), "utf8");
        expect(text, f).not.toMatch(/branches:\s*\[[^\]]*\b(main|master)\b/);
      }
    }
  });
});
