import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { breakdownAnswer } from "../src/commands/setup-round.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BREAKDOWN_GUIDE, briefShortfall, breakdownProblems, checkBreakdownDir, CONCEPTUAL_SECTIONS, sentences } from "../src/commands/breakdown.js";
import { renderReport, type StoredReport } from "../src/commands/pr-report.js";

/**
 * The two breakdowns are the only prose most people read about a change, and
 * every role that writes them is held to one standard. A builder's two-line
 * "conceptual breakdown" reached a PR because only the briefer was checked.
 */

// Short sentences: ten words each.
const para = (n: number): string =>
  Array.from({ length: n }, (_, i) => `${i % 10 === 0 ? "W" : "w"}ord${i}${i % 10 === 9 ? "." : ""}`).join(" ");

const technical = (files: string[]): string =>
  [`## Start here\n\n${para(60)}`, ...files.map((f) => `## ${f}\n\n${para(150)}`), `## What was not tested\n\n${para(400)}`].join("\n\n");
const conceptual = (): string => CONCEPTUAL_SECTIONS.map((h) => `## ${h}\n\n${para(90)}`).join("\n\n");

describe("the breakdown standard", () => {
  it("passes breakdowns that follow it", () => {
    expect(breakdownProblems(technical(["app/icon.svg"]), conceptual(), ["app/icon.svg"])).toEqual([]);
  });

  it("refuses the two-line breakdowns a builder shipped", () => {
    const shipped = "Browser tabs now show the product's brand mark instead of a blank icon, on every route signed in or out. Out of scope: favicon.ico, apple/manifest icons, header logo.";
    const text = breakdownProblems("- app/icon.svg: 20x20 viewBox, rx=6 rect in #3d2bff.", shipped, ["app/icon.svg"]).join("\n");
    expect(text).toMatch(/technical breakdown is \d+ words/);
    expect(text).toContain('must open with a "## Start here"');
    expect(text).toMatch(/conceptual breakdown is \d+ words/);
    expect(text).toContain("needs these ## sections, in this order");
  });

  it("wants the conceptual sections in the order that builds understanding", () => {
    const shuffled = [...CONCEPTUAL_SECTIONS].reverse().map((h) => `## ${h}\n\n${para(90)}`).join("\n\n");
    expect(breakdownProblems(technical([]), shuffled, null).join("\n")).toContain("out of order");
  });

  it("keeps code out of the problem and the idea", () => {
    const coded = conceptual().replace("## The idea\n\n", "## The idea\n\nThe `InvoiceIndex` route now caches. ");
    expect(breakdownProblems(technical([]), coded, null).join("\n")).toContain('"The idea" in the conceptual breakdown names code');
  });

  it("names every changed file the technical breakdown leaves out, but not lockfiles", () => {
    const text = breakdownProblems(technical(["a.ts"]), conceptual(), ["a.ts", "b.ts", "package-lock.json"]).join("\n");
    expect(text).toContain("`b.ts`");
    expect(text).not.toContain("package-lock.json");
  });

  it("asks for short sentences, and does not count a wrapped line as one", () => {
    const long = `${Array.from({ length: 40 }, (_, i) => `w${i}`).join(" ")}.`;
    const text = breakdownProblems(technical([]).replace("## Start here\n\n", `## Start here\n\n${long}\n\n`), conceptual(), null).join("\n");
    expect(text).toMatch(/1 sentence\(s\) over 32 words/);
    expect(sentences("One short sentence that\nwraps onto a second line.\n\n- A list item.")).toEqual([
      "One short sentence that wraps onto a second line.",
      "A list item.",
    ]);
  });

  it("is the text every writing role reads, and names its own check", () => {
    for (const s of CONCEPTUAL_SECTIONS) expect(BREAKDOWN_GUIDE).toContain(s);
    expect(BREAKDOWN_GUIDE).toContain("bsf report breakdown-check");
  });

  it("reads the breakdowns a report names from its directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-breakdown-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["x"], blocks: [], technical: "technical.md", conceptual: "conceptual.md" }));
    writeFileSync(join(dir, "technical.md"), technical(["x.ts"]));
    writeFileSync(join(dir, "conceptual.md"), conceptual());
    expect(checkBreakdownDir(dir, null)).toEqual([]);
    writeFileSync(join(dir, "conceptual.md"), "Short.");
    expect(checkBreakdownDir(dir, null).join("\n")).toMatch(/conceptual breakdown is 1 words/);
  });
});

