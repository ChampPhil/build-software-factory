import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proveGuardrails, proveStatic, formatProofs } from "../src/commands/guardrails-prove.js";
import { READERS, readCoverage, runSarifCheck } from "../src/lib/tools.js";
import {
  declaredConfigPaths, ignoreCounts, runCoverageGate, runStaticGate, runStaticTools, withDeclaredConfigs,
} from "../src/commands/gates-run.js";
import { homeWritesToKeep, HOME_DOWNLOAD_CACHES } from "../src/commands/command-cache.js";
import { scanConfigNames } from "../src/commands/env-names.js";
import type { Guardrail } from "../src/lib/guardrails.js";
import type { StaticCheck } from "../src/commands/sandbox.js";
import type { Policy } from "../src/lib/types.js";

const tmp = (): string => mkdtempSync(join(tmpdir(), "bsf-decl-"));

/** A checker that fails any file containing the word BAD. */
const FAILS_ON_BAD = "node -e \"process.exit(require('fs').readFileSync(process.argv[1],'utf8').includes('BAD')?1:0)\" {file}";

function guardrail(over: Partial<Guardrail> & { tool?: Guardrail["tool"] }): Guardrail {
  return { id: "g1", kind: "static", status: "active", bad: "BAD thing", good: "fine thing", tool: { id: "shellcheck", rule: "r1", command: FAILS_ON_BAD, ext: ".sh" }, ...over } as Guardrail;
}

describe("proving a static guardrail by its declared command", () => {
  it("passes when the command fails the bad example and passes the good one", async () => {
    expect((await proveStatic(tmp(), guardrail({}))).ok).toBe(true);
  });

  it("writes the examples with the declared extension", async () => {
    const seen: string[] = [];
    const run = (cmd: string): Promise<{ code: number; timedOut: boolean; output: string }> => {
      seen.push(cmd);
      return Promise.resolve({ code: seen.length === 1 ? 1 : 0, timedOut: false, output: "" });
    };
    const out = await proveStatic(tmp(), guardrail({ tool: { id: "x", rule: "r", command: "check {file}", ext: ".sh" } }), run);
    expect(out.ok).toBe(true);
    expect(seen[0]).toMatch(/check ".*bad\.sh"/);
    expect(seen[1]).toMatch(/check ".*good\.sh"/);
  });

  it("refuses a command that exits 0 on both examples, and says why in plain words", async () => {
    const out = await proveStatic(tmp(), guardrail({ tool: { id: "x", rule: "r", command: "node -e \"process.exit(0)\" {file}", ext: ".sh" } }));
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.why).toContain("would not catch a real mistake");
  });

  it("refuses a command that fails both examples", async () => {
    const out = await proveStatic(tmp(), guardrail({ tool: { id: "x", rule: "r", command: "node -e \"process.exit(2)\" {file}", ext: ".sh" } }));
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.why).toContain("cannot tell them apart");
  });

  it("refuses an active static guardrail with no command and no built-in runner, instead of passing it", async () => {
    const g = guardrail({ tool: { id: "shellcheck", rule: "r1" } });
    const out = await proveStatic(tmp(), g);
    expect(out.ok).toBe(false);
    expect(out.ok === false && out.why).toContain('"command"');
    const list = { schema: "guardrails/1", guardrails: [g] } as never;
    const all = await proveGuardrails({ root: tmp(), list });
    expect(formatProofs(all).join("\n")).toContain("FAILED g1");
  });
});

