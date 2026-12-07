import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chooseAttemptBranch, attemptPrNumber, type ExistingPr } from "../src/lib/attempt-branch.js";

const item = { id: "wi_1", pr: 7 };
const open: ExistingPr = { number: 7, state: "open", merged: false, headRef: "factory/wi-1-abc", mergeableState: "clean" };

describe("later attempts reuse the branch and PR (F5)", () => {
  it("opens the first PR when there is none", () => {
    expect(chooseAttemptBranch({ item: { id: "wi_1" }, existingPr: null, branches: [] }).action).toBe("open-new");
  });
  it("pushes to an open factory PR whose branch exists", () => {
    expect(chooseAttemptBranch({ item, existingPr: open, branches: ["factory/wi-1-abc", "main"] })).toMatchObject({
      action: "push",
      pr: 7,
      branch: "factory/wi-1-abc",
      rebase: false,
    });
  });
  it("rebases when the PR is behind or in conflict, and still pushes", () => {
    for (const s of ["dirty", "behind"]) {
      expect(chooseAttemptBranch({ item, existingPr: { ...open, mergeableState: s }, branches: ["factory/wi-1-abc"] })).toMatchObject({ action: "push", rebase: true });
    }
  });
  it("opens a new PR only when the old one cannot be saved", () => {
    const b = ["factory/wi-1-abc"];
    expect(chooseAttemptBranch({ item, existingPr: { ...open, state: "closed" }, branches: b })).toMatchObject({ action: "open-new", supersedes: 7 });
    expect(chooseAttemptBranch({ item, existingPr: { ...open, state: "closed", merged: true }, branches: b })).toMatchObject({ action: "open-new" });
    expect(chooseAttemptBranch({ item, existingPr: open, branches: [] })).toMatchObject({ action: "open-new", reason: expect.stringContaining("no longer exists") });
    expect(chooseAttemptBranch({ item, existingPr: { ...open, headRef: "alice/fix" }, branches: ["alice/fix"] })).toMatchObject({ action: "open-new" });
  });
});

const ghFor = (pull: unknown, branchOk = true) =>
  ({
    repo: "o/r",
    pull: async () => {
      if (pull === null) throw new Error("404");
      return pull;
    },
    get: async () => {
      if (!branchOk) throw new Error("404");
      return {};
    },
  }) as never;
const pr = (o: object = {}) => ({ number: 7, state: "open", draft: true, head: { ref: "factory/wi-1-abc", sha: "s", repo: null }, mergeable_state: "clean", ...o });

describe("attemptPrNumber", () => {
  it("gives the open PR's number", async () => {
    expect((await attemptPrNumber(ghFor(pr()), item)).pr).toBe(7);
  });
  it("gives 0 for a closed PR, a missing branch, a failed lookup, or no PR", async () => {
    expect((await attemptPrNumber(ghFor(pr({ state: "closed" })), item)).pr).toBe(0);
    expect((await attemptPrNumber(ghFor(pr(), false), item)).pr).toBe(0);
    expect((await attemptPrNumber(ghFor(null), item)).pr).toBe(0);
    expect((await attemptPrNumber(ghFor(pr()), { id: "wi_1" })).pr).toBe(0);
  });
});

describe("the builder prompt tells later attempts to push, not to open another PR", () => {
  for (const f of ["factory-role-builder.md", "factory-role-builder-host.md"]) {
    it(f, () => {
      const t = readFileSync(resolve(__dirname, "../../templates/workflows", f), "utf8");
      expect(t).toContain("## One branch and one pull request for the work item");
      expect(t).toContain("push_to_pull_request_branch");
      expect(t).toContain("git rebase origin/");
    });
  }
});
