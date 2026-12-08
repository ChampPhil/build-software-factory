import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const media: { path: string; content: string; encoding?: string }[] = [];
const data = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    constructor(_gh: unknown, private readonly ref?: string) {}
    data = {
      commitWithRetry: async (build: () => Promise<{ path: string; content: string; encoding?: string }[]>) => { media.push(...(await build())); return "mediasha"; },
      readJson: async () => null,
    };
    async put(changes: { path: string; content: string }[]) { for (const c of changes) data.set(c.path, c.content); return "sha"; }
  }
  return { ...real, FactoryStore };
});

const { storeReport } = await import("../src/commands/pr-report.js");

describe("storing a role's report", () => {
  it("stores the files it names as bytes, keeps text inline, and says what it named but did not write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-report-"));
    mkdirSync(join(dir, "files"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(join(dir, "files/after.png"), png);
    writeFileSync(join(dir, "api.json"), '{"ok":true}');
    writeFileSync(join(dir, "technical.md"), "# How");
    writeFileSync(join(dir, "report.json"), JSON.stringify({
      schema: "pr-report/1",
      summary: ["One."],
      blocks: [
        { type: "file", file: "files/after.png", caption: "after" },
        { type: "file", file: "api.json", caption: "api" },
        { type: "file", file: "files/missing.png", caption: "never written" },
      ],
      technical: "technical.md",
    }));
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir, role: "builder", workItem: "wi_X", attempt: 2, now: "2026-11-21T00:00:00Z" });
    expect(r!.problems).toEqual(["builder names files/missing.png, which it did not write"]);
    expect(r!.inline).toEqual({ "api.json": '{"ok":true}' });
    const shot = media.find((m) => m.path === "reports/2026-11-21/wi_X/builder-2/files/after.png")!;
    // Bytes, not base64 text of base64: the screenshot has to open.
    expect(shot.encoding).toBe("base64");
    expect(Buffer.from(shot.content, "base64").equals(png)).toBe(true);
    expect(JSON.parse(data.get("reports/wi_X/builder.json")!).media_commit).toBe("mediasha");
    // The date in the path is what lets the monthly squash expire it.
    expect(JSON.parse(data.get("reports/wi_X/builder.json")!).media_prefix).toBe("reports/2026-11-21/wi_X/builder-2");
  });

  const tooLong = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-report-"));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/1", summary: ["x".repeat(230)], blocks: [], technical: "t.md" }));
    writeFileSync(join(dir, "t.md"), "# How");
    return dir;
  };

  it("never cuts a summary line: with no model it is stored whole and the factory records the fault", async () => {
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir: tooLong(), role: "builder", workItem: "wi_X", attempt: 1, now: "2026-11-21T00:00:00Z" });
    expect(r!.report.summary).toEqual(["x".repeat(230)]);
    expect(r!.problems).toEqual([]);
    expect(r!.faults).toContain("the factory could not fit the builder's report: Summary line 1 is 230 characters, over the 200 allowed, and it could not be made shorter.");
  });

  it("keeps every focus item past the count and records the fault, because the limit is for the writer to meet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-report-"));
    const focus = Array.from({ length: 8 }, (_, i) => ({ title: `T${i}`, detail: "d" }));
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/1", summary: ["a"], blocks: [], focus }));
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir, role: "builder", workItem: "wi_X", attempt: 1, now: "2026-11-21T00:00:00Z" });
    expect(r!.report.focus).toHaveLength(8);
    expect((r!.faults ?? []).join(" ")).toMatch(/has 8 lines, over the 6 allowed/);
  });

  it("writes a long line again, judges the summary for the reader, and says both on the report", async () => {
    const calls: string[] = [];
    // One fake model: judges the first reading "no", then accepts, and shortens when asked to.
    let judged = 0;
    const complete = async (system: string) => {
      calls.push(system.split("\n")[0]!);
      if (system.startsWith("You rewrite one text so it is shorter")) return { text: "Adds a CSV export button to the reports page.", tokensIn: 1, tokensOut: 1 };
      if (system.startsWith("You rewrite lines")) return { text: JSON.stringify({ lines: ["Adds a CSV export button to the reports page."] }), tokensIn: 1, tokensOut: 1 };
      judged += 1;
      return { text: judged === 1 ? '{"ok": false, "reason": "it starts from a setting name."}' : '{"ok": true, "reason": ""}', tokensIn: 1, tokensOut: 1 };
    };
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir: tooLong(), role: "builder", workItem: "wi_X", attempt: 1, now: "2026-11-21T00:00:00Z", complete });
    expect(r!.report.summary).toEqual(["Adds a CSV export button to the reports page."]);
    expect((r!.degraded ?? []).join(" ")).toMatch(/Summary line 1 was too long, so it was written again/);
    expect((r!.degraded ?? []).join(" ")).toMatch(/The summary was hard to read on first sight/);
  });

  it("keeps the rest of a report whose one part has the wrong shape, and says what it dropped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-report-"));
    // A path that climbs out of the report directory is never accepted.
    writeFileSync(join(dir, "report.json"), JSON.stringify({ schema: "pr-report/1", summary: ["a"], blocks: [], technical: "../secrets.md" }));
    const r = await storeReport({ gh: { repo: "o/r" } as never, dir, role: "builder", workItem: "wi_X", attempt: 1, now: "2026-11-21T00:00:00Z" });
    expect(r!.report.summary).toEqual(["a"]);
    expect(r!.report.technical).toBeUndefined();
    expect((r!.faults ?? []).join(" ")).toMatch(/the factory dropped .* from the builder's report/);
  });
});
