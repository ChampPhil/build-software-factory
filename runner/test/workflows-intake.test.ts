import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

function root(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "templates"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}
const wf = (name: string) => parse(readFileSync(join(root(), "templates/workflows", name), "utf8")) as Record<string, any>;

describe("factory-intake (fix 4)", () => {
  const intake = wf("factory-intake.yml");

  it("has no workflow-level concurrency: a pending run cannot cancel another's record", () => {
    expect(intake["concurrency"]).toBeUndefined();
  });

  it("is one job that runs one at a time, queueing every pending run and never cancelling one", () => {
    expect(Object.keys(intake["jobs"])).toEqual(["intake"]);
    const j = intake["jobs"]["intake"];
    expect(j["concurrency"]).toEqual({ group: "factory-intake", "cancel-in-progress": false, queue: "max" });
    const run = j["steps"].map((s: { run?: string }) => s.run ?? "").join("\n");
    expect(run).toMatch(/^\s*bsf intake\s*$/m);
  });
});

describe("bot noise (fix 5)", () => {
  it("intake ignores a bot's issue events but not a CI run or the dashboard's dispatch", () => {
    const i = wf("factory-intake.yml")["jobs"];
    for (const job of ["intake"]) {
      const cond = String(i[job]["if"]);
      expect(cond).toContain("github.event.sender.type != 'Bot'");
      expect(cond).toContain("workflow_run");
      expect(cond).toContain("workflow_dispatch");
    }
  });

  it("policy skips labels it does not judge, and scopes concurrency to the job so skipped labels never cancel an active check", () => {
    const policyWf = wf("factory-policy.yml");
    expect(policyWf["concurrency"]).toBeUndefined();
    expect(policyWf["jobs"]["policy"]["concurrency"]).toEqual({
      group: "factory-policy-${{ github.event.pull_request.number }}",
      "cancel-in-progress": true,
    });
    const cond = String(policyWf["jobs"]["policy"]["if"]);
    expect(cond).toContain("factory:hardening");
    expect(cond).not.toContain("factory:cleared");
    expect(cond).not.toContain("factory:escalated");
  });

  it("merge ignores a check suite with no pull request", () => {
    const cond = String(wf("factory-merge.yml")["jobs"]["queue"]["if"]);
    expect(cond).toContain("check_suite.pull_requests");
  });
});

describe("factory-run routes on state", () => {
  const run = wf("factory-run.yml")["jobs"];
  it("exposes skip_triage and needs_reproduce from plan", () => {
    expect(run["plan"]["outputs"]["skip_triage"]).toBeDefined();
    expect(run["plan"]["outputs"]["needs_reproduce"]).toBeDefined();
  });
  it("holds no conversation inside a run, and reproduces a bug before its spec", () => {
    expect(Object.keys(run).filter((j) => /brainstorm/.test(j))).toEqual([]);
    expect(JSON.stringify(run)).not.toMatch(/brainstorm/);
    expect(String(run["reproduce"]["if"])).toContain("needs_reproduce == 'true'");
    expect(String(run["spec"]["if"])).toContain("needs.reproduce.result == 'skipped' || needs.reproduced.outputs.proceed == 'true'");
  });
});
