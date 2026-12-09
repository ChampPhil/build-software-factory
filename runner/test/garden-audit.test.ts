import { describe, it, expect, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Guardrail, GuardrailList } from "../src/lib/guardrails.js";
import {
  changedBetween, fileListVersion, headCommit, listVersion, proseRulesFor, proseToRead, ruleVersion, trackedHashes, withFilesChecked, worthReading,
  type GardenAudit,
} from "../src/lib/garden-audit.js";

const prose = (id: string, scope: string[], rule = "Check the input on the server."): Guardrail => ({
  id, kind: "prose", title: `Rule ${id}`, rule, scope, why: "Clients can lie.", origin: "setup", status: "active", bad: "trust it", good: "check it",
});
const list = (...guardrails: Guardrail[]): GuardrailList => ({ schema: "guardrails/1", guardrails });

const audit = (files: GardenAudit["files"]): GardenAudit => ({ schema: "garden-audit/1", commit: "a".repeat(40), list_version: "v", files, parts: {} });

describe("what a rule is, as a fingerprint", () => {
  it("changes when the rule's words change, and not otherwise", () => {
    expect(ruleVersion(prose("a", ["src/**"]))).toBe(ruleVersion(prose("a", ["src/**"])));
    expect(ruleVersion(prose("a", ["src/**"]))).not.toBe(ruleVersion(prose("a", ["src/**"], "Check everything.")));
    expect(ruleVersion(prose("a", ["src/**"]))).not.toBe(ruleVersion(prose("a", ["lib/**"])));
  });

  it("does not depend on the order the rules are listed in", () => {
    const a = prose("a", ["src/**"]);
    const b = prose("b", ["src/**"]);
    expect(listVersion(list(a, b))).toBe(listVersion(list(b, a)));
    expect(fileListVersion([a, b])).toBe(fileListVersion([b, a]));
  });

  it("ignores a rule that is only proposed", () => {
    const waiting: Guardrail = { ...prose("b", ["src/**"]), status: "proposed" };
    expect(listVersion(list(prose("a", ["src/**"]), waiting))).toBe(listVersion(list(prose("a", ["src/**"]))));
  });
});

describe("which prose rules cover a file", () => {
  it("matches by the rule's paths, and a rule with no paths covers nothing", () => {
    const l = list(prose("a", ["src/**"]), prose("b", ["docs/**"]), prose("c", []));
    expect(proseRulesFor(l, "src/x.ts").map((g) => g.id)).toEqual(["a"]);
    expect(proseRulesFor(l, "README.md")).toEqual([]);
  });
});

describe("files worth reading", () => {
  it("skips media, locks, minified and built files", () => {
    for (const p of ["logo.png", "package-lock.json", "app.min.js", "dist/main.js", "node_modules/x/index.js", "a.map", "Cargo.lock"]) expect(worthReading(p), p).toBe(false);
    for (const p of ["src/app.ts", "docs/guide.md", "main.py", "Makefile"]) expect(worthReading(p), p).toBe(true);
  });
});

