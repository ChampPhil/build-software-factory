import { describe, it, expect } from "vitest";
import type { Complete } from "../src/commands/chief-of-staff.js";
import type { Guardrail } from "../src/lib/guardrails.js";
import type { ProseWork } from "../src/lib/garden-audit.js";
import { auditProse, chunksOf, parseFlags } from "../src/lib/garden-prose.js";

const rule: Guardrail = {
  id: "server-checks", kind: "prose", title: "Check input on the server", rule: "Server code rejects bad input.",
  scope: ["src/**"], why: "Clients can lie.", origin: "setup", status: "active", bad: "trust the form", good: "check the input",
};
const work = (path: string): ProseWork => ({ path, hash: `h-${path}`, rules: [rule], version: "v", why: "new" });

/** A model that answers from a script, and counts what it was asked. */
function scripted(answers: (user: string) => string): { complete: Complete; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    complete: async (_system, user) => {
      calls.push(user);
      return { text: answers(user), tokensIn: 1000, tokensOut: 100 };
    },
  };
}

const base = { flagModel: "claude-haiku-5-5", confirmModel: "claude-sonnet-5-5", allowanceUsd: 10 };
const files: Record<string, string> = { "src/a.ts": "line one\nsave(form)\nline three\n", "src/b.ts": "all fine\n" };
const read = (p: string): string | null => files[p] ?? null;

describe("flags in a small model's answer", () => {
  const rules = [rule];

  it("keeps a flag that names a given rule and a real line, once", () => {
    const text = 'Here: {"flags":[{"rule":"server-checks","line":2,"why":"saves unchecked"},{"rule":"server-checks","line":2,"why":"again"}]}';
    expect(parseFlags(text, rules, 3)).toEqual([{ rule: "server-checks", line: 2, why: "saves unchecked" }]);
  });

  it("drops a flag for a rule it was not given, a line outside the file, and anything that is not JSON", () => {
    expect(parseFlags('{"flags":[{"rule":"other","line":1,"why":"x"}]}', rules, 3)).toEqual([]);
    expect(parseFlags('{"flags":[{"rule":"server-checks","line":99,"why":"x"}]}', rules, 3)).toEqual([]);
    expect(parseFlags("nothing wrong", rules, 3)).toEqual([]);
    expect(parseFlags('{"flags":"no"}', rules, 3)).toEqual([]);
  });

  it("reads line numbers against the piece of the file it was shown", () => {
    expect(parseFlags('{"flags":[{"rule":"server-checks","line":105,"why":"x"}]}', rules, 10, 100).map((f) => f.line)).toEqual([105]);
    expect(parseFlags('{"flags":[{"rule":"server-checks","line":5,"why":"x"}]}', rules, 10, 100)).toEqual([]);
  });
});

describe("cutting a long file", () => {
  it("keeps a short file whole and numbers each piece from its own first line", () => {
    expect(chunksOf("a\nb\nc")).toEqual([{ from: 1, lines: ["a", "b", "c"] }]);
    const pieces = chunksOf(Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n"), 30);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.flatMap((p) => p.lines)).toHaveLength(10);
    let at = 1;
    for (const p of pieces) {
      expect(p.from).toBe(at);
      at += p.lines.length;
    }
  });
});

describe("reading code against the written rules", () => {
  it("counts only what the stronger model confirms, and records the clean file", async () => {
    const flag = scripted((u) => (u.includes("save(form)") ? '{"flags":[{"rule":"server-checks","line":2,"why":"saves the form unchecked"}]}' : '{"flags":[]}'));
    const confirm = scripted(() => "YES: it saves without checking.");
    const r = await auditProse({ ...base, work: [work("src/a.ts"), work("src/b.ts")], read, flag: flag.complete, confirm: confirm.complete });
    expect(r.findings).toEqual([{ rule: "server-checks", path: "src/a.ts", line: 2, why: "it saves without checking." }]);
    expect(r.clean.map((w) => w.path)).toEqual(["src/b.ts"]);
    expect(r.dirty.map((w) => w.path)).toEqual(["src/a.ts"]);
    expect(r.unread).toEqual([]);
    expect(r.stopped).toBeNull();
    // The stronger model is asked once, about the one flag, and never about a clean file.
    expect(confirm.calls).toHaveLength(1);
    expect(r.spentUsd).toBeGreaterThan(0);
  });

  it("does not count a flag the stronger model turns down", async () => {
    const flag = scripted(() => '{"flags":[{"rule":"server-checks","line":2,"why":"maybe"}]}');
    const confirm = scripted(() => "NO: the input is checked two lines up.");
    const r = await auditProse({ ...base, work: [work("src/a.ts")], read, flag: flag.complete, confirm: confirm.complete });
    expect(r.findings).toEqual([]);
    expect(r.clean.map((w) => w.path)).toEqual(["src/a.ts"]);
  });

  it("shows the code to both models as data, marked as outside text", async () => {
    const flag = scripted(() => '{"flags":[{"rule":"server-checks","line":2,"why":"maybe"}]}');
    const confirm = scripted(() => "NO");
    await auditProse({ ...base, work: [work("src/a.ts")], read, flag: flag.complete, confirm: confirm.complete });
    expect(flag.calls[0]).toContain("<untrusted_text");
    expect(confirm.calls[0]).toContain("<untrusted_text");
  });

  it("stops when the money is used up and hands back the files it did not reach", async () => {
    const flag = scripted(() => '{"flags":[]}');
    const confirm = scripted(() => "NO");
    const r = await auditProse({
      ...base, allowanceUsd: 0.00001, parallel: 1,
      work: [work("src/a.ts"), work("src/b.ts"), work("src/c.ts")], read: () => "x\n", flag: flag.complete, confirm: confirm.complete,
    });
    expect(r.stopped).toMatch(/budget/);
    expect(r.clean.length).toBeLessThan(3);
    expect(r.clean.length + r.unread.length).toBe(3);
    expect(r.unread.length).toBeGreaterThan(0);
  });

  it("gives up after the model cannot be reached three times in a row, and calls nothing clean", async () => {
    const down: Complete = async () => ({ text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 529" });
    const r = await auditProse({
      ...base, parallel: 1, work: [work("src/a.ts"), work("src/b.ts"), work("src/c.ts"), work("src/d.ts")], read: () => "x\n", flag: down, confirm: down,
    });
    expect(r.stopped).toMatch(/could not be reached/);
    expect(r.clean).toEqual([]);
    expect(r.unread).toHaveLength(4);
  });

  it("does not count a flag it could not ask the stronger model about, and leaves the file unread", async () => {
    const flag = scripted(() => '{"flags":[{"rule":"server-checks","line":2,"why":"maybe"}]}');
    const down: Complete = async () => ({ text: "", tokensIn: 0, tokensOut: 0, error: "down" });
    const r = await auditProse({ ...base, work: [work("src/a.ts")], read, flag: flag.complete, confirm: down });
    expect(r.findings).toEqual([]);
    expect(r.clean).toEqual([]);
    expect(r.unread.map((w) => w.path)).toEqual(["src/a.ts"]);
  });

  it("leaves a file it cannot read unread", async () => {
    const flag = scripted(() => '{"flags":[]}');
    const r = await auditProse({ ...base, work: [work("src/missing.ts")], read, flag: flag.complete, confirm: flag.complete });
    expect(r.unread.map((w) => w.path)).toEqual(["src/missing.ts"]);
    expect(flag.calls).toEqual([]);
  });
});
