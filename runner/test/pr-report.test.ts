import { describe, it, expect } from "vitest";
import { renderReport, renderBlock, readReportFile, attachRecordings, needsVideo, MARKER, CONTINUED_MARKER, type StoredReport } from "../src/commands/pr-report.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stored = (role: string, report: StoredReport["report"], inline: Record<string, string> = {}): StoredReport => ({
  role, attempt: 1, report, media_commit: "abc123", media_prefix: `reports/wi_X/${role}-1`, inline, problems: [], stored_at: "2026-11-21T00:00:00Z",
});

const builder = stored("builder", {
  schema: "pr-report/2",
  summary: ["Invoices can be filtered by status.", "Finding unpaid invoices took scrolling.", "Chips above the table narrow it."],
  blocks: [
    { type: "file", file: "files/after.png", caption: "The table filtered to Sent" },
    { type: "diagram", title: "How a choice reaches the table", mermaid: "sequenceDiagram\n  User->>Page: Sent" },
    { type: "file", file: "files/walk.mp4", caption: "Each status in turn", poster: "files/walk.gif" },
  ],
  focus: [{ title: "The filter is in the URL", detail: "Links keep it.", files: ["app/invoices/page.tsx"] }],
  technical: "technical.md",
  conceptual: "conceptual.md",
});
const verifier = stored("verifier", {
  schema: "pr-report/2",
  summary: ["All four checks passed."],
  blocks: [{ type: "file", file: "check2.json", caption: "The API returned only sent invoices" }],
}, { "check2.json": '[{"id":1,"status":"sent"}]' });

describe("a factory PR, rendered from the roles' reports", () => {
  const r = renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier], links: [{ label: "Full spec", url: "https://x/spec" }] });

  it("leads with what changed, then the folded proof, then the focus, then the links, in that order", () => {
    const at = (s: string) => r.body.indexOf(s);
    expect(r.body.startsWith(MARKER)).toBe(true);
    expect(at("### What changed")).toBeGreaterThan(-1);
    expect(at("### What changed")).toBeLessThan(at("<details>"));
    expect(at("<details>")).toBeLessThan(at("### Proof"));
    expect(at("### Proof")).toBeLessThan(at("### Key things to focus on"));
    expect(at("### Key things to focus on")).toBeLessThan(at("### Read more"));
    expect(r.problems).toEqual([]);
  });

  it("keeps each role's files and diagrams in the order it chose, the builder's before the verifier's", () => {
    const at = (s: string) => r.body.indexOf(s);
    expect(at("files/after.png")).toBeLessThan(at("```mermaid"));
    expect(at("```mermaid")).toBeLessThan(at("files/walk.gif"));
    expect(at("files/walk.gif")).toBeLessThan(at("Checked independently by the verifier"));
  });

  it("shows images inline, a video as its poster linking to it, and an API response as text", () => {
    expect(r.body).toContain("![The table filtered to Sent](https://github.com/o/r/blob/abc123/reports/wi_X/builder-1/files/after.png?raw=true)");
    expect(r.body).toMatch(/\[!\[Each status in turn — play the video\]\([^)]*walk\.gif\?raw=true\)\]\([^)]*walk\.mp4\?raw=true\)/);
    expect(r.body).toContain('```json\n[{"id":1,"status":"sent"}]\n```');
  });

  it("links the spec and both breakdowns under Read more", () => {
    expect(r.body).toMatch(/\[Full spec\]\(https:\/\/x\/spec\) · \[Technical breakdown\]\([^)]*technical\.md\) · \[Conceptual breakdown\]\([^)]*conceptual\.md\)/);
  });
});

