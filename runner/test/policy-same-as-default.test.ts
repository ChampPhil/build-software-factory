import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCheckPrPolicy } from "../src/commands/check-pr.js";
import type { GitHub } from "../src/lib/github.js";

const dir = mkdtempSync(join(tmpdir(), "bsf-policy-"));
mkdirSync(join(dir, ".factory", "definition"), { recursive: true });
cpSync(resolve(__dirname, "..", "..", "templates", "definition", "policy.yaml"), join(dir, ".factory", "definition", "policy.yaml"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A pull request whose branch is `files`, and a default branch that holds `onDefault` (path to blob id). */
function fake(files: Array<{ filename: string; sha: string; status?: string }>, onDefault: Record<string, string>): GitHub {
  return {
    repo: "o/r",
    get: async (path: string) => {
      if (/\/pulls\/7\/files/.test(path)) return files;
      if (/\/pulls\/7$/.test(path)) return { head: { ref: "factory/product_work/abc" }, base: { repo: { default_branch: "main" } } };
      const m = /\/contents\/(.+)\?ref=main$/.exec(path);
      if (m && onDefault[decodeURIComponent(m[1]!)]) return { sha: onDefault[decodeURIComponent(m[1]!)] };
      throw new Error("404");
    },
  } as unknown as GitHub;
}

describe("a protected file that already matches the default branch is not this work's edit", () => {
  it("lets work built on a pull request that trails the default branch through", async () => {
    const gh = fake([{ filename: ".github/workflows/factory-work.yml", sha: "aaa" }, { filename: "app/page.ts", sha: "b" }], { ".github/workflows/factory-work.yml": "aaa" });
    expect((await runCheckPrPolicy({ gh, repoDir: dir, prNumber: 7 })).ok).toBe(true);
  });

  it("still stops a real edit to a protected file", async () => {
    const gh = fake([{ filename: ".github/workflows/factory-work.yml", sha: "edited" }], { ".github/workflows/factory-work.yml": "aaa" });
    const r = await runCheckPrPolicy({ gh, repoDir: dir, prNumber: 7 });
    expect(r.ok).toBe(false);
    expect(r.violations.join(" ")).toContain("factory-work.yml");
  });

  it("still stops a protected file the default branch does not have", async () => {
    const gh = fake([{ filename: ".github/workflows/new.yml", sha: "x" }], {});
    expect((await runCheckPrPolicy({ gh, repoDir: dir, prNumber: 7 })).ok).toBe(false);
  });
});
