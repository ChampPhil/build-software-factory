/**
 * Tests that the lines the setup pull request shows a person are plain.
 *
 * The live setup pull request said "baselined 0 rule(s), 0 existing
 * violation(s)" and "reached renders when this computer booted it". Those
 * are the factory's own words, so the lines are now made by two functions
 * and held to the same banned-word list as the skill's messages.
 */
import { describe, expect, it } from "vitest";
import { guardrailsLine, reachLine } from "../src/commands/setup-pr.js";

const BANNED = [/\bbaselin/i, /\bviolations?\b/i, /\bstatic\b/i, /\bformal\b/i, /\bruntime\b/i, /\bprose\b/i, /\brenders\b/i, /\.factory\//, /\.json\b/, /\btier\b/i, /\bgates?\b/i, /\(s\)/];
const KINDS = [["static", 0], ["formal", 0], ["runtime", 0], ["prose", 0]] as const;

describe("setup pull request lines", () => {
  const lines = [
    reachLine("static"), reachLine("boots"), reachLine("renders"),
    guardrailsLine(KINDS, 0, 0),
    guardrailsLine([["static", 2], ["formal", 1], ["runtime", 0], ["prose", 1]], 3, 5),
  ];
  it("use no inner word", () => {
    for (const l of lines) for (const b of BANNED) expect(l, String(b)).not.toMatch(b);
  });
  it("say honestly when there are no guardrails and what comes next", () => {
    expect(lines[3]).toMatch(/No guardrails are in place yet/);
  });
  it("count the kept ones when there are some", () => {
    expect(lines[4]).toMatch(/^4 guardrails are in place/);
  });
});
