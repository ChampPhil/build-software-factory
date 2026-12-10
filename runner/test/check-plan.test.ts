import { describe, it, expect } from "vitest";
import { proofPlan, renderReport, type StoredReport } from "../src/commands/pr-report.js";
import { amendmentPolicyResult, policyCheckReport, recordedEnforcement } from "../src/commands/policy-run.js";

/**
 * Checks judge what the run planned, not what they happen to find.
 *
 * Correct PRs showed red checks by design: a PR report that wanted proof from
 * a verifier still running, or from a builder that never runs on a hardening
 * PR; an amendment whose boot was its proof judged as having none; a policy
 * check waiting for good on a repository that cannot require checks.
 */

const report = (role: string, commit?: string): StoredReport => ({
  role,
  attempt: 1,
  ...(commit === undefined ? {} : { commit }),
  report: { schema: "pr-report/2", summary: ["s"], blocks: [{ type: "file", file: "a.png", caption: "c" }] },
  media_commit: "m",
  media_prefix: "p",
  inline: {},
  problems: [],
  stored_at: "2026-12-03T00:00:00Z",
} as unknown as StoredReport);

describe("the PR report asks only for planned proof, and waits for planned roles", () => {
  it("waits while the verifier may still be running, instead of failing", () => {
    const p = proofPlan({ pipeline: "product_work", reports: [report("builder")], head: "h", gates: { done: false, agentPlanned: null } });
    expect(p.waitingOn).toMatch(/verifier/);
    expect(p.crashed).toEqual([]);
  });

  it("does not wait for a verifier the gates did not plan", () => {
    const p = proofPlan({ pipeline: "hardening", reports: [report("hardener")], head: "h", gates: { done: true, agentPlanned: false } });
    expect(p.waitingOn).toBeNull();
    expect(p.crashed).toEqual([]);
    expect(p.authorRole).toBe("hardener");
  });

  it("waits for the briefing when the gates have just reported, because the briefer has not written yet (vibecoding #139)", () => {
    const gates = { done: true, agentPlanned: true, briefingPending: true };
    const waiting = proofPlan({ pipeline: "product_work", reports: [report("builder"), report("verifier", "h")], head: "h", gates });
    expect(waiting.waitingOn).toBe("the briefing");
    const done = proofPlan({ pipeline: "product_work", reports: [report("builder"), report("verifier", "h"), report("briefer", "h")], head: "h", gates });
    expect(done.waitingOn).toBeNull();
    // Without the flag (the run that decides, after the briefer ended) a missing briefing is judged, not waited for.
    expect(proofPlan({ pipeline: "product_work", reports: [report("builder"), report("verifier", "h")], head: "h", gates: { done: true, agentPlanned: true } }).waitingOn).toBeNull();
  });

  it("calls a planned verifier that left no report a crashed step", () => {
    const p = proofPlan({ pipeline: "product_work", reports: [report("builder")], head: "h", gates: { done: true, agentPlanned: true } });
    expect(p.waitingOn).toBeNull();
    expect(p.crashed.join(" ")).toMatch(/crashed step/);
  });

  it("does not call a verifier a crash when a gate before it failed and it never started (harness #47)", () => {
    const p = proofPlan({ pipeline: "product_work", reports: [report("builder")], head: "h", gates: { done: true, agentPlanned: true, agentSkipped: true } });
    expect(p.crashed).toEqual([]);
  });

  it("ignores a verifier report about an older commit", () => {
    const p = proofPlan({ pipeline: "product_work", reports: [report("builder"), report("verifier", "old")], head: "new", gates: { done: false, agentPlanned: true } });
    expect(p.waitingOn).not.toBeNull();
  });

  it("names the missing author role as a crash, never as 'no proof'", () => {
    const r = renderReport({ repo: "o/r", kind: "change", reports: [], authorRole: "hardener" });
    expect(r.problems.join(" ")).toMatch(/hardener's report was not stored/);
    expect(r.problems.join(" ")).not.toMatch(/there is no proof/);
  });

  it("counts the boot that validated a setup or amendment PR as its proof", () => {
    const setup = { ...report("setup"), report: { schema: "pr-report/2", summary: ["Amend the sandbox"], blocks: [] } } as unknown as StoredReport;
    const r = renderReport({ repo: "o/r", kind: "setup", reports: [setup], links: [{ label: "The boot, and its logs", url: "https://x" }] });
    expect(r.problems.join(" ")).not.toMatch(/there is no proof/);
    const unlinked = renderReport({ repo: "o/r", kind: "setup", reports: [setup] });
    expect(unlinked.problems.join(" ")).toMatch(/there is no proof/);
  });
});

describe("policy reads setup's decision and judges amendments by the landing rules", () => {
  it("reads the recorded enforcement and nothing else", () => {
    expect(recordedEnforcement("enforcement:\n  branch_protection: off\n")).toBe("off");
    expect(recordedEnforcement("enforcement:\n  branch_protection: on\n")).toBe("on");
    expect(recordedEnforcement("enforcement:\n  branch_protection: auto\n")).toBeNull();
    expect(recordedEnforcement("pipelines: {}\n")).toBeNull();
    expect(recordedEnforcement(null)).toBeNull();
    expect(recordedEnforcement(":: not yaml")).toBeNull();
  });

  it("passes an amendment the landing rules would merge", () => {
    expect(policyCheckReport(amendmentPolicyResult([]), true).conclusion).toBe("success");
  });

  it("asks a person about an amendment the landing rules stop, and says why", () => {
    const r = policyCheckReport(amendmentPolicyResult(["it needs secrets main's sandbox does not: X"]), true);
    expect(r.conclusion).toBe("pending");
    // Where checks cannot be required it finishes, so nothing stays yellow for good.
    expect(policyCheckReport(amendmentPolicyResult(["x"]), false).conclusion).toBe("neutral");
  });
});

describe("video is strongly asked for and never required", () => {
  it("does not fail a UI change for lacking a video; it notes it", () => {
    const r = renderReport({ repo: "o/r", kind: "change", reports: [report("builder"), report("verifier")], needsVideo: true });
    expect(r.problems.join(" ")).not.toMatch(/video|recording/i);
    expect(r.degraded.join(" ")).toMatch(/no role recorded a video/);
  });
});
