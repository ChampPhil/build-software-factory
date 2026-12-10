import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUARDRAIL_CHECK_PREFIX, type PromiseAnswer } from "@bsf/shared";
import { guardrailChecksSkipped } from "../src/commands/agent-outputs.js";

const check = `${GUARDRAIL_CHECK_PREFIX} An invoice sends once. Do: press Send twice. Then this must be true: one email.`;
const skipped: PromiseAnswer = { promise: check, answer: "not_checked", why: "The change does not touch that code." };
const held: PromiseAnswer = { promise: check, answer: "holds", seen: "directly", evidence: "Pressed Send twice; one email row." };
const other: PromiseAnswer = { promise: "The page loads.", answer: "not_checked", why: "The app did not start." };

describe("a guardrail check answered not checked", () => {
  // Seen live: a verifier with 45 minutes spent 29 seconds and skipped three
  // guardrail checks because the change did not touch that code.
  it("is sent back once, saying the check is owed whatever the change touched", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-skipped-"));
    const said = guardrailChecksSkipped([skipped, held], dir);
    expect(said).toContain("1 guardrail check is");
    expect(said).toContain("owed on every change");
    expect(said).toContain("what stopped you");
  });

  it("is taken the second time, so a real gap still reaches a person", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-skipped-"));
    expect(guardrailChecksSkipped([skipped], dir)).not.toBeNull();
    expect(guardrailChecksSkipped([skipped], dir)).toBeNull();
  });

  it("says nothing when every guardrail check was done, or when another promise was not checked", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-skipped-"));
    expect(guardrailChecksSkipped([held, other], dir)).toBeNull();
  });
});