describe("the factory/pr-report check's findings", () => {
  it("names what is missing", () => {
    const thin = stored("builder", { schema: "pr-report/2", summary: ["Did a thing."], blocks: [] });
    const r = renderReport({ repo: "o/r", kind: "change", reports: [thin] });
    expect(r.problems).toEqual([
      "there is no proof: no screenshot, recording, log or diagram",
      "there are no key things to focus on",
      "the factory broke: the builder did not write a technical breakdown, so the PR has none to link",
      "the factory broke: the builder did not write a conceptual breakdown, so the PR has none to link",
    ]);
    expect(renderReport({ repo: "o/r", kind: "change", reports: [] }).problems).toContain("the factory broke: no role's report was stored, so there is nothing of the change's own to show");
  });

  it("never stands another role's report in for a missing builder's: that is the factory's fault, not the change's", () => {
    const r = renderReport({ repo: "o/r", kind: "change", reports: [verifier], authorRole: "builder" });
    expect(r.problems.join("\n")).toContain("the factory broke: the builder's report was not stored");
    expect(r.problems.join("\n")).not.toMatch(/no technical breakdown|no conceptual breakdown|did not write a technical/);
  });

  it("says a breakdown the writing role left out is the factory's fault", () => {
    const noBreakdowns = stored("builder", { schema: "pr-report/2", summary: ["x"], blocks: [{ type: "diagram", title: "t", mermaid: "graph TD; a-->b" }], focus: [{ title: "a", detail: "b" }] });
    const r = renderReport({ repo: "o/r", kind: "change", reports: [noBreakdowns] });
    expect(r.problems).toEqual([
      "the factory broke: the builder did not write a technical breakdown, so the PR has none to link",
      "the factory broke: the builder did not write a conceptual breakdown, so the PR has none to link",
    ]);
  });

  it("carries the faults a report was stored with, as the factory's own", () => {
    const faulty = { ...builder, faults: ["the factory dropped answer 2 from the builder's report because it was invalid"] };
    expect(renderReport({ repo: "o/r", kind: "change", reports: [faulty] }).problems).toContain("the factory dropped answer 2 from the builder's report because it was invalid");
  });
});

describe("files a person must review", () => {
  it("names them in one plain line near the top, and says nothing when there are none", () => {
    const withFiles = renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier], reviewFiles: ["package.json", "ci/deploy.yml"] }).body;
    expect(withFiles).toContain("A person needs to review these files: `package.json`, `ci/deploy.yml`.");
    expect(withFiles.indexOf("A person needs to review")).toBeLessThan(withFiles.indexOf("### What changed"));
    expect(renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier] }).body).not.toContain("A person needs to review");
  });
});

describe("the short PR: what changed, what failed, what was not checked, one count, then everything else folded", () => {
  const answered = stored("verifier", {
    schema: "pr-report/2",
    summary: ["checked"],
    blocks: [],
    answers: [
      { promise: "Sign-up works", answer: "holds", seen: "directly", evidence: "signed up in the running app" },
      { promise: "Emails go out", answer: "holds", seen: "tests", evidence: "the mailer test passes" },
      { promise: "Cap is enforced", answer: "broken", why: "a direct sign-up skips the cap" },
      { promise: "Waitlist shows", answer: "not_checked", reason_kind: "tried_and_blocked", why: "no cap variable in the sandbox" },
    ],
    problems: [
      { what: "the page flickers", where: "/home", blocks: false, next: "retry" },
      { what: "the cap needs a production value", blocks: true, next: "needs_person", need: "the production cap value" },
      { what: "the table is cut off", where: "/orders", observed: "cut at 390px", blocks: true, next: "retry" },
    ],
  });
  const body = renderReport({ repo: "o/r", kind: "change", reports: [builder, answered] }).body;

  it("opens with the summary, then Failed (N), then Not checked (N), then one count line", () => {
    const at = (s: string) => body.indexOf(s);
    expect(at("### What changed")).toBeLessThan(at("### Failed (2)"));
    expect(at("### Failed (2)")).toBeLessThan(at("### Not checked (2)"));
    expect(at("### Not checked (2)")).toBeLessThan(at("**2 of 4 promises hold: 1 observed directly, 1 from tests only.**"));
    expect(at("**2 of 4 promises hold")).toBeLessThan(at("<details>"));
    expect(body).toContain("- Cap is enforced — a direct sign-up skips the cap");
    expect(body).toContain("- the table is cut off (/orders) — cut at 390px");
    expect(body).toContain("- Waitlist shows — Tried, but blocked: no cap variable in the sandbox");
    expect(body).toContain("- the cap needs a production value — needs the production cap value");
  });

  it("keeps passes, proof, focus and breakdown links inside the folded part", () => {
    const folded = body.slice(body.indexOf("<details>"));
    expect(folded).toContain("Sign-up works");
    expect(folded).toContain("(seen directly)");
    expect(folded).toContain("### Proof");
    expect(folded).toContain("### Key things to focus on");
    expect(folded).toContain("Technical breakdown");
    expect(folded).toContain("the page flickers");
    // Nothing above the fold repeats a pass.
    const open = body.slice(0, body.indexOf("<details>"));
    expect(open).not.toContain("Sign-up works");
    expect(open).not.toContain("### Proof");
    expect(folded).toContain("</details>");
  });

  it("has no Failed or Not checked section when nothing failed", () => {
    const clean = renderReport({ repo: "o/r", kind: "change", reports: [builder, stored("verifier", { schema: "pr-report/2", summary: ["x"], blocks: [], answers: [{ promise: "p", answer: "holds", seen: "directly", evidence: "saw it" }] })] }).body;
    expect(clean).not.toContain("### Failed");
    expect(clean).not.toContain("### Not checked");
    expect(clean).toContain("**1 of 1 promise holds: 1 observed directly, 0 from tests only.**");
  });
});

