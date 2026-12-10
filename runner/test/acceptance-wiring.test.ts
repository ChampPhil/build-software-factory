import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { STAND_INS, modelFor } from "../src/lib/models.js";
import { roleText } from "./helpers/role-text.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string): string => readFileSync(join(REPO, rel), "utf8");

interface Job {
  needs?: string | string[];
  if?: string;
  steps?: { name?: string; run?: string; env?: Record<string, string> }[];
}
const gates = parse(read("templates/workflows/factory-gates.yml")) as { jobs: Record<string, Job> };
const needsOf = (j: Job | undefined): string[] => (typeof j?.needs === "string" ? [j.needs] : (j?.needs ?? []));

describe("the acceptance judge in the gates", () => {
  it("runs after the agent verification and its budget settle, and `record` waits for it", () => {
    const needs = needsOf(gates.jobs["acceptance"]);
    for (const j of ["plan", "agent-verification", "agent-verification-host", "agent-verification-budget", "agent-verification-host-budget"]) expect(needs).toContain(j);
    expect(needsOf(gates.jobs["record"])).toContain("acceptance");
    expect(gates.jobs["acceptance"]?.if).toContain("agent_verification == 'true'");
  });
  it("runs after every agent verification that ran, with no condition about surfaces, so a not-affected answer is always read a second time", () => {
    const cond = gates.jobs["acceptance"]?.if ?? "";
    expect(cond).not.toMatch(/surface|touch|changed/i);
    expect(read("templates/workflows/factory-gates.yml")).toContain("holds the second reader");
  });
  it("is a code step: it runs `bsf acceptance`, with its inputs in env, and no agent", () => {
    const steps = gates.jobs["acceptance"]?.steps ?? [];
    const run = steps.find((s) => (s.run ?? "").includes("bsf acceptance"));
    expect(run).toBeDefined();
    expect(run?.run).not.toContain("${{");
    expect(run?.env?.["WORK_ITEM"]).toContain("needs.plan.outputs.work_item");
    expect(run?.env?.["COMMIT"]).toContain("needs.plan.outputs.commit");
    expect(run?.env?.["ANTHROPIC_API_KEY"]).toContain("secrets.ANTHROPIC_API_KEY");
    expect(JSON.stringify(gates.jobs["acceptance"])).not.toContain("uses\":\"./.github/workflows/factory-role");
  });
  it("is told to `record`, which fails the gate when the judge could not run", () => {
    const record = gates.jobs["record"]?.steps?.find((s) => (s.run ?? "").includes("bsf gates record"));
    expect(record?.env?.["ACCEPTANCE"]).toContain("needs.acceptance.result");
    expect(record?.run).toContain('--acceptance "$ACCEPTANCE"');
  });
  it("is reached by a rerun of only the failed jobs when it was the one that failed", () => {
    expect(read("runner/src/commands/verdict.ts")).toContain("acceptance)( \\/ |$)");
  });
});

describe("the builder reads what the judge said no to", () => {
  const builder = roleText("builder");
  it("gets the capture files beside gate-failures.json, and is told how to read them", () => {
    expect(builder).toContain("bsf fetch-gate-failures \"$WORK_ITEM\" --out /tmp/gh-aw/agent/bsf/gate-failures.json --files-dir /tmp/gh-aw/agent/bsf/gate-failures/files");
    expect(builder).toContain("acceptance.items");
  });
  it("tells the builder, the hardener and the verifier to record a capture of each touched surface", () => {
    for (const role of ["builder", "hardener", "verifier"]) {
      const text = roleText(role);
      expect(text, role).toContain("--surface");
    }
  });
});

describe("the acceptance model", () => {
  it("is named in factory.yaml and, in an older factory.yaml, borrows the builder's", () => {
    const cfg = parse(read("templates/definition/factory.yaml")) as { models: Record<string, string> };
    expect(cfg.models["acceptance"]).toBeTruthy();
    expect(STAND_INS["acceptance"]).toBe("builder");
    expect(modelFor({ models: { builder: "the-builders-model" } }, "acceptance")).toBe("the-builders-model");
    expect(modelFor({ models: { builder: "b", acceptance: "own" } }, "acceptance")).toBe("own");
  });
});