describe("which files are read tonight", () => {
  const l = list(prose("a", ["src/**"]));
  const tracked = new Map([["src/a.ts", "h1"], ["src/b.ts", "h2"], ["README.md", "h3"], ["src/logo.png", "h4"]]);
  const version = fileListVersion(proseRulesFor(l, "src/a.ts"));

  it("reads everything in scope when nothing was ever checked, and nothing outside it", () => {
    const work = proseToRead(l, tracked, null);
    expect(work.map((w) => w.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(work.every((w) => w.why === "new")).toBe(true);
  });

  it("reads nothing that was checked at this hash against these rules", () => {
    const done = audit({ "src/a.ts": { hash: "h1", list_version: version }, "src/b.ts": { hash: "h2", list_version: version } });
    expect(proseToRead(l, tracked, done)).toEqual([]);
  });

  it("reads a file whose hash changed", () => {
    const done = audit({ "src/a.ts": { hash: "old", list_version: version }, "src/b.ts": { hash: "h2", list_version: version } });
    const work = proseToRead(l, tracked, done);
    expect(work.map((w) => [w.path, w.why])).toEqual([["src/a.ts", "changed"]]);
  });

  it("reads every file a rule that was added or changed since now covers", () => {
    const done = audit({ "src/a.ts": { hash: "h1", list_version: "from-an-older-rule" }, "src/b.ts": { hash: "h2", list_version: version } });
    expect(proseToRead(l, tracked, done).map((w) => [w.path, w.why])).toEqual([["src/a.ts", "rule"]]);
    // A new rule over a folder that was never covered reads its files, and only those.
    const wider = list(prose("a", ["src/**"]), prose("z", ["README.md"]));
    const after = proseToRead(wider, tracked, audit({
      "src/a.ts": { hash: "h1", list_version: fileListVersion(proseRulesFor(wider, "src/a.ts")) },
      "src/b.ts": { hash: "h2", list_version: fileListVersion(proseRulesFor(wider, "src/b.ts")) },
    }));
    expect(after.map((w) => w.path)).toEqual(["README.md"]);
  });

  it("puts what was never read first, then what a rule newly covers, then what changed", () => {
    const done = audit({ "src/b.ts": { hash: "x", list_version: version }, "README.md": { hash: "h3", list_version: "stale" } });
    const wider = list(prose("a", ["src/**"]), prose("z", ["README.md"]));
    const work = proseToRead(wider, tracked, done);
    expect(work.map((w) => w.why)).toEqual(["new", "rule", "changed"]);
  });

  it("leaves out files an open cleanup already claims", () => {
    expect(proseToRead(l, tracked, null, new Set(["src/a.ts"])).map((w) => w.path)).toEqual(["src/b.ts"]);
  });

  it("reads nothing when there are no prose rules", () => {
    expect(proseToRead(list(), tracked, null)).toEqual([]);
  });
});

describe("recording what was checked", () => {
  it("adds the files checked, keeps the others, and forgets files that no longer exist", () => {
    const before = audit({ "gone.ts": { hash: "g", list_version: "v" }, "keep.ts": { hash: "k", list_version: "v" } });
    const tracked = new Map([["keep.ts", "k"], ["new.ts", "n"]]);
    const after = withFilesChecked(before, [{ path: "new.ts", hash: "n", version: "v2" }], tracked);
    expect(Object.keys(after.files).sort()).toEqual(["keep.ts", "new.ts"]);
    expect(after.files["new.ts"]).toEqual({ hash: "n", list_version: "v2" });
  });
});

describe("reading git", () => {
  let repo: string;
  let first: string;

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), "garden-audit-"));
    const git = (...args: string[]): void => void execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    git("init", "-q");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src/a.ts"), "export const a = 1;\n");
    writeFileSync(join(repo, "README.md"), "hello\n");
    git("add", "-A");
    git("commit", "-qm", "one");
    first = headCommit(repo);
    writeFileSync(join(repo, "src/a.ts"), "export const a = 2;\n");
    git("add", "-A");
    git("commit", "-qm", "two");
  });

  it("hashes every tracked file without reading it into the run", () => {
    const hashes = trackedHashes(repo);
    expect([...hashes.keys()].sort()).toEqual(["README.md", "src/a.ts"]);
    expect(hashes.get("src/a.ts")).toMatch(/^[0-9a-f]{40}$/);
  });

  it("lists what changed since a commit", () => {
    expect(changedBetween(repo, first)).toEqual(["src/a.ts"]);
  });

  it("says it cannot tell when the older commit is not in this clone", () => {
    expect(changedBetween(repo, "f".repeat(40))).toBeNull();
  });

  it("lists every file when the starting point is the empty tree", () => {
    expect([...(changedBetween(repo, "4b825dc642cb6eb9a060e54bf8d69288fbee4904") ?? [])].sort()).toEqual(["README.md", "src/a.ts"]);
  });
});