describe("the static gate runs only what is declared", () => {
  const base = { schema: "baselines/1", rules: {} } as const;
  const cov = { schema: "coverage/1", high_pct: 0, floor_pct: 0, tolerance_pts: 1, diff_min_pct: 0, skips: { count: 0, cap: 10 } } as never;
  const policy = {
    schema: "policy/1",
    trust: { associations: ["OWNER"], accept_label: "factory:accept" },
    paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], tests: ["**/*.test.*"], protected: [] },
    pipelines: { product_work: { may_change: ["code", "tests"] } },
    tests: { declared_edits: "required" },
    weakening: { requires: "trusted_human_approval", detects: ["native_suppressions_added"] },
  } as unknown as Policy;
  const gate = (root: string, checks: StaticCheck[]) =>
    runStaticGate({ root, policy, baselineBefore: base, baselineAfter: base, coverageBefore: cov, coverageAfter: cov, changedFiles: [], declared: { checks } });

  it("looks at no tool's files: a repo full of linter config runs nothing when nothing is declared", async () => {
    const dir = tmp();
    for (const f of ["pyproject.toml", "ruff.toml", "Cargo.toml", "go.mod", "Gemfile", ".rubocop.yml"]) writeFileSync(join(dir, f), "[tool.ruff]\n");
    mkdirSync(join(dir, ".factory/guardrails/semgrep"), { recursive: true });
    const r = await runStaticTools(dir);
    expect(r.results).toEqual([]);
    expect(r.unavailable).toEqual([]);
  });

  it("says no static check is declared, and is neutral, not a pass", async () => {
    const r = await gate(tmp(), []);
    expect(r.conclusion).toBe("neutral");
    expect(r.summary).toContain("No static check is declared for this repository");
  });

  it("runs a declared check with a named reader", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "make.cjs"), `require('fs').writeFileSync('r.json', JSON.stringify([{filePath: require('path').join(process.cwd(),'a.js'), messages:[{ruleId:'no-x',severity:2,message:'m',line:1}]}]))`);
    const r = await runStaticTools(dir, { checks: [{ name: "js-lint", command: "node make.cjs", sarif: "r.json", reader: "eslint" }] });
    expect(r.results[0]?.counts).toEqual({ "no-x": { "a.js": 1 } });
  });

  it("fails a declared check that names a reader it does not have", async () => {
    const r = await runSarifCheck(tmp(), { name: "c", command: "true", sarif: "o", reader: "nope" });
    expect(r.unavailable).toBe(true);
    expect(r.detail).toContain('no reader named "nope"');
  });

  it("has a named reader for each built-in tool output", () => {
    expect(Object.keys(READERS).sort()).toEqual(["clippy", "eslint", "gcc", "go-vet", "rubocop", "ruff", "sarif", "semgrep"]);
  });

  it("reads the built-in readers' output shapes", () => {
    expect(READERS["go-vet"]!("/r", "./pkg/a.go:3:2: bad thing\n", "x").counts).toEqual({ "go-vet": { "pkg/a.go": 1 } });
    expect(READERS["ruff"]!("/r", JSON.stringify([{ code: "E1", message: "m", filename: "a.py", location: { row: 2 } }]), "x").counts).toEqual({ E1: { "a.py": 1 } });
    expect(READERS["semgrep"]!("/r", JSON.stringify({ results: [{ check_id: "a.b.rule1", path: "a.js" }] }), "x").counts).toEqual({ rule1: { "a.js": 1 } });
    expect(READERS["rubocop"]!("/r", JSON.stringify({ files: [{ path: "a.rb", offenses: [{ cop_name: "Style/X" }] }] }), "x").counts).toEqual({ "Style/X": { "a.rb": 1 } });
    const clippy = JSON.stringify({ reason: "compiler-message", message: { code: { code: "clippy::x" }, level: "warning", message: "m", spans: [{ file_name: "src/a.rs", line_start: 1, is_primary: true }] } });
    expect(READERS["clippy"]!("/r", clippy, "x").counts).toEqual({ "clippy::x": { "src/a.rs": 1 } });
  });
});

