import { describe, it, expect } from "vitest";
import * as messages from "../src/lib/messages.js";
import { EXAMPLES, internalWordsIn } from "../src/lib/messages.js";
import { anthropicComplete } from "../src/commands/chief-of-staff.js";
import { judgeReadable } from "../src/lib/readable.js";

/**
 * The wording test (fix 9, part A). Every sentence the factory's code sends a
 * person lives in lib/messages.ts, and every one is filled here with a real case.
 * It fails when a template has no example, when a result names the factory's
 * insides, and (when a key is set) when a cheap model, asked the AGENTS.md
 * question, says a person would not follow it.
 */

const templates = Object.entries(messages)
  .filter(([name, v]) => typeof v === "function" && !["internalWordsIn"].includes(name))
  .map(([name]) => name);

describe("the factory's own sentences", () => {
  it("has a real example for every template, so none is added unread", () => {
    expect(templates.filter((t) => EXAMPLES[t] === undefined)).toEqual([]);
    expect(Object.keys(EXAMPLES).filter((e) => !templates.includes(e))).toEqual([]);
  });

  it.each(Object.entries(EXAMPLES))("%s starts from the ground and names nothing internal", (_name, make) => {
    const text = make();
    expect(internalWordsIn(text)).toEqual([]);
    expect(text.trim()).not.toBe("");
    // One idea per sentence: no sentence runs on.
    for (const sentence of text.split(/(?<=[.!?])\s+/)) expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(32);
  });

  it("catches the sentences this fix was made for", () => {
    expect(internalWordsIn("the gates passed on a1b2c3d")).not.toEqual([]);
    expect(internalWordsIn("#7 is not a factory change in the ledger")).not.toEqual([]);
    expect(internalWordsIn("Pull request #7 is not one the factory opened.")).toEqual([]);
  });

  const key = process.env["ANTHROPIC_API_KEY"] ?? "";
  // The model read of every template. It runs where a key is set (the factory's own CI), and costs cents.
  it.skipIf(key === "")("is read once by a cheap model, and each is understood on first reading", async () => {
    const complete = anthropicComplete(key, "claude-haiku-5-5");
    const flagged: string[] = [];
    for (const [name, make] of Object.entries(EXAMPLES)) {
      const verdict = await judgeReadable(complete, "a message the factory sent a person", make());
      if (!verdict.ok) flagged.push(`${name}: ${verdict.reason}`);
    }
    expect(flagged).toEqual([]);
  }, 120_000);
});
