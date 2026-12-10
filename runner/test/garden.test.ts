import { describe, it, expect } from "vitest";
import type { Guardrail, GuardrailList } from "../src/lib/guardrails.js";
import type { ToolRunResult } from "../src/lib/tools.js";
import {
  auditAtCommit, withUnplacedChecks, fixItems, formalToRun, formalViolations, itemBody, partsDue, partsThatFit, runFormal, staticViolations, waitingNote,
  EMPTY_TREE, type PartRef, type Violation,
} from "../src/commands/garden.js";
import type { GardenAudit } from "../src/lib/garden-audit.js";

const base = { why: "It keeps the code honest.", origin: "setup" as const, status: "active" as const };
const staticRule: Guardrail = { ...base, id: "no-any", kind: "static", title: "No loose types", rule: "Never use any.", scope: ["src/**"], tool: { id: "eslint", rule: "no-explicit-any" } };
const formal: Guardrail = {
  ...base, id: "claim-limit", kind: "formal", title: "Never more than N claims", rule: "Two sign-ups at once never exceed the cap.",
  scope: ["src/claims/**"], spec: ".factory/guardrails/formal/claim-limit", covers: ["src/claims/**"], command: "tlc Claim.tla", time_limit_s: 30, seeded_violation: "Broken.tla",
};
const runtime: Guardrail = { ...base, id: "signup-works", kind: "runtime", title: "Sign-up works", rule: "A new person can sign up.", scope: ["web"], steps: ["Open sign-up"], must_be_true: ["Welcome shows"] };
const prose: Guardrail = { ...base, id: "server-checks", kind: "prose", title: "Check input on the server", rule: "Server code rejects bad input.", scope: ["src/**"], bad: "x", good: "y" };
const list: GuardrailList = { schema: "guardrails/1", guardrails: [staticRule, formal, runtime, prose] };

const tool = (findings: ToolRunResult["findings"]): ToolRunResult => ({ tool: "eslint", counts: {}, findings, unavailable: false, detail: "" });
const found = (rule: string, file: string, line = 1) => ({ rule, file, line, message: `bad ${rule}`, severity: "error" as const });

describe("static findings", () => {
  it("counts every finding, under the guardrail its tool rule belongs to", () => {
    const vs = staticViolations([tool([found("no-explicit-any", "src/a.ts", 3), found("no-explicit-any", "src/b.ts"), found("some-other-rule", "src/c.ts")])], list);
    expect(vs).toHaveLength(3);
    expect(vs.slice(0, 2).map((v) => [v.cls, v.title, v.requires])).toEqual([
      ["no-any", "No loose types", "Never use any."],
      ["no-any", "No loose types", "Never use any."],
    ]);
    // A rule no guardrail names still counts, under its own name.
    expect(vs[2]).toMatchObject({ cls: "some-other-rule", path: "src/c.ts" });
  });

  it("finds a tool rule written as tool/rule", () => {
    expect(staticViolations([tool([found("eslint/no-explicit-any", "src/a.ts")])], list)[0]?.cls).toBe("no-any");
  });
});

describe("formal checks", () => {
  it("run again only when their spec or the code they cover changed", () => {
    expect(formalToRun(list, ["README.md"])).toEqual([]);
    expect(formalToRun(list, ["src/claims/claim.ts"]).map((g) => g.id)).toEqual(["claim-limit"]);
    expect(formalToRun(list, [".factory/guardrails/formal/claim-limit/Claim.tla"]).map((g) => g.id)).toEqual(["claim-limit"]);
    // A spec folder with the same prefix is not this spec's folder.
    expect(formalToRun(list, [".factory/guardrails/formal/claim-limit-2/X.tla"])).toEqual([]);
  });

  it("all run when what changed cannot be told", () => {
    expect(formalToRun(list, null).map((g) => g.id)).toEqual(["claim-limit"]);
  });

  it("is told apart by the checker's exit, inside its time limit", async () => {
    const calls: { command: string; cwd: string; limit: number }[] = [];
    const ok = await runFormal("/repo", [formal], async (command, cwd, limit) => {
      calls.push({ command, cwd, limit });
      return { code: 0, timedOut: false, output: "" };
    });
    expect(ok).toEqual({ passed: ["claim-limit"], failed: [] });
    expect(calls[0]).toMatchObject({ command: "tlc Claim.tla", limit: 30 });
    expect(calls[0]?.cwd.replace(/\\/g, "/")).toBe("/repo/.factory/guardrails/formal/claim-limit");

    const bad = await runFormal("/repo", [formal], async () => ({ code: 1, timedOut: false, output: "line1\nline2\nInvariant violated" }));
    expect(bad.failed[0]?.why).toContain("Invariant violated");
    const slow = await runFormal("/repo", [formal], async () => ({ code: null, timedOut: true, output: "" }));
    expect(slow.failed[0]?.why).toBe("the checker did not finish in 30 seconds");
  });

  it("a failed check is a violation in the code it covers, starting with what changed", () => {
    const failed = [{ id: "claim-limit", why: "nope" }];
    const tracked = ["src/claims/a.ts", "src/claims/b.ts", "src/other.ts"];
    expect(formalViolations(list, failed, ["src/claims/b.ts"], tracked).map((v) => v.path)).toEqual(["src/claims/b.ts"]);
    expect(formalViolations(list, failed, null, tracked).map((v) => v.path)).toEqual(["src/claims/a.ts", "src/claims/b.ts"]);
    expect(formalViolations(list, failed, [], tracked)).toHaveLength(2);
    expect(formalViolations(list, failed, null, []).map((v) => v.path)).toEqual([""]);
  });
});

