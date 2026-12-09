import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchPoint } from "../src/lib/branch-point.js";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, "-c", "user.email=t@t.t", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim();
}

describe("branchPoint", () => {
  // Seen live: a pull request made before a guardrail was added to the base was told it had removed it.
  it("is where the branch left the base, not where the base is now", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-branch-point-"));
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a"), "1");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "one");
    const left = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "-b", "change");
    writeFileSync(join(dir, "b"), "x");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "the change");
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "a"), "2");
    git(dir, "commit", "-q", "-am", "the base moves on");
    git(dir, "checkout", "-q", "change");
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      expect(branchPoint("main")).toBe(left);
      expect(branchPoint("no-such-ref")).toBe("no-such-ref");
    } finally {
      process.chdir(cwd);
    }
  });
});
