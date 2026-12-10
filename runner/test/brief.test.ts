import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { briefProblems, checkBriefDir, technicalFloor, type BriefFacts } from "../src/commands/brief.js";
import { filesOf, renderReport, type PrReport, type StoredReport } from "../src/commands/pr-report.js";

/**
 * The briefing: what a reviewer reads before the diff. These check the fixed
 * rules a briefing is held to, and that the PR shows the briefer's account
 * with the builder's and verifier's raw output moved to an appendix.
 */

// Words in short sentences, as the standard wants: ten words each.
const para = (n: number): string =>
  Array.from({ length: n }, (_, i) => `${i % 10 === 0 ? "W" : "w"}ord${i}${i % 10 === 9 ? "." : ""}`).join(" ");

const facts: BriefFacts = {
  changed: ["src/pages/analytics.tsx", "src/components/Skeleton.tsx", "package-lock.json"],
  acceptance: ["The analytics header shows a skeleton placeholder while the data loads"],
  evidence: [
    { ref: "@verifier/analytics-loading.png", role: "verifier", caption: "loading", path: "evidence/verifier/analytics-loading.png", kind: "image" },
  ],
  ui: true,
};

const diagram = (title: string) => ({ type: "diagram" as const, title, mermaid: "flowchart LR\n  A[Browser] --> B[Route]\n  B --> C[Component]" });

/** A briefing that satisfies every rule, and the files it points at. */
function good(): { report: PrReport; files: Record<string, string> } {
  const technical = `# Technical\n\n## Start here\n${para(40)}\n\n## src/pages/analytics.tsx\n${para(500)}\n\n## src/components/Skeleton.tsx\n${para(500)}\n\n## What was not tested\n${para(20)}\n`;
  const conceptual = ["The problem", "The idea", "How it works, step by step", "What we chose not to do", "What to watch for"]
    .map((h, i) => `## ${h}\n\n${i === 0 ? "The analytics header shows a skeleton placeholder while the data loads. " : ""}${para(100)}`)
    .join("\n\n");
  return {
    report: {
      schema: "pr-report/2",
      summary: ["The analytics page shows a skeleton header while loading."],
      blocks: [
        diagram("Before: how the page loads"),
        diagram("After: the shared skeleton"),
        diagram("A request, end to end"),
        { type: "file", file: "@verifier/analytics-loading.png", caption: "The analytics page while data loads: the three header placeholders are visible and pulse. Look at the top row." },
      ],
      technical: "technical.md",
      conceptual: "conceptual.md",
    },
    files: { "technical.md": technical, "conceptual.md": conceptual },
  };
}

const reader = (files: Record<string, string>) => (rel: string): string | null => files[rel] ?? null;

describe("the rules a briefing is held to", () => {
  it("passes a complete briefing", () => {
    const { report, files } = good();
    expect(briefProblems(report, reader(files), facts)).toEqual([]);
  });

  it("asks for a key thing to focus on for every check a second reader doubted", () => {
    const { report, files } = good();
    const doubted = ["Loading screens match the loaded page"];
    expect(briefProblems(report, reader(files), { ...facts, doubted }).join("\n")).toContain("Loading screens match the loaded page");
    const withFocus = { ...report, focus: [{ title: "Loading screens match the loaded page", detail: "The skeleton moved; compare it with the loaded page." }] };
    expect(briefProblems(withFocus, reader(files), { ...facts, doubted })).toEqual([]);
  });

  it("asks for more words as the change grows, and stops at twelve files", () => {
    expect(technicalFloor(1)).toBe(520);
    expect(technicalFloor(5)).toBe(1000);
    expect(technicalFloor(40)).toBe(technicalFloor(12));
  });

  it("names every changed file that is missing from the technical breakdown, but not lockfiles", () => {
    const { report, files } = good();
    files["technical.md"] = `## src/pages/analytics.tsx\n${para(800)}`;
    const problems = briefProblems(report, reader(files), facts);
    expect(problems.join("\n")).toContain("src/components/Skeleton.tsx");
    expect(problems.join("\n")).not.toContain("package-lock.json");
  });

  it("refuses breakdowns that are too short, missing or unfinished", () => {
    const { report, files } = good();
    files["technical.md"] = "src/pages/analytics.tsx src/components/Skeleton.tsx TODO";
    files["conceptual.md"] = "Short.";
    const text = briefProblems(report, reader(files), facts).join("\n");
    expect(text).toMatch(/technical breakdown is \d+ words/);
    expect(text).toContain("unfinished text");
    expect(text).toMatch(/conceptual breakdown is \d+ words/);
    expect(briefProblems({ ...report, technical: "gone.md" }, reader(files), facts).join("\n")).toContain("technical breakdown is missing");
  });

  it("wants every acceptance check addressed", () => {
    const { report, files } = good();
    files["conceptual.md"] = para(450);
    const text = briefProblems(report, reader(files), { ...facts, acceptance: ["Exported CSV contains the selected columns only"] }).join("\n");
    expect(text).toContain("Exported CSV contains the selected columns only");
  });

  it("asks for no number of diagrams, only that a drawn one is real, and that there are not absurdly many", () => {
    const { report, files } = good();
    const few = { ...report, blocks: [...report.blocks.filter((b) => b.type !== "diagram"), diagram("Only one")] };
    expect(briefProblems(few, reader(files), facts).join("\n")).not.toContain("diagram(s)");
    const prose = { ...report, blocks: [...report.blocks, { type: "diagram" as const, title: "Not a diagram", mermaid: "this is a sentence\nabout things\nand more" }] };
    expect(briefProblems(prose, reader(files), facts).join("\n")).toContain("not valid Mermaid");
    const many = { ...report, blocks: [...report.blocks, ...[1, 2, 3, 4, 5].map((i) => diagram(`Extra ${i}`))] };
    expect(briefProblems(many, reader(files), facts).join("\n")).toContain("keep the 7");
  });

  it("holds the gallery to real evidence with a caption that says what to look at", () => {
    const { report, files } = good();
    const wrong = { ...report, blocks: [...report.blocks, { type: "file" as const, file: "@verifier/made-up.png", caption: "x" }] };
    const text = briefProblems(wrong, reader(files), facts).join("\n");
    expect(text).toContain("@verifier/made-up.png, which is not one of the pictures");
    expect(text).toContain("too short");
    const none = { ...report, blocks: report.blocks.filter((b) => b.type === "diagram") };
    expect(briefProblems(none, reader(files), facts).join("\n")).not.toContain("no screenshot or recording");
  });
});

