import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARDRAILS_MD_PATH, GUARDRAILS_PATH, parseGuardrails, renderGuardrailsMd } from "../src/lib/guardrails.js";
import { guardrailListProblems, runStaticGate } from "../src/commands/gates-run.js";

const LIST = `schema: guardrails/1
guardrails:
  - id: no-raw-fetch
    kind: prose
    title: Calls go through the client
    rule: Never call fetch directly.
    scope: ["src/**"]
    why: One place adds auth.
    origin: setup
    status: active
    bad: fetch(url)
    good: client.get(url)
`;

function repo(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "bsf-gl-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const base = { schema: "baselines/1", rules: {} } as const;
const cov = { schema: "coverage/1", high_pct: 0, floor_pct: 0, tolerance_pts: 1, diff_min_pct: 0, skips: { count: 0, cap: 10 } } as never;
const policy = {
  schema: "policy/1",
  trust: { associations: ["OWNER"], accept_label: "factory:accept" },
  paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], tests: ["**/*.test.*"], protected: [] },
  pipelines: { product_work: { may_change: ["code", "tests"] } },
  tests: { declared_edits: "required" },
  weakening: { requires: "trusted_human_approval", detects: ["rule_removed", "baseline_raised", "coverage_floor_lowered", "native_suppressions_added"] },
} as never;
const gate = (root: string) =>
  runStaticGate({ root, policy, baselineBefore: base, baselineAfter: base, coverageBefore: cov, coverageAfter: cov, changedFiles: [] });

describe("the static gate checks the guardrail list against the checkers", () => {
  it("has nothing to say about a repo with no list and no checker rules", () => {
    expect(guardrailListProblems(repo())).toEqual([]);
  });

  it("names a checker rule the list does not hold", () => {
    const root = repo({ ".factory/guardrails/semgrep/r.yaml": "rules:\n  - id: stray\n" });
    expect(guardrailListProblems(root).join(" ")).toContain("semgrep/stray is configured in a tool but is not in the guardrail list");
  });

  it("names a list file that cannot be read", () => {
    const root = repo({ [GUARDRAILS_PATH]: "schema: guardrails/1\nguardrails: [oops" });
    expect(guardrailListProblems(root)[0]).toContain("cannot be read");
  });

  it("names a rendered copy that is out of date", () => {
    const root = repo({ [GUARDRAILS_PATH]: LIST, [GUARDRAILS_MD_PATH]: "old" });
    expect(guardrailListProblems(root).join(" ")).toContain("is out of date");
  });

  it("is quiet when the list, the rendered copy and the checkers agree", () => {
    const root = repo({ [GUARDRAILS_PATH]: LIST, [GUARDRAILS_MD_PATH]: renderGuardrailsMd(parseGuardrails(LIST)) });
    expect(guardrailListProblems(root)).toEqual([]);
  });

  it("fails the gate, in plain words, when they disagree", async () => {
    const root = repo({ [GUARDRAILS_PATH]: LIST, [GUARDRAILS_MD_PATH]: "old" });
    const r = await gate(root);
    expect(r.conclusion).toBe("failure");
    expect(r.guardrailProblems.length).toBeGreaterThan(0);
    expect(r.summary).toContain("The guardrail list and the checkers disagree");
  });

  it("does not fail the gate when they agree", async () => {
    const root = repo({ [GUARDRAILS_PATH]: LIST, [GUARDRAILS_MD_PATH]: renderGuardrailsMd(parseGuardrails(LIST)) });
    const r = await gate(root);
    expect(r.guardrailProblems).toEqual([]);
    expect(r.conclusion).not.toBe("failure");
  });
});