describe("guardrail checks on the PR", () => {
  const check = (name: string): string => `Guardrail check: ${name}. Do: use it. Then this must be true: it works.`;
  const answered = stored("verifier", {
    schema: "pr-report/2",
    summary: ["checked"],
    blocks: [],
    answers: [
      { promise: "Sign-up works", answer: "holds", seen: "directly", evidence: "signed up in the running app" },
      { promise: check("Export works"), answer: "holds", seen: "directly", evidence: "pressed export and opened the file" },
      { promise: check("Search works"), answer: "broken", why: "search returned nothing" },
    ],
  });
  const body = renderReport({ repo: "o/r", kind: "change", reports: [builder, answered] }).body;

  it("shows them as their own count, apart from the promises", () => {
    expect(body).toContain("**1 of 1 promise holds: 1 observed directly, 0 from tests only.**");
    expect(body).toContain("**Guardrail checks: 1 holds. 1 is broken.**");
    expect(body.indexOf("**1 of 1 promise holds")).toBeLessThan(body.indexOf("**Guardrail checks: 1 holds. 1 is broken.**"));
    expect(body.indexOf("**Guardrail checks: 1 holds. 1 is broken.**")).toBeLessThan(body.indexOf("<details>"));
  });

  it("says a broken one at the top, and lists each in its own folded section", () => {
    const open = body.slice(0, body.indexOf("<details>"));
    expect(open).toContain("### Failed (1)");
    expect(open).toContain("Search works");
    const folded = body.slice(body.indexOf("<details>"));
    expect(folded).toContain("### Each guardrail check");
    expect(folded.slice(folded.indexOf("### Each promise"), folded.indexOf("### Each guardrail check"))).not.toContain("Export works");
    expect(folded.slice(folded.indexOf("### Each guardrail check"))).toContain("Export works");
  });

  it("has no guardrail line when the change had none", () => {
    const plain = renderReport({ repo: "o/r", kind: "change", reports: [builder, stored("verifier", { schema: "pr-report/2", summary: ["x"], blocks: [], answers: [{ promise: "p", answer: "holds", seen: "directly", evidence: "saw it" }] })] }).body;
    expect(plain).not.toContain("Guardrail checks");
    expect(plain).not.toContain("Each guardrail check");
  });
});

