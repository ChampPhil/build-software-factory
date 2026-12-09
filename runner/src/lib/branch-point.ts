import { execFileSync } from "node:child_process";

/**
 * Where a change branched off the base, not where the base is now.
 *
 * A pull request is judged by what it changed. If the base moved on after the
 * branch was made (a guardrail added, a baseline lowered), comparing against
 * the base's tip blames the pull request for what it never touched: the new
 * guardrail reads as removed by it. The branch point is the last place the two
 * agree. When the base cannot be resolved, the name is used as it was given.
 */
export function branchPoint(base: string): string {
  try {
    return execFileSync("git", ["merge-base", base, "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() || base;
  } catch {
    return base;
  }
}
