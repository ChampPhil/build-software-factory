/**
 * The sh-tool fixture: a command-line tool made of shell scripts, with one
 * static guardrail that names ShellCheck as its tool.
 *
 * Most of this runs with plain `sh` and nothing else. The ShellCheck part
 * skips cleanly when ShellCheck is not on the machine (the `sandbox-on-fixtures`
 * CI job installs it and runs the same fixture through the real trial).
 *
 * Exports:
 *     None. Vitest tests.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGuardrails } from "../src/lib/guardrails.js";
import { validate } from "../src/lib/schema.js";
import { parse as parseYaml } from "yaml";

const FIXTURE = resolve(__dirname, "..", "..", "fixtures", "sh-tool");
const RECIPE = resolve(__dirname, "..", "..", "tests", "sandbox-corpus", "sh-tool", "manifest.json");
const LIST = join(FIXTURE, ".factory", "guardrails", "guardrails.yaml");

/** Whether a program is on the PATH. */
function has(program: string): boolean {
  return spawnSync(program, ["--version"], { encoding: "utf8", windowsHide: true }).error === undefined;
}

const SH = has("sh");
const SHELLCHECK = has("shellcheck");

describe("the sh-tool fixture's guardrail list", () => {
  const doc = parseYaml(readFileSync(LIST, "utf8")) as unknown;

  it("is valid against schema/guardrails.json", () => {
    const result = validate("guardrails", doc);
    expect(result.ok ? [] : result.errors).toEqual([]);
    // The runner's own reader accepts it too.
    expect(parseGuardrails(readFileSync(LIST, "utf8")).guardrails).toHaveLength(1);
  });

  it("holds one static guardrail that declares ShellCheck as its tool, with a command and an extension", () => {
    const g = parseGuardrails(readFileSync(LIST, "utf8")).guardrails[0];
    expect(g?.kind).toBe("static");
    expect(g?.status).toBe("active");
    expect(g?.tool).toEqual({ id: "shellcheck", rule: "SC2086", command: "shellcheck {file}", ext: ".sh" });
  });

  it("has a bad example with an unquoted expansion and a good example with the quoted one", () => {
    const g = parseGuardrails(readFileSync(LIST, "utf8")).guardrails[0];
    expect(g?.bad).toMatch(/echo \$name/);
    expect(g?.good).toMatch(/echo "\$name"/);
  });
});

describe("the sh-tool fixture's recipe", () => {
  const m = JSON.parse(readFileSync(RECIPE, "utf8")) as Record<string, any>;

  it("has no web address and no commands but the test script", () => {
    expect(m.app_url).toBeNull();
    expect(m.commands).toEqual({ install: null, build: null, run: null, test: "sh test/run.sh" });
  });

  it("declares one way, the command line, ready when --help exits 0", () => {
    expect(m.use.ways).toHaveLength(1);
    expect(m.use.ways[0]).toMatchObject({ name: "the command line", start: null, ready_when: "bin/greet --help", reach: "bin/greet", tools: ["bin/greet"] });
  });

  it("declares ShellCheck as a static check with its config and ignore marker", () => {
    expect(m.static_checks).toEqual([
      expect.objectContaining({
        name: "shellcheck",
        command: "shellcheck -f gcc bin/greet lib/*.sh > shellcheck.txt || true",
        sarif: "shellcheck.txt",
        reader: "gcc",
        config: [".shellcheckrc"],
        ignores: { pattern: "# shellcheck disable" },
      }),
    ]);
    expect(existsSync(join(FIXTURE, ".shellcheckrc"))).toBe(true);
  });
});

describe.runIf(SH)("the tool itself, with plain sh", () => {
  it("passes its own tests", () => {
    const r = spawnSync("sh", ["test/run.sh"], { cwd: FIXTURE, encoding: "utf8", windowsHide: true });
    expect(r.stdout + r.stderr).toContain("all tests passed");
    expect(r.status).toBe(0);
  });

  it("answers --help with exit 0 and prints what the proof step saves", () => {
    const help = spawnSync("sh", ["bin/greet", "--help"], { cwd: FIXTURE, encoding: "utf8", windowsHide: true });
    expect(help.status).toBe(0);
    const proof = spawnSync("sh", ["bin/greet", "world"], { cwd: FIXTURE, encoding: "utf8", windowsHide: true });
    expect(proof.stdout).toBe("Hello, world.\n");
  });
});

describe.runIf(SHELLCHECK)("the guardrail's declared tool (needs ShellCheck on the machine)", () => {
  /** Write an example to a file with the declared extension and run the declared command on it. */
  function run(text: string): number | null {
    const g = parseGuardrails(readFileSync(LIST, "utf8")).guardrails[0];
    const dir = mkdtempSync(join(tmpdir(), "bsf-sh-tool-"));
    try {
      const file = join(dir, `example${g?.tool?.ext ?? ".sh"}`);
      writeFileSync(file, text);
      const command = (g?.tool?.command ?? "").replaceAll("{file}", `"${file}"`);
      return spawnSync(command, { shell: true, encoding: "utf8", windowsHide: true }).status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("flags the bad example and passes the good one", () => {
    const g = parseGuardrails(readFileSync(LIST, "utf8")).guardrails[0];
    expect(run(g?.bad ?? "")).not.toBe(0);
    expect(run(g?.good ?? "")).toBe(0);
  });

  it("passes the tool's own scripts", () => {
    const r = spawnSync("shellcheck bin/greet lib/*.sh test/run.sh", { cwd: FIXTURE, shell: true, encoding: "utf8", windowsHide: true });
    expect(r.stdout + r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});
