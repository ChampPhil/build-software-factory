import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ifBroken } from "../src/lib/factory-fault.js";
import { readStoredOrBreak, verifierOutcomeOrFault } from "../src/commands/verdict.js";
import { routeRequest } from "../src/commands/routing-run.js";
import { reportSummary } from "@bsf/shared";

const src = (rel: string): string => readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");

/** A store whose reads answer from a table: a missing path is null, a path set to an Error throws. */
const storeOf = (table: Record<string, unknown>): never =>
  ({
    data: {
      readJson: async (p: string) => {
        const v = table[p];
        if (v instanceof Error) throw v;
        return v ?? null;
      },
    },
  }) as never;

describe("a read that cannot be done says the factory broke", () => {
  it("ifBroken says what could not be read and what the step does instead, and gives the substitute", () => {
    const said: string[] = [];
    const out = ifBroken("the run's live record", null, "Its start time is left out.", (t) => said.push(t))(new Error("HTTP 502\nmore"));
    expect(out).toBeNull();
    expect(said).toEqual(["the factory broke: could not read the run's live record (HTTP 502). Its start time is left out.\n"]);
  });
});

describe("the verifier's stored report", () => {
  it("is absent when none is stored, which is not a fault", async () => {
    expect(await readStoredOrBreak(storeOf({}), "reports/wi/verifier.json", "the verifier's report")).toBeNull();
  });

  it("is a factory fault when it is stored and cannot be read, never read as 'never judged'", async () => {
    const store = storeOf({ "reports/wi_1/verifier.json": new Error("Unexpected token } in JSON") });
    await expect(readStoredOrBreak(store, "reports/wi_1/verifier.json", "the verifier's report")).rejects.toThrow(/^the factory broke: the verifier's report is stored but could not be read/);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const r = await verifierOutcomeOrFault(store, "wi_1", "abc");
      expect(r.broke).toMatch(/the factory broke: the verifier's report/);
      expect(r.outcome).toEqual({ verdict: null, findings: [], stored: null });
    } finally {
      err.mockRestore();
    }
  });

  it("run-lifecycle never turns a read fault into a re-verify", () => {
    const text = src("commands/run-lifecycle.ts");
    expect(text).not.toMatch(/verifierOutcome\([^)]*\)\.catch/);
    expect(text).toMatch(/read\.broke !== null/);
  });
});

describe("routing", () => {
  const item = { id: "wi_1", title: "t", body: "b", pipeline: "product_work", priority: "normal" as const, trigger_class: "request", status: "queued" };
  it("is not run on an empty picture of the product: the table's route stands and the fault is said", async () => {
    const complete = vi.fn();
    const router = { complete, model: "m", context: async () => { throw new Error("the picture is unreadable"); } };
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const out = await routeRequest(storeOf({}), router as never, item, "2026-12-08T00:00:00Z");
      expect(complete).not.toHaveBeenCalled();
      expect(out?.question).toBeNull();
      expect(out?.item.routing?.by).toBe("table");
      expect(out?.item.routing?.detail).toMatch(/the factory broke/);
    } finally {
      err.mockRestore();
    }
  });
});

describe("a pull request's summary is only ever the author's own", () => {
  it("does not borrow another role's report when the author stored none", () => {
    expect(reportSummary([{ role: "verifier", report: { summary: ["the verifier's line"] } }])).toEqual([]);
    expect(reportSummary([{ role: "builder", report: { summary: ["the builder's line"] } }, { role: "verifier", report: { summary: ["v"] } }])).toEqual(["the builder's line"]);
  });
});

describe("source guards: no quiet stand-in", () => {
  it("the setup report has no mechanical stand-in and no null model", () => {
    const text = src("commands/pr-report.ts");
    expect(text).not.toMatch(/report = mechanical/);
    expect(text).not.toMatch(/opts\.complete \?\? null/);
    expect(text).toMatch(/the factory broke: the setup agent wrote no report/);
  });

  it("the budget and spend records are never read as 'none' when they cannot be read", () => {
    const text = src("cli.ts");
    expect(text).not.toMatch(/readJson<BudgetDoc>\(BUDGET_PATH\)\.catch/);
    expect(text).not.toMatch(/readJson<\{ at\?: string; billed_minutes\?: number \}>\(n\)\.catch/);
  });

  it("the spec gate, the change listing and the request history have no stand-in for what they read", () => {
    expect(src("commands/spec-check.ts")).not.toMatch(/\.catch\(\(\) => null\)|\.github\/workflows\/\*\*/);
    expect(src("lib/config.ts")).toMatch(/throw diffBroke/);
    expect(src("commands/request-history.ts")).not.toMatch(/historyPath\(key\)\)\.catch/);
  });

  it("a template header that cannot be read is a credential gap, not a clean bill", () => {
    expect(src("lib/role-runtime.ts")).toMatch(/header could not be read/);
  });
});