describe("the proof a product or gardening pull request must show", () => {
  const facts = { pipeline: "product_work" as const };

  it("does not demand more than a video from product work", () => {
    const video = stored("builder", {
      schema: "pr-report/2",
      summary: ["Shown."],
      blocks: [{ type: "file", file: "walk.mp4", caption: "The walk" }],
      focus: [{ title: "The walk", detail: "It plays." }],
      technical: "t.md",
      conceptual: "c.md",
    });
    const rendered = renderReport({ repo: "o/r", kind: "change", reports: [video], proof: facts });
    // No proof is mandated (FEEDBACK_V3 14.1): a video alone is allowed.
    expect(rendered.problems.filter((p) => p.startsWith("a product pull request"))).toEqual([]);
    expect(rendered.problems.join(" ")).not.toContain("there is no proof");
  });

  it("does not fail a new markdown file: what a change may add is the repository's own rule", () => {
    const rendered = renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier], proof: facts });
    expect(rendered.problems.join(" ")).not.toContain("added markdown");
  });
});

describe("a PR with more proof than one body holds", () => {
  it("continues the rest in a comment, every file still on the PR", () => {
    const many = stored("verifier", {
      schema: "pr-report/2",
      summary: ["Lots of evidence."],
      blocks: Array.from({ length: 400 }, (_, i) => ({ type: "file" as const, file: `shot-${i}.png`, caption: `Check ${i}: ${"x".repeat(150)}` })),
    });
    const r = renderReport({ repo: "o/r", kind: "change", reports: [builder, many] });
    expect(r.body.length).toBeLessThan(65_536);
    expect(r.continued).not.toBeNull();
    expect(r.continued!.startsWith(CONTINUED_MARKER)).toBe(true);
    for (let i = 0; i < 400; i++) expect(`${r.body}${r.continued}`).toContain(`shot-${i}.png`);
  });
});

describe("a file with no inline form", () => {
  it("is a link, never dropped", () => {
    expect(renderBlock("o/r", builder, { type: "file", file: "trace.zip", caption: "Playwright trace" })).toMatch(/📎 \[Playwright trace\]/);
  });
});