describe("a briefing on disk", () => {
  it("is checked against the facts the context was laid out with", () => {
    const root = mkdtempSync(join(tmpdir(), "brief-"));
    const dir = join(root, "brief");
    const ctx = join(root, "ctx");
    mkdirSync(dir);
    mkdirSync(ctx);
    writeFileSync(join(ctx, "facts.json"), JSON.stringify(facts));
    expect(checkBriefDir(dir, ctx)).toEqual(["there is no report.json yet: write the briefing to it"]);
    const { report, files } = good();
    writeFileSync(join(dir, "report.json"), JSON.stringify(report));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    expect(checkBriefDir(dir, ctx)).toEqual([]);
    writeFileSync(join(dir, "technical.md"), "tiny");
    expect(checkBriefDir(dir, ctx).length).toBeGreaterThan(0);
  });
});

const stored = (role: string, report: PrReport, extra: Partial<StoredReport> = {}): StoredReport => ({
  role,
  attempt: 1,
  report,
  media_commit: `${role}sha`,
  media_prefix: `reports/2026-12-01/wi/${role}-1`,
  inline: {},
  problems: [],
  stored_at: "2026-12-01T00:00:00Z",
  ...extra,
});

describe("the PR with a briefing", () => {
  const raw = (file: string): PrReport => ({
    schema: "pr-report/2",
    summary: ["builder line"],
    blocks: [{ type: "file", file, caption: `raw ${file}` }, { type: "diagram", title: "builder diagram", mermaid: "flowchart LR\n A-->B" }],
    focus: [{ title: "builder focus", detail: "d" }],
    technical: "builder-technical.md",
    conceptual: "builder-conceptual.md",
  });
  const briefing = (): StoredReport => stored("briefer", { ...good().report, summary: ["briefer line"], focus: [{ title: "briefer focus", detail: "d" }], documents: [{ title: "Data model", file: "data-model.md" }] });
  const reports = (): StoredReport[] => [stored("builder", raw("build.png")), stored("verifier", raw("analytics-loading.png")), briefing()];
  const render = (rs: StoredReport[]) => renderReport({ repo: "o/r", kind: "change", reports: rs });

  it("shows the briefer's summary, gallery and breakdowns, and the verifier's picture by reference", () => {
    const r = render(reports());
    expect(r.body).toContain("briefer line");
    expect(r.body).not.toContain("builder line");
    expect(r.body).toContain("briefer focus");
    expect(r.body).not.toContain("builder focus");
    // The picture is the verifier's stored file, not a copy.
    expect(r.body).toContain("blob/verifiersha/reports/2026-12-01/wi/verifier-1/analytics-loading.png");
    expect(r.body).toContain("[Technical breakdown](https://github.com/o/r/blob/briefersha/reports/2026-12-01/wi/briefer-1/technical.md)");
    expect(r.body).toContain("[Data model]");
  });

  it("moves what the builder and verifier produced into a collapsed appendix in the comment", () => {
    const r = render(reports());
    expect(r.body).not.toContain("raw build.png");
    expect(r.continued).toContain("<details>");
    expect(r.continued).toContain("raw build.png");
    expect(r.continued).toContain("raw analytics-loading.png");
    expect(r.body).toContain("raw output from the builder and the verifier is in the first comment");
  });

  it("says on the PR what the briefing still lacks", () => {
    const thin = briefing();
    const r = render([stored("builder", raw("build.png")), stored("verifier", raw("a.png")), { ...thin, degraded: ["the briefing is incomplete: the technical breakdown is 80 words"] }]);
    expect(r.body).toContain("What this briefing still lacks");
    expect(r.body).toContain("80 words");
  });

  it("looks as it did without a briefer", () => {
    const r = render([stored("builder", raw("build.png")), stored("verifier", raw("a.png"))]);
    expect(r.body).toContain("builder line");
    expect(r.body).toContain("raw build.png");
    expect(r.continued).toBeNull();
  });

  it("does not ask the briefer to have written a file it only points at", () => {
    expect(filesOf(good().report)).toEqual(["technical.md", "conceptual.md"]);
  });
});