const v = (cls: string, path: string, detail = "wrong", kind: Violation["kind"] = "static", line?: number): Violation => ({
  kind, cls, title: `Title of ${cls}`, requires: `Requires ${cls}`, why: "because", path, detail, ...(line === undefined ? {} : { line }),
});

describe("grouping into pull requests", () => {
  it("makes one item per class, worst class first", () => {
    const items = fixItems([v("a", "x.ts"), v("b", "y.ts"), v("b", "z.ts")]);
    expect(items.map((i) => [i.cls, i.files])).toEqual([["b", ["y.ts", "z.ts"]], ["a", ["x.ts"]]]);
  });

  it("never puts more than the limit of files in one pull request, and says which part it is", () => {
    const many = Array.from({ length: 45 }, (_, i) => v("big", `f${String(i).padStart(2, "0")}.ts`));
    const items = fixItems(many, 20);
    expect(items.map((i) => i.files.length)).toEqual([20, 20, 5]);
    expect(items.map((i) => i.part)).toEqual([{ n: 1, of: 3 }, { n: 2, of: 3 }, { n: 3, of: 3 }]);
    // Each file is in exactly one item.
    expect(new Set(items.flatMap((i) => i.files)).size).toBe(45);
  });

  it("keeps a check of the running app as an item with no files", () => {
    const items = fixItems([v("signup-works", "", "In \"web\": the button does nothing", "runtime")]);
    expect(items).toHaveLength(1);
    expect(items[0]?.files).toEqual([]);
    expect(items[0]?.lines).toEqual(["In \"web\": the button does nothing"]);
  });

  it("keeps a noisy file's text short", () => {
    const items = fixItems(Array.from({ length: 30 }, (_, i) => v("noisy", "a.ts", `problem ${i}`, "static", i + 1)));
    expect(items[0]?.lines.length).toBe(9);
    expect(items[0]?.lines.at(-1)).toBe("a.ts: and more in the same file");
  });
});

describe("what the builder is told", () => {
  const body = itemBody(fixItems([v("no-any", "src/a.ts", "uses any", "static", 7)])[0]!);

  it("names the guardrail, what is wrong and where", () => {
    expect(body).toContain("Guardrail: Title of no-any");
    expect(body).toContain("What it requires: Requires no-any");
    expect(body).toContain("- src/a.ts:7: uses any");
  });

  it("holds the change to what the guardrail requires, asks for plain words, and asks one question when it must choose", () => {
    expect(body).toContain("Change nothing beyond what the guardrail requires.");
    expect(body).toContain("say in plain words what now behaves differently");
    expect(body).toContain("ask the one question");
  });

  it("lists the files under Files, where the factory reads them back", () => {
    expect(body.endsWith("Files:\n- src/a.ts\n")).toBe(true);
  });
});

const parts: PartRef[] = [{ name: "web", paths: ["web/**"] }, { name: "api", paths: ["api/**"] }];
const auditAt = (p: Record<string, string>): GardenAudit => ({ schema: "garden-audit/1", commit: "c".repeat(40), list_version: "v", files: {}, parts: p });

