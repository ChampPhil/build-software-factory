import { describe, it, expect } from "vitest";
import { guardrailRemoval } from "../src/commands/intake-run.js";

describe("Remove on the Guardrails page", () => {
  it("is a dispatch naming the guardrail, and nothing else is", () => {
    const p = { inputs: { kind: "guardrail_remove", title: "no-fetch" }, sender: { login: "philip" } } as never;
    expect(guardrailRemoval("workflow_dispatch", p)).toMatchObject({ id: "no-fetch", by: "philip" });
    expect(guardrailRemoval("issues", p)).toBeNull();
    expect(guardrailRemoval("workflow_dispatch", { inputs: { kind: "candidate_reject", title: "x" } } as never)).toBeNull();
    expect(guardrailRemoval("workflow_dispatch", { inputs: { kind: "guardrail_remove", title: " " } } as never)).toBeNull();
  });
});
