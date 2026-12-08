import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleMine, type AmbiguousItem } from "../src/commands/mine-classify.js";
import { labelKey, readLabels, summaryFor } from "../src/commands/mine-labels.js";
import { retitleCandidates, ruleFromText } from "../src/lib/candidate-rules.js";
import type { CandidatesFile } from "../src/lib/types.js";

const item = (id: string, text: string): AmbiguousItem => ({ id, source: "agent_chat", text, at: "2026-12-01T10:00:00Z", session: "s1" });
const A = item("chat:s1:this is jargon, plain", "this is jargon, please use plain english in the docs");
const B = item("fix:abc", "fix: the invoice total was off by one");

const base = (dir: string, pending: AmbiguousItem[], classesPath?: string) => ({
  session: { available: false, corrections: [], searched: 0, note: "" },
  clear: [],
  pending,
  counts: { session_searches: 0, reverts: 0, fixes: 1, reviews: 0, bugs: 0, prose: 0 },
  notes: [],
  out: join(dir, "candidates.json"),
  reportPath: join(dir, "mining-report.json"),
  now: "2026-12-02T00:00:00Z",
  ...(classesPath === undefined ? {} : { classesPath }),
});

describe("labels are kept with their findings", () => {
  it("records every label, once and noise included, and a second run asks about nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const classes = join(dir, "classes.json");
    writeFileSync(classes, JSON.stringify({ labels: [
      { id: A.id, kind: "rule", enforcement: "context", quote: "please use plain english in the docs" },
      { id: B.id, kind: "once", enforcement: "verification", quote: "the invoice total was off by one" },
    ] }));
    const first = await assembleMine(base(dir, [A, B], classes));
    expect(first.code).toBe(0);
    const stored = readLabels(join(dir, "labels.json"));
    expect(Object.keys(stored.labels).sort()).toEqual([labelKey(A.id), labelKey(B.id)].sort());
    expect(stored.labels[labelKey(B.id)]?.kind).toBe("once");

    // The local file is gone: the findings are still labelled.
    rmSync(classes);
    const second = await assembleMine(base(dir, [A, B]));
    expect(second.code).toBe(0);
    expect(second.lines.join("\n")).toContain("2 finding(s) were labelled before");
  });

  it("asks only about the findings that have no label", async () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const classes = join(dir, "classes.json");
    writeFileSync(classes, JSON.stringify({ labels: [{ id: B.id, kind: "noise", enforcement: "context", quote: "the invoice total was off by one" }] }));
    await assembleMine(base(dir, [B], classes));
    const next = await assembleMine(base(dir, [A, B]));
    expect(next.code).toBe(2);
    const report = JSON.parse(readFileSync(join(dir, "mining-report.json"), "utf8")) as { pending: { id: string }[] };
    expect(report.pending.map((p) => p.id)).toEqual([A.id]);
  });

  it("never stores a person's words, in the key, the summary or anywhere in the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const classes = join(dir, "classes.json");
    writeFileSync(classes, JSON.stringify({ labels: [{ id: A.id, kind: "rule", enforcement: "context", quote: "please use plain english in the docs" }] }));
    await assembleMine(base(dir, [A], classes));
    const text = readFileSync(join(dir, "labels.json"), "utf8");
    expect(text).not.toMatch(/jargon|plain english|invoice/i);
    expect(summaryFor(A, { kind: "rule" })).not.toContain("jargon");
  });

  it("keeps nothing when the label file is only partly valid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const classes = join(dir, "classes.json");
    writeFileSync(classes, JSON.stringify({ labels: [{ id: A.id, kind: "rule", enforcement: "context", quote: "please use plain english in the docs" }] }));
    const r = await assembleMine(base(dir, [A, B], classes));
    expect(r.code).toBe(2);
    expect(existsSync(join(dir, "labels.json"))).toBe(false);
  });
});

describe("a guardrail's rule", () => {
  const file = (over: object): CandidatesFile => ({
    schema: "candidates/1",
    candidates: [{ id: "cand-1", problem_class: "this is jargon", occurrences: 1, sources: [{ kind: "agent_chat", quote: "this is jargon" }], proposed_fix: "context", status: "installed", ...over }],
  });
  it("takes the first sentence of what was installed", () => {
    expect(ruleFromText("plain English in anything a person reads. Details follow.")).toBe("Plain English in anything a person reads.");
    expect(ruleFromText("**Keep comments** when moving code")).toBe("Keep comments when moving code.");
    expect(ruleFromText("x ".repeat(200))?.length).toBeLessThanOrEqual(121);
    expect(ruleFromText("   ")).toBeNull();
    expect(ruleFromText(null)).toBeNull();
  });
  it("retitles an installed candidate once and leaves the quote where it is", () => {
    const once = retitleCandidates(file({ installed_as: "Plain English in everything a person reads." }));
    expect(once.changed).toEqual(["cand-1"]);
    const c = once.file.candidates[0]!;
    expect(c.rule).toBe("Plain English in everything a person reads.");
    expect(c.sources[0]?.quote).toBe("this is jargon");
    expect(retitleCandidates(once.file).changed).toEqual([]);
  });
  it("leaves alone a candidate with a rule, with nothing installed, or not installed", () => {
    expect(retitleCandidates(file({ installed_as: "Something else.", rule: "Mine." })).changed).toEqual([]);
    expect(retitleCandidates(file({ installed_as: null })).changed).toEqual([]);
    expect(retitleCandidates(file({})).changed).toEqual([]);
  });
});
