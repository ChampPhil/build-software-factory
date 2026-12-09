import { describe, it, expect } from "vitest";
import { originFromTime, ruleFromText } from "../src/lib/guardrail-words.js";
import { proposalsFrom } from "../src/commands/mine.js";
import { parseGuardrails, renderGuardrailsYaml } from "../src/lib/guardrails.js";

describe("a person's words never go into the repo", () => {
  it("says where a rule came from without quoting anyone", () => {
    expect(originFromTime("2026-12-01T10:00:00Z")).toBe("from a local chat on Dec 1");
    expect(originFromTime(null)).toBe("from a local chat");
  });

  it("gives a rule as one short sentence", () => {
    expect(ruleFromText("Use `apiClient` for calls. It adds auth.")).toBe("Use apiClient for calls.");
    expect(ruleFromText("   ")).toBeNull();
  });

  it("mining stores a pointer and never the correction itself", () => {
    const cluster = {
      theme: "use plain english",
      occurrences: 1,
      corrections: [{ text: "this is jargon, please stop", session: "s1", source: "claude", at: "2026-12-01T10:00:00Z" }],
    };
    const [g] = proposalsFrom([cluster] as never);
    expect(g?.status).toBe("proposed");
    expect(g?.why).toContain("from a local chat on Dec 1");
    expect(JSON.stringify(g)).not.toContain("this is jargon, please stop");
  });

  it("a mined proposal is a valid list entry that can be written and read back", () => {
    const cluster = { theme: "never leave console.log in the code", occurrences: 2, corrections: [{ text: "stop leaving console.log in", session: "s", source: "claude", at: null }, { text: "no console.log", session: "s2", source: "cursor", at: null }] };
    const list = { schema: "guardrails/1" as const, guardrails: proposalsFrom([cluster] as never) };
    const back = parseGuardrails(renderGuardrailsYaml(list));
    expect(back.guardrails[0]?.kind).toBe("static");
    expect(back.guardrails[0]?.id).toMatch(/^[a-z0-9][a-z0-9-]{1,62}$/);
    expect(back.guardrails[0]?.why).toContain("2 times");
  });
});