describe("coverage is read only where it is declared", () => {
  function repoWithReports(): string {
    const dir = tmp();
    mkdirSync(join(dir, "coverage"), { recursive: true });
    writeFileSync(join(dir, "coverage", "lcov.info"), "SF:a.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n");
    writeFileSync(join(dir, "coverage", "coverage-summary.json"), JSON.stringify({ total: { lines: { pct: 90 } } }));
    writeFileSync(join(dir, "coverage.xml"), "<coverage/>");
    return dir;
  }

  it("reads nothing at the usual places when no report is declared", () => {
    expect(readCoverage(repoWithReports())).toBeNull();
  });

  it("says coverage is not measured here, without failing", async () => {
    const r = await runCoverageGate({ root: repoWithReports(), changedFiles: ["a.ts"], current: { schema: "coverage/1", floor_pct: 70, high_pct: 70, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 0, cap: 5 } } as never });
    expect(r.conclusion).toBe("neutral");
    expect(r.summary).toContain("Coverage is not measured here");
  });

  it("runs the declared convert command before reading the report", () => {
    const dir = tmp();
    writeFileSync(join(dir, "mk.cjs"), "require('fs').writeFileSync('out.lcov','SF:a.ts\\nDA:1,1\\nDA:2,0\\nLF:2\\nLH:1\\nend_of_record\\n')");
    expect(readCoverage(dir, { path: "out.lcov", format: "lcov" })).toBeNull();
    const c = readCoverage(dir, { path: "out.lcov", format: "lcov", convert: "node mk.cjs" });
    expect(c?.total_pct).toBe(50);
  });
});

describe("ignore entries a declared check names", () => {
  function gitRepo(): string {
    const dir = tmp();
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    return dir;
  }
  const commit = (dir: string) => {
    execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "c"], { cwd: dir, stdio: "ignore" });
  };

  it("counts the lines of an ignore file and the matches of a marker pattern, at the base and now", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, ".ignores"), "# note\na.sh\n");
    writeFileSync(join(dir, "x.sh"), "# lint-off one\n");
    commit(dir);
    execFileSync("git", ["branch", "base"], { cwd: dir, stdio: "ignore" });
    writeFileSync(join(dir, ".ignores"), "a.sh\nb.sh\nc.sh\n");
    writeFileSync(join(dir, "x.sh"), "# lint-off one\n# lint-off two\n");
    const checks: StaticCheck[] = [{ name: "sh", command: "true", sarif: "o", ignores: { file: ".ignores", pattern: "lint-off" } }];
    expect(ignoreCounts(dir, checks, "base", true)).toEqual({ "sh:entries": 1, "sh:markers": 1 });
    expect(ignoreCounts(dir, checks)).toEqual({ "sh:entries": 3, "sh:markers": 2 });
  });

  it("counts an eslint suppressions file by rule when it is declared", () => {
    const dir = tmp();
    writeFileSync(join(dir, "eslint-suppressions.json"), JSON.stringify({ "a.js": { "no-x": { count: 2 } } }));
    expect(ignoreCounts(dir, [{ name: "js", command: "true", sarif: "o", ignores: { file: "eslint-suppressions.json" } }])).toEqual({ "eslint:no-x": 2 });
    expect(ignoreCounts(dir, [{ name: "js", command: "true", sarif: "o" }])).toEqual({});
  });

  it("fails the gate when a declared ignore count grew", async () => {
    const dir = gitRepo();
    writeFileSync(join(dir, ".ignores"), "a.sh\n");
    commit(dir);
    execFileSync("git", ["branch", "base"], { cwd: dir, stdio: "ignore" });
    writeFileSync(join(dir, ".ignores"), "a.sh\nb.sh\n");
    const base = { schema: "baselines/1", rules: {} } as const;
    const cov = { schema: "coverage/1", high_pct: 0, floor_pct: 0, tolerance_pts: 1, diff_min_pct: 0, skips: { count: 0, cap: 10 } } as never;
    const policy = {
      schema: "policy/1", trust: { associations: ["OWNER"], accept_label: "factory:accept" },
      paths: { definition: [], guardrails: [], tests: [], protected: [] }, pipelines: {}, tests: { declared_edits: "required" },
      weakening: { requires: "trusted_human_approval", detects: ["native_suppressions_added"] },
    } as unknown as Policy;
    const checks: StaticCheck[] = [{ name: "sh", command: "true", sarif: "o", ignores: { file: ".ignores" } }];
    const r = await runStaticGate({ root: dir, policy, baselineBefore: base, baselineAfter: base, coverageBefore: cov, coverageAfter: cov, changedFiles: [], proseBase: "base", declared: { checks } });
    expect(r.weakening.map((w) => w.kind)).toContain("native_suppressions_added");
    expect(r.conclusion).toBe("failure");
  });
});