describe("the setup agent's report file", () => {
  const dir = mkdtempSync(join(tmpdir(), "bsf-rf-"));
  const write = (v: unknown): string => {
    const f = join(dir, `r${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
    return f;
  };

  it("keeps a summary line that runs over its limit whole, and says it is over, instead of refusing or cutting it", () => {
    const r = readReportFile(write({ schema: "pr-report/2", summary: ["x".repeat(223), "ok"], blocks: [] }));
    expect(r.report?.summary[0]).toHaveLength(223);
    expect(r.over).toHaveLength(1);
  });

  it("returns no report, with a reason, when the file is not JSON or breaks the schema another way", () => {
    expect(readReportFile(write("{nope")).report).toBeNull();
    const bad = readReportFile(write({ schema: "pr-report/2", blocks: [] }));
    expect(bad.report).toBeNull();
    expect(bad.why).not.toBe("");
  });
});

describe("recordings on a PR", () => {
  const clip = { source: "verification.webm", file: "recordings/verification.pr.mp4", poster: "recordings/verification.pr.gif", seconds: 42, bytes: 2_500_000 };

  it("puts an unreferenced recording at the front, captioned", () => {
    const r = attachRecordings({ schema: "pr-report/2", summary: ["x"], blocks: [{ type: "file", file: "a.png", caption: "A" }] }, [clip]);
    expect(r.blocks[0]).toEqual({
      type: "file",
      file: "recordings/verification.pr.mp4",
      caption: "Screen recording of the running app (verification)",
      poster: "recordings/verification.pr.gif",
    });
    expect(r.blocks).toHaveLength(2);
  });

  it("swaps a block that names the original for the stored copy, keeping the caption", () => {
    const r = attachRecordings(
      { schema: "pr-report/2", summary: ["x"], blocks: [{ type: "file", file: "verification.webm", caption: "The whole flow" }] },
      [clip],
    );
    expect(r.blocks).toEqual([
      { type: "file", file: "recordings/verification.pr.mp4", caption: "The whole flow", poster: "recordings/verification.pr.gif" },
    ]);
  });

  it("changes nothing when there are no recordings", () => {
    const rep = { schema: "pr-report/2" as const, summary: ["x"], blocks: [] };
    expect(attachRecordings(rep, [])).toBe(rep);
  });

  it("shows the poster linking to the video, with its length and size", () => {
    const v = stored("verifier", {
      schema: "pr-report/2",
      summary: ["ok"],
      blocks: [{ type: "file", file: "recordings/verification.pr.mp4", caption: "Walkthrough", poster: "recordings/verification.pr.gif" }],
    });
    const out = renderBlock("o/r", { ...v, videos: [{ file: "recordings/verification.pr.mp4", seconds: 75, bytes: 2_621_440 }] }, v.report.blocks[0]!);
    expect(out).toMatch(/\[!\[Walkthrough — play the video\]\([^)]*verification\.pr\.gif\?raw=true\)\]\([^)]*verification\.pr\.mp4\?raw=true\)/);
    expect(out).toContain("1:15");
    expect(out).toContain("2.5 MB");
  });

  it("notes a missing video and does not fail the check for it", () => {
    const withoutVideo = renderReport({ repo: "o/r", kind: "change", reports: [verifier], needsVideo: true });
    expect(withoutVideo.degraded.join(" ")).toContain("no role recorded a video");
    expect(withoutVideo.problems.join(" ")).not.toContain("no role recorded a video");
    const withVideo = renderReport({
      repo: "o/r",
      kind: "change",
      reports: [stored("verifier", { schema: "pr-report/2", summary: ["ok"], blocks: [{ type: "file", file: "r/v.pr.mp4", caption: "Walk" }] })],
      needsVideo: true,
    });
    expect(withVideo.degraded.join(" ")).not.toContain("no role recorded a video");
    expect(withVideo.problems.join(" ")).not.toContain("no role recorded a video");
  });

  it("does not ask for one when the change has no UI", () => {
    expect(renderReport({ repo: "o/r", kind: "change", reports: [verifier] }).problems.join(" ")).not.toContain("video");
  });

  it("needs a video only for product work that changes a UI path, whatever the spec says", () => {
    const ui = ["client/**"];
    expect(needsVideo({ pipeline: "product_work", spec: { ui_change: false } } as never, ["client/src/App.jsx"], ui)).toBe(true);
    expect(needsVideo({ pipeline: "product_work", spec: { ui_change: true } } as never, ["server/routes.js"], ui)).toBe(false);
    expect(needsVideo({ pipeline: "gardening" } as never, ["client/src/App.jsx"], ui)).toBe(false);
    expect(needsVideo(null)).toBe(false);
  });
});

/**
 * A PR on a real repository arrived carrying a 19.7 MB recording of the
 * feature working, and the check on it said **"The PR does not show its
 * proof"**. The recording had been dropped for being over an 8 MB encode
 * target with no ffmpeg on the runner to shrink it, so the one piece of proof
 * that mattered most was gone. In the same list, under the heading "What is
 * missing", was this: `summary line 1 was shortened to fit (282 → 200)` — a
 * thing the tooling had done successfully.
 *
 * The check asks one question now: is the proof there? Not whether the tooling
 * had an easy time of it.
 */
describe("whether the proof check passes", async () => {
  const { reportCheck } = await import("../src/commands/pr-report.js");

  const check = async (problems: readonly string[], degraded: readonly string[] = []) => {
    let sent: { conclusion: string; title: string; summary: string } | undefined;
    const gh = {
      repo: "o/r",
      pull: async () => ({ head: { sha: "abc" } }),
      reportCheck: async (c: { conclusion: string; title: string; summary: string }) => { sent = c; },
    } as never;
    await reportCheck(gh, 14, problems, degraded);
    return sent!;
  };

  it("passes a PR whose proof is all there", async () => {
    const r = await check([]);
    expect(r.conclusion).toBe("success");
    expect(r.title).toBe("The PR shows its proof");
  });

  it("passes a PR whose video could not be shrunk, and says so", async () => {
    const r = await check([], [
      "ffmpeg is not installed on this runner, so recordings are kept as they were written, with no preview",
    ]);
    expect(r.conclusion).toBe("success");
    expect(r.title).toMatch(/shows its proof, with notes/);
    expect(r.summary).toMatch(/not a reason to hold the PR/i);
    expect(r.summary).toContain("ffmpeg");
  });

  it("passes a PR whose summary line was shortened", async () => {
    // This was the whole failure once: a successful automatic fixup, listed
    // under "What is missing", rejecting a PR with perfect proof.
    const r = await check([], ["summary line 1 was shortened to fit (282 → 200)"]);
    expect(r.conclusion).toBe("success");
  });

  it("fails a PR that names a file nobody wrote", async () => {
    // The report being wrong about itself is the one thing that has to fail.
    const r = await check(["builder names recordings/run.webm, which it did not write"]);
    expect(r.conclusion).toBe("failure");
    expect(r.title).toBe("The PR report is incomplete");
    expect(r.summary).toMatch(/What is missing/);
  });

  it("fails a PR with no proof at all", async () => {
    const r = await check(["there is no proof: no screenshot, recording, log or diagram"]);
    expect(r.conclusion).toBe("failure");
  });

  it("fails on a real absence even when there are notes too", async () => {
    const r = await check(["there is no proof: no screenshot, recording, log or diagram"], ["ffmpeg is not installed"]);
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toMatch(/What is missing/);
    // The notes still get said: they may be why the proof is absent.
    expect(r.summary).toContain("ffmpeg");
  });

  it("does not call a PR with notes alone 'missing' anything", async () => {
    const r = await check([], ["v.webm has no preview: the GIF and the still both failed"]);
    expect(r.summary).not.toMatch(/What is missing/);
  });
});

describe("the second reader's flags and the guardrail line on the pull request", () => {
  const withAcceptance = stored("acceptance", { schema: "pr-report/2", summary: [], blocks: [] });
  const flag = "The verifier said this change cannot affect 'Sign-up works'. A second reader disagreed: The change edits the sign-up form. The nightly audit runs this check.";
  const g = (n: number): string => `Guardrail check: Check ${n}. Do: x. Then this must be true: y.`;

  it("puts one line for each doubted answer near the top, and none when there is nothing to doubt", () => {
    const flagged = { ...withAcceptance, acceptance: { status: "skipped" as const, commit: "c", attempt: 1, second_reader: { status: "read" as const, asked: [], opinions: [], flags: [flag] } } };
    const body = renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier, flagged] }).body;
    expect(body).toContain(`- ${flag}`);
    expect(body.indexOf(flag)).toBeLessThan(body.indexOf("<details>"));
    expect(renderReport({ repo: "o/r", kind: "change", reports: [builder, verifier, withAcceptance] }).body).not.toContain("A second reader");
  });

  it("says each kind of guardrail answer in one line, with the reasons folded underneath", () => {
    const v = stored("verifier", {
      schema: "pr-report/2", summary: ["Checked."], blocks: [],
      answers: [
        { promise: g(1), answer: "holds", seen: "directly", evidence: "did it" },
        { promise: g(2), answer: "not_affected", why: "docs only" },
        { promise: g(3), answer: "could_not_do", why: "no mail service", missing: "a test mail service" },
      ],
    });
    const body = renderReport({ repo: "o/r", kind: "change", reports: [builder, v] }).body;
    expect(body).toContain("**Guardrail checks: 1 holds. 1 is not affected by this change. 1 could not be run here; the factory is repairing its sandbox.**");
    expect(body).toContain("Not affected by this change:** docs only");
    expect(body).toContain("Could not be run here:** no mail service");
    expect(body).not.toContain("### Failed");
  });
});
