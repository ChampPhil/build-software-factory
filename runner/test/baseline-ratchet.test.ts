import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { GuardrailList, PolicyConfig } from "@bsf/shared";
import {
  BASELINES_PATH, classifyBaselineChange, judgeCounts, parseBaselines, parseCountOutput,
} from "../src/guardrails/baseline.js";
import { checkDiffPolicy, ratchetBaselines, recordBaseline, runStaticGuardrails } from "../src/guardrails/engine.js";

const COUNT = "node -e \"process.stdout.write(require('fs').readFileSync('v.txt','utf8'))\"";
const list: GuardrailList = {
  schema: "guardrails/2",
  guardrails: [{
    id: "no-x", kind: "static", status: "active", title: "No x", why: "w", paths: ["**"],
    command: "node -e \"process.exit(1)\"", count_command: COUNT, bad_example: "x", good_example: "y",
  }],
};
const strictList: GuardrailList = {
  schema: "guardrails/2",
  guardrails: [{ ...(list.guardrails[0] as object), id: "strict", count_command: undefined } as never],
};

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "bsf-ratchet-")); mkdirSync(join(dir, ".factory", "guardrails"), { recursive: true }); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const violations = (...lines: string[]): void => writeFileSync(join(dir, "v.txt"), lines.join("\n") + "\n");
const baseline = (rules: object): void => writeFileSync(join(dir, BASELINES_PATH), JSON.stringify({ schema: "baselines/1", rules }));
const read = (): { rules: Record<string, { count: number; by_file?: Record<string, number> }> } => JSON.parse(readFileSync(join(dir, BASELINES_PATH), "utf8")) as { rules: Record<string, { count: number; by_file?: Record<string, number> }> };

describe("counting", () => {
  it("counts one violation per line, with or without a line number", () => {
    const c = parseCountOutput("src/a.ts:3: bad\n./src/a.ts:9:4: bad\nsrc/b.ts: bad\nC:\\r\\c.ts:1: x\n\n", undefined);
    expect(c).toEqual({ "src/a.ts": 2, "src/b.ts": 1, "C:/r/c.ts": 1 });
  });
  it("counts the shape grep -n prints, where nothing follows the second colon but the code", () => {
    expect(parseCountOutput('src/a.py:321:print("x")\nsrc/a.py:5:    print(y)', undefined)).toEqual({ "src/a.py": 2 });
  });
  it("never drops a line it cannot read: it is counted, so it can fail the gate", () => {
    expect(parseCountOutput("summary line\nsrc/a.ts:3: bad", undefined)).toEqual({ "(unreadable lines)": 1, "src/a.ts": 1 });
  });
  it("strips the repository folder from absolute paths", () => {
    expect(parseCountOutput("/work/repo/src/a.ts:3: bad", "/work/repo")).toEqual({ "src/a.ts": 1 });
  });
});

