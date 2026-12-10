import { describe, expect, it } from "vitest";
import { auditSummary, groupByKind, oldCasesFor, oldCasesTotal, originWords, parseAudit, parseGuardrailList, proposedOf, scopeWords } from "../lib/guardrails";
import type { BaselinesFile } from "../lib/types";

const LIST = [
  "schema: guardrails/1",
  "guardrails:",
  "  - id: no-raw-rounding",
  "    kind: static",
  "    title: Money is rounded in one place",
  "    rule: Round money only through the helper.",
  "    scope: [src/**]",
  "    why: Totals once differed.",
  "    origin: hardening",
  "    status: active",
  "    tool: { id: eslint, rule: money/no-raw-rounding }",
  "  - id: cart-matches",
  "    kind: runtime",
  "    title: Cart matches receipt",
  "    rule: The totals agree.",
  "    scope: [Checkout]",
  "    why: A gap was seen.",
  "    origin: setup",
  "    status: proposed",
  "  - id: plain-words",
  "    kind: prose",
  "    title: Plain words",
  "    rule: Short words.",
  "    why: Asked for.",
  "    origin: practice",
  "    status: active",
  "  - kind: static",
  "    title: no id, skipped",
  "  - id: odd-kind",
  "    kind: mystery",
  "  - just a string",
].join("\n");

describe("reading the guardrail list", () => {
  it("keeps the entries it understands and skips the rest", () => {
    const list = parseGuardrailList(LIST)!;
    expect(list.map((g) => g.id)).toEqual(["no-raw-rounding", "cart-matches", "plain-words"]);
    expect(list[0]?.toolRule).toBe("money/no-raw-rounding");
    expect(list[1]?.toolRule).toBeNull();
    expect(list[2]?.scope).toEqual([]);
  });

  it("returns null when there is no readable list", () => {
    expect(parseGuardrailList(null)).toBeNull();
    expect(parseGuardrailList("guardrails: [unclosed")).toBeNull();
    expect(parseGuardrailList("something: else")).toBeNull();
    expect(parseGuardrailList("")).toBeNull();
  });

  it("puts active entries in their kind and proposed ones aside", () => {
    const list = parseGuardrailList(LIST)!;
    expect(groupByKind(list).map((g) => [g.kind.id, g.items.length])).toEqual([["static", 1], ["prose", 1]]);
    expect(proposedOf(list).map((g) => g.id)).toEqual(["cart-matches"]);
  });

  it("names each kind by its effect, with no internal words", () => {
    const labels = groupByKind(parseGuardrailList(LIST)!).map((g) => g.kind.label);
    expect(labels).toEqual(["Checked on every change", "Rules the code must live by"]);
  });

  it("says where an entry came from and where it applies", () => {
    expect(originWords("hardening")).toBe("Added after a mistake was corrected");
    expect(originWords("nonsense")).toBe("");
    expect(scopeWords({ kind: "static", scope: [] })).toBe("Everywhere");
    expect(scopeWords({ kind: "runtime", scope: ["Checkout"] })).toBe("Parts of the app: Checkout");
    expect(scopeWords({ kind: "static", scope: ["a", "b", "c", "d", "e"] })).toBe("Files: a, b, c and 2 more");
  });
});

describe("old cases left", () => {
  const baselines: BaselinesFile = {
    schema: "baselines/1",
    rules: { "money/no-raw-rounding": { count: 3 }, done: { count: 0, retired: true }, "also-retired": { count: 5, retired: true }, other: { count: 4 } },
  };
  it("ties a rule to its count by the tool's rule name", () => {
    expect(oldCasesFor({ toolRule: "money/no-raw-rounding" }, baselines)).toBe(3);
    expect(oldCasesFor({ toolRule: "also-retired" }, baselines)).toBe(0);
    expect(oldCasesFor({ toolRule: "unknown" }, baselines)).toBeNull();
    expect(oldCasesFor({ toolRule: null }, baselines)).toBeNull();
    expect(oldCasesFor({ toolRule: "x" }, null)).toBeNull();
  });
  it("adds up what is left, ignoring rules with none left", () => {
    expect(oldCasesTotal(baselines)).toBe(7);
    expect(oldCasesTotal(null)).toBe(0);
  });
});

describe("the last audit", () => {
  const raw = { schema: "garden-audit/1", commit: "abcdef1234567", list_version: 4, files: { "a.ts": { hash: "h", list_version: 4 }, "b.ts": { hash: "h", list_version: 3 } }, parts: { Cart: "abcdef1" } };
  it("says it has not run when there is no record, or the record is not an audit", () => {
    expect(auditSummary(null).said).toMatch(/^Not yet audited/);
    expect(parseAudit(null)).toBeNull();
    expect(parseAudit("text")).toBeNull();
    expect(parseAudit({ schema: "other/1" })).toBeNull();
  });
  it("counts what the run that wrote the record said was waiting", () => {
    const s = auditSummary(parseAudit({ ...raw, files_behind: 1 }));
    expect([s.files, s.current, s.parts]).toEqual([2, 1, 1]);
    expect(s.partNames).toEqual(["Cart"]);
    expect(s.said).toBe("1 of 2 files were checked against today's list at change abcdef1. 1 is waiting for the next pass.");
  });
  it("does not call a file behind because its own version differs from the whole list's (real records always differ; this showed 0 of 1691)", () => {
    const real = { schema: "garden-audit/1", commit: "225bd8f5cb4af", list_version: "35dfa2260d2eacad", files: { "a.ts": { hash: "h", list_version: "1cfec2486a313768" }, "b.ts": { hash: "h", list_version: "a022942ffe7fb10f" } }, parts: {}, last_run: { at: "2026-12-10T00:00:00Z", found: 0, filed: 0, waiting: 0 } };
    expect(auditSummary(parseAudit(real)).said).toBe("All 2 files were checked against today's list at change 225bd8f.");
  });
  it("copes with missing or odd fields", () => {
    const a = parseAudit({ schema: "garden-audit/1", files: [1, 2], parts: { A: 5 } })!;
    expect(a.files).toEqual({});
    expect(a.parts).toEqual({ A: "" });
    expect(auditSummary(a).said).toBe("The whole codebase was last checked.");
  });
});
