import { describe, expect, it } from "vitest";
import { previewLines } from "../lib/evidence";
import { replyPlaceholder, type TalkItem } from "../lib/talk";

describe("the proof preview text", () => {
  it("keeps a short text whole", () => {
    expect(previewLines("one\ntwo")).toBe("one\ntwo");
  });
  it("cuts a long log to its first lines and says there is more", () => {
    const log = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(previewLines(log)).toBe("line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n…");
  });
  it("cuts one very long line", () => {
    const out = previewLines("x".repeat(2000));
    expect(out.length).toBeLessThan(500);
    expect(out.endsWith("…")).toBe(true);
  });
});

const factory: TalkItem = { kind: "factory", id: 1, at: "t", text: "What should it do?", steps: [], writing: false };
const person: TalkItem = { kind: "person", id: 2, at: "t", by: "me", text: "A pricing page" };
const summary: TalkItem = {
  kind: "summary",
  id: 3,
  at: "t",
  summary: { version: 1, build: "a pricing page", goal: null, promises: [], decisions: [], left_out: [] },
} as unknown as TalkItem;

describe("what the reply box asks for", () => {
  it("invites the person to describe what they want before anything has been said", () => {
    expect(replyPlaceholder([], true)).toBe("Describe what you want, in your own words");
  });
  it("does not ask what is wrong with a proposal that does not exist yet", () => {
    for (const items of [[], [factory], [factory, person]]) expect(replyPlaceholder(items, true)).not.toMatch(/wrong/);
  });
  it("asks for the answer when the factory asked a question", () => {
    expect(replyPlaceholder([factory], true)).toBe("Write your answer");
  });
  it("asks what is wrong once a proposal waits for an answer, and stops once it is replied to", () => {
    expect(replyPlaceholder([factory, summary], true)).toMatch(/wrong/);
    expect(replyPlaceholder([factory, summary, person], true)).not.toMatch(/wrong/);
  });
  it("says why a reader cannot reply", () => {
    expect(replyPlaceholder([summary], false)).toMatch(/write access/);
  });
});