describe("protected files come from the declared checks", () => {
  it("lists each check's config files and ignore file, and adds them to the guardrail paths", () => {
    const checks: StaticCheck[] = [
      { name: "a", command: "true", sarif: "o", config: ["a.cfg", "b.cfg"], ignores: { file: "a.ignore" } },
      { name: "b", command: "true", sarif: "o", config: ["a.cfg"], ignores: { pattern: "x" } },
    ];
    expect(declaredConfigPaths(checks)).toEqual(["a.cfg", "a.ignore", "b.cfg"]);
    const policy = { paths: { guardrails: [".factory/guardrails/**", "a.cfg"] } } as unknown as Policy;
    expect(withDeclaredConfigs(policy, checks).paths.guardrails).toEqual([".factory/guardrails/**", "a.cfg", "a.ignore", "b.cfg"]);
    expect(withDeclaredConfigs(policy, [])).toBe(policy);
  });
});

describe("download caches", () => {
  it("keeps the defaults and adds the ones the record declares", () => {
    const home = "/home/u";
    const writes = [`${home}/.custom/dl/x`, `${home}/.npm/_cacache/y`, `${home}/.local/bin/tool`];
    expect(homeWritesToKeep(writes, home)).toEqual([`${home}/.custom/dl/x`, `${home}/.local/bin/tool`].map((p) => p).sort());
    expect(homeWritesToKeep(writes, home, [".custom/dl"])).toEqual([`${home}/.local/bin/tool`]);
    expect(HOME_DOWNLOAD_CACHES).toContain(".npm/_cacache");
  });
});

describe("the setting-name scan names no language", () => {
  it("reads a text file of any extension and skips pictures and prose", () => {
    const dir = tmp();
    writeFileSync(join(dir, "main.zig"), "const v = os.getenv(\"ZIG_SECRET\");\n");
    writeFileSync(join(dir, "app.lua"), "x = os.getenv(\"LUA_SECRET\")\n");
    writeFileSync(join(dir, "notes.md"), "os.getenv(\"IN_PROSE\")\n");
    writeFileSync(join(dir, "pic.png"), "os.getenv(\"IN_PICTURE\")\n");
    const names = scanConfigNames(dir).names;
    expect(names.has("ZIG_SECRET")).toBe(true);
    expect(names.has("LUA_SECRET")).toBe(true);
    expect(names.has("IN_PROSE")).toBe(false);
    expect(names.has("IN_PICTURE")).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("the gcc reader", () => {
  it("counts file:line:col: level: message [CODE] lines under their code", async () => {
    const { parseGccReport } = await import("../src/lib/tools.js");
    const out = [
      "lib/a.sh:19:14: warning: WANT_HELP appears unused. [SC2034]",
      "lib/a.sh:22:9: warning: STYLE appears unused. [SC2034]",
      "bin/b:3:1: error: expected a command",
      "not a finding line",
    ].join("\n");
    const r = parseGccReport("/repo", out, "shellcheck");
    expect(r.tool).toBe("shellcheck");
    expect(r.counts["SC2034"]).toEqual({ "lib/a.sh": 2 });
    expect(r.counts["error"]).toEqual({ "bin/b": 1 });
    expect(r.findings).toHaveLength(3);
    expect(r.findings[2]?.severity).toBe("error");
  });
});

describe("a declared proof command's {root}", () => {
  it("stands for the repository, since the examples are written in a scratch folder", async () => {
    const { proveStatic } = await import("../src/commands/guardrails-prove.js");
    const seen: string[] = [];
    const run = async (cmd: string) => { seen.push(cmd); return { code: seen.length === 1 ? 1 : 0, timedOut: false, output: "" }; };
    const g = { id: "x", kind: "static", scope: ["a.py"], bad: "b", good: "g", tool: { id: "t", rule: "r", command: "lint --config {root}/cfg {file}" } } as never;
    const r = await proveStatic("/repo", g, run);
    expect(r.ok).toBe(true);
    expect(seen[0]).toContain('--config "/repo"/cfg');
  });
});
