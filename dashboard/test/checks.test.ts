import { describe, it, expect } from "vitest";
import { groupChecks } from "../lib/checks";

const run = (id: number, name: string, status: string, conclusion: string | null) => ({ id, name, status, conclusion });

describe("a pull request's checks, as a person reads them", () => {
  it("lists one line per check, the newest run", () => {
    const g = groupChecks([run(1, "factory/policy", "in_progress", null), run(5, "factory/policy", "completed", "success")]);
    expect(g.applicable.map((c) => c.id)).toEqual([5]);
    expect(g.running).toEqual([]);
  });

  it("keeps a check that did not apply out of the failures and the running count", () => {
    const g = groupChecks([run(1, "factory/pr-report", "completed", "neutral"), run(2, "briefer", "completed", "skipped"), run(3, "factory/gates", "completed", "failure")]);
    expect(g.notApplicable.map((c) => c.name)).toEqual(["factory/pr-report", "briefer"]);
    expect(g.failing.map((c) => c.name)).toEqual(["factory/gates"]);
  });

  it("tells a check waiting on a person apart from a failure", () => {
    const g = groupChecks([run(1, "factory/policy", "completed", "action_required")]);
    expect(g.failing).toEqual([]);
    expect(g.waitingOnYou.map((c) => c.name)).toEqual(["factory/policy"]);
  });
});