describe("which parts of the product are audited", () => {
  const withApi: GuardrailList = { ...list, guardrails: [...list.guardrails, { ...runtime, id: "api-up", title: "API answers", scope: ["api"] }] };

  it("still audits a runtime check whose scope names a part the picture does not know", () => {
    const odd: GuardrailList = { ...list, guardrails: [...list.guardrails, { ...runtime, id: "odd", scope: ["health endpoint"] }] };
    const placed = withUnplacedChecks(odd, parts);
    expect(partsDue(odd, placed, null, () => []).map((p) => p.name)).toContain("health endpoint");
    expect(partsDue(odd, placed, auditAt({ "health endpoint": "x" }), () => ["app/a.ts"]).map((p) => p.name)).toContain("health endpoint");
    expect(partsDue(odd, placed, auditAt({ "health endpoint": "x" }), () => []).map((p) => p.name)).not.toContain("health endpoint");
  });

  it("audits a part never audited, and only parts that have runtime checks", () => {
    expect(partsDue(list, parts, null, () => []).map((p) => p.name)).toEqual(["web"]);
    expect(partsDue(withApi, parts, null, () => []).map((p) => p.name)).toEqual(["web", "api"]);
  });

  it("audits a part again only when its code changed since the commit it last held at", () => {
    const seen: string[] = [];
    const changed = (c: string): string[] => {
      seen.push(c);
      return ["api/server.ts"];
    };
    expect(partsDue(withApi, parts, auditAt({ web: "w".repeat(40), api: "a".repeat(40) }), changed).map((p) => p.name)).toEqual(["api"]);
    expect(seen).toEqual(["w".repeat(40), "a".repeat(40)]);
  });

  it("audits a part when what changed cannot be told", () => {
    expect(partsDue(list, parts, auditAt({ web: "w".repeat(40) }), () => null).map((p) => p.name)).toEqual(["web"]);
  });

  it("leaves out a part whose checks an open cleanup is already fixing", () => {
    expect(partsDue(list, parts, null, () => [], new Set(["signup-works"]))).toEqual([]);
  });

  it("fits only as many parts in one run as a work item can hold promises for", () => {
    const many: Guardrail[] = Array.from({ length: 30 }, (_, i) => ({ ...runtime, id: `c${i}`, title: `Check ${i}`, scope: ["web"] }));
    const two: Guardrail[] = Array.from({ length: 30 }, (_, i) => ({ ...runtime, id: `d${i}`, title: `Other ${i}`, scope: ["api"] }));
    const big: GuardrailList = { schema: "guardrails/1", guardrails: [...many, ...two] };
    const fit = partsThatFit(big, parts);
    expect(fit.now.map((p) => p.name)).toEqual(["web"]);
    expect(fit.later.map((p) => p.name)).toEqual(["api"]);
  });
});

describe("what the night says it left", () => {
  it("says nothing when it got to everything", () => {
    expect(waitingNote(0, 0, null, false)).toBe("");
  });

  it("says what is left, why, and that it goes first next run", () => {
    expect(waitingNote(40, 1, "the night's share of the budget was used up", false)).toBe(
      "40 files and 1 part of the product not checked tonight because the night's share of the budget was used up. They go first next run.",
    );
    expect(waitingNote(2, 0, null, true)).toContain("no model key was available");
    expect(waitingNote(1, 0, null, false)).toContain("1 file not checked tonight");
  });
});

describe("what setup records", () => {
  it("marks every file a prose rule covers and every part with runtime checks as checked at the commit", () => {
    const tracked = new Map([["src/a.ts", "h1"], ["README.md", "h2"], ["src/logo.png", "h3"]]);
    const a = auditAtCommit(list, tracked, parts, "d".repeat(40), "2026-12-09T00:00:00Z");
    expect(a.files_behind).toBe(0);
    expect(Object.keys(a.files)).toEqual(["src/a.ts"]);
    expect(a.files["src/a.ts"]?.hash).toBe("h1");
    expect(a.parts).toEqual({ web: "d".repeat(40) });
    expect(a.commit).toBe("d".repeat(40));
    expect(a.last_run).toMatchObject({ found: 0, filed: 0, waiting: 0 });
  });

  it("starts a night with no record from the empty tree, so everything counts as changed", () => {
    expect(EMPTY_TREE).toBe("4b825dc642cb6eb9a060e54bf8d69288fbee4904");
  });
});
