import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isProsePath, scanProse } from "../src/commands/repo-prose.js";

const roots: string[] = [];
function repoWith(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "prose-harness-"));
  roots.push(root);
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "# rules\n");
  }
  return root;
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const ALWAYS_FILES = [".github/copilot-instructions.md", "QWEN.md", ".qwen/QWEN.local.md", ".devin/global_rules.md", ".windsurfrules"];
const DIR_FILES = [
  ".github/instructions/ts.instructions.md",
  ".clinerules/a.md",
  ".cline/rules/a.md",
  ".continue/rules/a.md",
  ".devin/rules/a.md",
  ".windsurf/rules/a.md",
  ".kilo/rules/a.md",
  ".kilocode/rules/a.md",
  ".claude/rules/a.md",
];
const DROPPED = [".roorules", ".roo/rules/a.md", ".junie/guidelines.md", ".goosehints"];

describe("context files of each harness (plan 16.8)", () => {
  it.each(ALWAYS_FILES)("discovers %s as always-loaded", (f) => {
    const doc = scanProse(repoWith([f])).docs.find((d) => d.path === f);
    expect(doc?.load).toBe("always");
    expect(isProsePath(f)).toBe(true);
  });

  it.each(DIR_FILES)("discovers %s from its directory", (f) => {
    const doc = scanProse(repoWith([f])).docs.find((d) => d.path === f);
    expect(doc?.load).toBe("on_demand");
    expect(isProsePath(f)).toBe(true);
  });

  it.each(DROPPED)("does not discover the dropped %s", (f) => {
    const scan = scanProse(repoWith([f]));
    expect(scan.docs.map((d) => d.path)).not.toContain(f);
    expect(isProsePath(f)).toBe(false);
  });
});
