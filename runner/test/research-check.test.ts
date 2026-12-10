/**
 * `bsf setup research-check`: no boot starts on research nobody has read.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkResearch, findingsOf, readSections, RESEARCH_SECTIONS } from "../src/commands/research-check.js";
import { FROM_RESEARCH, RESEARCH_TEXT } from "./helpers/research-fixture.js";

/** Write the two files and check them. */
function check(research: string | null, from: unknown): readonly string[] {
  const dir = mkdtempSync(join(tmpdir(), "bsf-research-"));
  const r = join(dir, "research.md");
  const m = join(dir, "manifest.json");
  if (research !== null) writeFileSync(r, research);
  if (from !== undefined) writeFileSync(m, JSON.stringify({ schema: "sandbox/1", from_research: from }));
  return checkResearch(r, m).problems;
}

describe("research-check", () => {
  it("passes a complete file whose findings are all answered", () => {
    expect(check(RESEARCH_TEXT, FROM_RESEARCH)).toEqual([]);
  });

  it("fails in plain words when the file is missing", () => {
    const p = check(null, FROM_RESEARCH);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/no research file/);
  });

  it("names a section that is missing and one that is empty", () => {
    const text = RESEARCH_TEXT.replace(/## 7\. .*\nNothing was missing\.\n/, "").replace("The main page.\n", "");
    const p = check(text, FROM_RESEARCH).join("\n");
    expect(p).toContain('no section "## 7. What it could not find"');
    expect(p).toContain('Section 6 of the research file ("Where each main journey really lives") is empty');
  });

  it("fails an item in section 3 that has no verdict, and takes all three verdicts", () => {
    const p = check(RESEARCH_TEXT.replace("  verdict: adopt because it already passes.\n", ""), FROM_RESEARCH).join("\n");
    expect(p).toMatch(/In section 3, "The test suite runs with one command\." has no verdict/);
    for (const v of ["adopt", "repair", "build new"]) {
      expect(check(RESEARCH_TEXT.replace("verdict: adopt", `verdict: ${v}`), FROM_RESEARCH)).toEqual([]);
    }
    expect(check(RESEARCH_TEXT.replace("verdict: adopt", "verdict: maybe"), FROM_RESEARCH).join("\n")).toMatch(/has no verdict/);
  });

  it("fails a finding in sections 2 to 5 with no from_research line", () => {
    const p = check(RESEARCH_TEXT, FROM_RESEARCH.slice(1)).join("\n");
    expect(p).toContain('The finding "The start command is in a script." (section 2) has no line');
    expect(p.match(/has no line/g)).toHaveLength(1);
  });

  it("fails when the record has no from_research at all, or no record exists", () => {
    expect(check(RESEARCH_TEXT, undefined).join("\n")).toMatch(/no sandbox record/);
    expect(check(RESEARCH_TEXT, []).join("\n").match(/has no line/g)).toHaveLength(4);
  });

  it("refuses a from_research line without a status or a reason", () => {
    const bad = [{ ...FROM_RESEARCH[0]!, status: "ignored" }, { ...FROM_RESEARCH[1]!, why: "" }, ...FROM_RESEARCH.slice(2)];
    const p = check(RESEARCH_TEXT, bad).join("\n");
    expect(p).toMatch(/Line 1 of "from_research"/);
    expect(p).toMatch(/Line 2 of "from_research"/);
  });

  it("matches a line that quotes the finding or is quoted by it, ignoring case and marks", () => {
    const text = RESEARCH_TEXT.replace("The start command is in a script.", "The start command is `npm run x` in package scripts.");
    const lines = [{ finding: "the START command is npm run x in package scripts", status: "differs", why: "w" }, ...FROM_RESEARCH.slice(1)];
    expect(check(text, lines)).toEqual([]);
  });

  it("reads sections by number and finds a verdict nested under an item", () => {
    const { found, missing } = readSections(RESEARCH_TEXT);
    expect(missing).toEqual([]);
    expect(found.size).toBe(RESEARCH_SECTIONS.length);
    expect(findingsOf(found.get(3)!)).toEqual([{ text: "The test suite runs with one command.", verdict: "adopt" }]);
  });
});
