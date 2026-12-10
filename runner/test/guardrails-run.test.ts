import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runStaticTools } from "../src/commands/gates-run.js";
import { runDeclaredGuardrails } from "../src/commands/guardrails-run.js";
import type { Run } from "../src/commands/guardrails-prove.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

const LIST = `schema: guardrails/1
guardrails:
  - id: readme-sections
    kind: static
    title: READMEs have their sections
    rule: Every service README has its required sections.
    why: A missing section was only ever noticed by a person.
    origin: hardening
    status: active
    scope:
      - services/*/README.md
    tool:
      id: script
      rule: readme-sections
      command: node check.mjs {file}
      ext: .md
    bad: "# x"
    good: "# x\\n\\n## Tests\\n"
`;

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-gr-"));
  made.push(dir);
  const all = { ".factory/guardrails/guardrails.yaml": LIST, ...files };
  for (const [p, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  return dir;
}

/** A stand-in for the rule's command: a file whose path says "short" prints two complaints and fails. */
const fake: Run = async (command) => (command.includes("short") ? { code: 1, timedOut: false, output: "missing Tests\nmissing Boundaries\n" } : { code: 0, timedOut: false, output: "" });

describe("running the command a static guardrail declares", () => {
  it("counts a failing file once, however much it printed, and only in the rule's scope", async () => {
    const root = repo({
      "services/a/README.md": "# a",
      "services/short/README.md": "# short",
      "docs/short/README.md": "# out of scope",
      "services/short/code.py": "x = 1",
    });
    const { results, unavailable } = await runDeclaredGuardrails(root, fake);
    expect(unavailable).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]?.counts).toEqual({ "readme-sections": { "services/short/README.md": 1 } });
    expect(results[0]?.findings.map((f) => f.message)).toEqual(["missing Tests", "missing Boundaries"]);
  });

  it("measures a rule that finds nothing as zero, so its recorded old cases show as fixed", async () => {
    const { results } = await runDeclaredGuardrails(repo({ "services/a/README.md": "# a" }), fake);
    expect(results[0]?.counts).toEqual({ "readme-sections": {} });
  });

  it("counts a failure that printed nothing as one violation", async () => {
    const quiet: Run = async () => ({ code: 3, timedOut: false, output: "" });
    const { results } = await runDeclaredGuardrails(repo({ "services/a/README.md": "# a" }), quiet);
    expect(results[0]?.counts["readme-sections"]).toEqual({ "services/a/README.md": 1 });
    expect(results[0]?.findings[0]?.message).toContain("exit code 3");
  });

  it("says a command that never finished could not be run, instead of calling the files clean", async () => {
    const slow: Run = async () => ({ code: null, timedOut: true, output: "" });
    const { results, unavailable } = await runDeclaredGuardrails(repo({ "services/a/README.md": "# a" }), slow);
    expect(results).toEqual([]);
    expect(unavailable[0]?.tool).toBe("readme-sections");
  });

  it("leaves a rule in a named tool to that tool, so it is not run twice", async () => {
    const named = LIST.replace("id: script", "id: ruff");
    const root = repo({ ".factory/guardrails/guardrails.yaml": named, "services/short/README.md": "# short" });
    expect(await runDeclaredGuardrails(root, fake)).toEqual({ results: [], unavailable: [] });
  });

  it("says a script rule with no command cannot run, instead of skipping it", async () => {
    const noCommand = LIST.replace("      command: node check.mjs {file}\n", "");
    const root = repo({ ".factory/guardrails/guardrails.yaml": noCommand, "services/a/README.md": "# a" });
    const { results, unavailable } = await runDeclaredGuardrails(root, fake);
    expect(results).toEqual([]);
    expect(unavailable[0]?.detail).toContain("nothing runs it");
  });

  it("runs nothing when the list has no script rule", async () => {
    const root = repo({ ".factory/guardrails/guardrails.yaml": "schema: guardrails/1\nguardrails: []\n", "services/a/README.md": "# a" });
    expect(await runDeclaredGuardrails(root, fake)).toEqual({ results: [], unavailable: [] });
  });

  it("is part of the static run that setup, the gate and the nightly check share, with a real command", async () => {
    const root = repo({
      "check.mjs": "import { readFileSync } from 'node:fs'; process.exit(readFileSync(process.argv[2], 'utf8').includes('short') ? 1 : 0);",
      "services/a/README.md": "# a",
      "services/b/README.md": "# short",
    });
    const { results, unavailable } = await runStaticTools(root);
    expect(unavailable).toEqual([]);
    const mine = results.find((r) => r.tool === "readme-sections");
    expect(mine?.counts).toEqual({ "readme-sections": { "services/b/README.md": 1 } });
  });
});