describe("a PR without a briefing", () => {
  it("says what the builder's breakdowns still lack", () => {
    const builder: StoredReport = {
      role: "builder", attempt: 1, media_commit: null, media_prefix: "reports/x/builder-1", inline: {}, problems: [], stored_at: "t",
      report: { schema: "pr-report/2", summary: ["Tabs show the brand mark."], blocks: [], technical: "technical.md", conceptual: "conceptual.md" },
      degraded: ["the breakdowns fall short: the conceptual breakdown is 30 words; it needs at least 400"],
    };
    const r = renderReport({ repo: "o/r", kind: "change", reports: [builder] });
    expect(r.body).toContain("### What these breakdowns still lack");
    expect(r.body).toContain("- the conceptual breakdown is 30 words");
  });
});

describe("a briefing that falls short is written again, at most three times", () => {
  const short = (attempt: number) => ({ attempt, degraded: ["the briefing is incomplete: the conceptual breakdown is 30 words", "something else"] });

  it("sends the check's own list to the next attempt", () => {
    const r = briefShortfall(short(1), 1);
    expect(r.short).toBe(true);
    expect(r.feedback).toBe("- the conceptual breakdown is 30 words");
    expect(r.why).toContain("retry 1 of 3");
  });

  it("stops after the third retry, leaving the note on the PR", () => {
    expect(briefShortfall(short(3), 3).short).toBe(true);
    const last = briefShortfall(short(4), 4);
    expect(last.short).toBe(false);
    expect(last.why).toContain("after 3 retries");
  });

  it("does not retry a briefing that meets the standard, or one it did not just write", () => {
    expect(briefShortfall({ attempt: 1 }, 1).short).toBe(false);
    expect(briefShortfall(short(1), 2).short).toBe(false);
    expect(briefShortfall(null, 1).short).toBe(false);
  });

  it("is unrolled in the gates workflow: three checked retries, each given the feedback, and decide waits for all", () => {
    const gates = parse(readFileSync(join(__dirname, "..", "..", "templates", "workflows", "factory-gates.yml"), "utf8")) as {
      jobs: Record<string, { needs?: string[]; if?: string; with?: Record<string, unknown> }>;
    };
    const retries = Object.keys(gates.jobs).filter((j) => /^briefer-retry-\d+$/.test(j));
    expect(retries).toEqual(["briefer-retry-1", "briefer-retry-2", "briefer-retry-3"]);
    retries.forEach((j, i) => {
      expect(gates.jobs[j]?.if).toContain(`needs.briefing-check-${i + 1}.outputs.short == 'true'`);
      expect(gates.jobs[j]?.with?.["attempt"]).toBe(i + 2);
      expect(String(gates.jobs[j]?.with?.["feedback"])).toContain(`briefing-check-${i + 1}.outputs.feedback`);
    });
    expect(gates.jobs["decide"]?.needs).toEqual(expect.arrayContaining([...retries, "briefing-check-3"]));
  });
});

describe("the setup writer's breakdowns get their own three retries", () => {
  it("sends them back with the list, then lets the round stand after the third", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-setup-breakdown-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["x"], blocks: [], technical: "technical.md", conceptual: "conceptual.md" }));
    writeFileSync(join(dir, "technical.md"), "Thin.");
    writeFileSync(join(dir, "conceptual.md"), "Thin.");
    const log = join(dir, "breakdowns.json");
    for (const n of [1, 2, 3]) {
      const r = breakdownAnswer(dir, log);
      expect(r.code).toBe(1);
      expect(r.lines[0]).toContain(`retry ${n} of 3`);
      expect(r.lines.join("\n")).toContain("technical breakdown is 1 words");
    }
    const last = breakdownAnswer(dir, log);
    expect(last.code).toBe(0);
    expect(last.lines.join("\n")).toContain("the setup PR says what they lack");
  });

  it("accepts at once when they meet the standard", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-setup-breakdown-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/2", summary: ["x"], blocks: [], technical: "technical.md", conceptual: "conceptual.md" }));
    writeFileSync(join(dir, "technical.md"), technical(["x.ts"]));
    writeFileSync(join(dir, "conceptual.md"), conceptual());
    expect(breakdownAnswer(dir, join(dir, "breakdowns.json"))).toEqual({ code: 0, lines: ["accepted"] });
  });
});
