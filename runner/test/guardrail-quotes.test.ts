import { describe, it, expect } from "vitest";
import { stripQuotes, originFromTime } from "../src/lib/candidate-rules.js";
import { candidatesFrom } from "../src/commands/mine.js";
import { assertValid } from "../src/lib/schema.js";
import type { CandidatesFile } from "../src/lib/types.js";

const file = (): CandidatesFile => ({
  schema: "candidates/1",
  candidates: [
    {
      id: "cand_01HZ0000000000000000000000",
      problem_class: "plain english",
      occurrences: 2,
      sources: [
        { kind: "agent_chat", session: "s1", quote: "this is jargon", at: "2026-12-01T10:00:00Z" },
        { kind: "revert", commit: "a".repeat(40) },
      ],
      proposed_fix: "context",
      status: "pending",
    },
  ],
});

describe("a person's words never go into the repo", () => {
  it("takes every quote out, keeps the rule and says where it came from", () => {
    const done = stripQuotes(file());
    expect(done.removed).toBe(1);
    expect(JSON.stringify(done.file)).not.toContain("jargon");
    expect(done.file.candidates[0]?.sources[0]?.origin).toBe("from a local chat on Dec 1");
    expect(done.file.candidates[0]?.problem_class).toBe("plain english");
    assertValid("candidates", done.file);
  });

  it("changes nothing the second time", () => {
    const once = stripQuotes(file()).file;
    const twice = stripQuotes(once);
    expect(twice.removed).toBe(0);
    expect(twice.file).toEqual(once);
  });

  it("names no day when there is no time", () => {
    expect(originFromTime(null)).toBe("from a local chat");
  });

  it("mining stores a pointer and never the quote", () => {
    const cluster = {
      theme: "use plain english",
      occurrences: 1,
      corrections: [{ text: "this is jargon, please stop", session: "s1", source: "claude", at: "2026-12-01T10:00:00Z" }],
    };
    const [c] = candidatesFrom([cluster] as never, "2026-12-02T00:00:00Z");
    expect(c?.sources[0]?.quote).toBeUndefined();
    expect(c?.sources[0]?.origin).toBe("from a local chat on Dec 1");
    expect(JSON.stringify(c)).not.toContain("this is jargon, please stop");
  });
});