describe("the ratchet", { timeout: 60_000 }, () => {
  it("passes at the recorded counts and a rise fails", async () => {
    baseline({ "no-x": { count: 2, by_file: { "a.ts": 2 } } });
    violations("a.ts:1: x", "a.ts:2: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(true);
    violations("a.ts:1: x", "a.ts:2: x", "a.ts:3: x");
    const r = await runStaticGuardrails(dir, [], list);
    expect(r.ok).toBe(false);
    expect(r.failures[0]?.detail).toContain("a.ts: 3 now, 2 allowed");
  });
  it("fails a file that was not recorded", async () => {
    baseline({ "no-x": { count: 2, by_file: { "a.ts": 2 } } });
    violations("a.ts:1: x", "new.ts:5: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(false);
  });
  it("a drop passes, is reported, and ratchets the file down", async () => {
    baseline({ "no-x": { count: 3, initial: 3, by_file: { "a.ts": 2, "b.ts": 1 } } });
    violations("a.ts:1: x");
    const r = await runStaticGuardrails(dir, [], list);
    expect(r.ok && r.lowerable).toEqual(["no-x"]);
    expect(await ratchetBaselines(dir, list)).toEqual(["no-x"]);
    expect(read().rules["no-x"]).toMatchObject({ count: 1, initial: 3, by_file: { "a.ts": 1 } });
  });
  it("a rule that reaches zero is removed and becomes strict", async () => {
    baseline({ "no-x": { count: 1, by_file: { "a.ts": 1 } } });
    violations();
    await ratchetBaselines(dir, list);
    expect(read().rules).toEqual({});
    violations("a.ts:1: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(false);
  });
  it("never raises a baseline", async () => {
    baseline({ "no-x": { count: 1, by_file: { "a.ts": 1 } } });
    violations("a.ts:1: x", "a.ts:2: x");
    expect(await ratchetBaselines(dir, list)).toEqual([]);
    expect(read().rules["no-x"]?.count).toBe(1);
    await expect(recordBaseline(dir, list, ["no-x"], { lowerOnly: true })).rejects.toThrow(/more violations/);
  });
  it("a broken counter is a failure, not a pass", async () => {
    baseline({ "no-x": { count: 1, by_file: { "a.ts": 1 } } });
    const broken = { ...list, guardrails: [{ ...list.guardrails[0]!, count_command: "node -e \"process.exit(127)\"" } as never] };
    expect((await runStaticGuardrails(dir, [], broken)).ok).toBe(false);
  });
  it("rules without a baseline stay strict pass or fail", async () => {
    violations("a.ts:1: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(false);
    expect((await runStaticGuardrails(dir, [], strictList)).ok).toBe(false);
  });
  it("bsf baseline records today's counts per file", async () => {
    violations("a.ts:1: x", "b.ts:1: x", "b.ts:2: x");
    await recordBaseline(dir, list, ["no-x"], { now: new Date("2026-01-01T00:00:00Z") });
    expect(read().rules["no-x"]).toMatchObject({ count: 3, initial: 3, by_file: { "a.ts": 1, "b.ts": 2 } });
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(true);
  });
});

describe("older files", () => {
  it("reads {rules:{}} and a missing file as empty", () => {
    expect(parseBaselines('{"rules":{}}').rules).toEqual({});
    expect(parseBaselines(null).rules).toEqual({});
  });
  it("a rule with only a total is held to the total", async () => {
    baseline({ "no-x": { count: 2 } });
    violations("a.ts:1: x", "b.ts:1: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(true);
    violations("a.ts:1: x", "b.ts:1: x", "c.ts:1: x");
    expect((await runStaticGuardrails(dir, [], list)).ok).toBe(false);
  });
  it("a retired rule is strict", () => {
    expect(judgeCounts({ count: 0 }, { "a.ts": 1 }).ok).toBe(false);
  });
});

describe("policy protection", () => {
  const policy = {
    paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], protected: [".github/**"] },
    pipelines: {
      product_work: { may_change: ["code", "tests"] }, gardening: { may_change: ["code", "tests"] },
      hardening: { may_change: ["code", "tests", "guardrails:tighten"] }, definition: { may_change: ["definition", "guardrails", "code", "tests"] },
      conflict: { may_change: ["code", "tests"] },
    },
  } as unknown as PolicyConfig;
  const before = JSON.stringify({ rules: { r: { count: 3, by_file: { "a.ts": 2, "b.ts": 1 } } } });
  const lower = JSON.stringify({ rules: { r: { count: 2, by_file: { "a.ts": 2 } } } });
  const raise = JSON.stringify({ rules: { r: { count: 4, by_file: { "a.ts": 3, "b.ts": 1 } } } });
  const newFile = JSON.stringify({ rules: { r: { count: 3, by_file: { "a.ts": 2, "c.ts": 1 } } } });
  const added = JSON.stringify({ rules: { r: { count: 3, by_file: { "a.ts": 2, "b.ts": 1 } }, s: { count: 1, by_file: { "z.ts": 1 } } } });

  it("classifies the move", () => {
    expect(classifyBaselineChange(before, lower)).toBe("lowering");
    expect(classifyBaselineChange(before, "{\"rules\":{}}")).toBe("lowering");
    expect(classifyBaselineChange(before, raise)).toBe("raising");
    expect(classifyBaselineChange(before, newFile)).toBe("raising");
    expect(classifyBaselineChange(before, added)).toBe("adding");
    expect(classifyBaselineChange(before, "not json")).toBe("raising");
  });
  const run = (pipe: "product_work" | "hardening" | "definition", move: ReturnType<typeof classifyBaselineChange> | undefined) =>
    checkDiffPolicy([BASELINES_PATH], pipe, policy, move ? new Map([[BASELINES_PATH, move]]) : undefined).ok;
  it("any work may lower, nobody else's work may add or raise", () => {
    expect(run("product_work", "lowering")).toBe(true);
    expect(run("product_work", "adding")).toBe(false);
    expect(run("product_work", "raising")).toBe(false);
    expect(run("product_work", undefined)).toBe(false);
  });
  it("hardening may add a rule's old violations but not raise", () => {
    expect(run("hardening", "adding")).toBe(true);
    expect(run("hardening", "raising")).toBe(false);
  });
  it("the definition path may raise", () => {
    expect(run("definition", "raising")).toBe(true);
  });
});
