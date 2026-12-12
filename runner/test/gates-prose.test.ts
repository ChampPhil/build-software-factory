import { describe, it, expect } from "vitest";
import type { Complete } from "../src/commands/chief-of-staff.js";
import type { Guardrail, GuardrailList } from "../src/lib/guardrails.js";
import { selectProse, anyProseApplies, runProseGate, summarizeProse, type ProseAI } from "../src/commands/gates-prose.js";

const rule: Guardrail = {
  id: "server-checks", kind: "prose", title: "Check input on the server", rule: "Server code rejects bad input.",
  scope: ["src/**"], why: "Clients can lie.", origin: "setup", status: "active", bad: "trust the form", good: "check the input",
};
const otherScope: Guardrail = { ...rule, id: "docs-plain", title: "Docs stay plain", scope: ["docs/**"] };
const proposed: Guardrail = { ...rule, id: "not-yet", status: "proposed" };
const list: GuardrailList = { schema: "guardrails/1", guardrails: [rule, otherScope, proposed] };

const files: Record<string, string> = { "src/a.ts": "line one\nsave(form)\n", "src/b.ts": "all fine\n" };
const read = (p: string): string | null => files[p] ?? null;

/** A model that always answers the same way, and counts what it was asked. */
function fixed(text: string): { complete: Complete; calls: string[] } {
  const calls: string[] = [];
  return { calls, complete: async (_s, u) => { calls.push(u); return { text, tokensIn: 10, tokensOut: 10 }; } };
}

const ai = (flagText: string, confirmText: string): ProseAI => ({
  flag: fixed(flagText).complete, confirm: fixed(confirmText).complete, flagModel: "claude-haiku-5-5", confirmModel: "claude-sonnet-5-5", allowanceUsd: 10, read,
});

describe("selectProse", () => {
  it("picks only the changed files an active rule covers, each with the rules that cover it", () => {
    const picked = selectProse(list, ["src/a.ts", "docs/readme.md", "other/x.ts", "package-lock.json"]);
    expect(picked).toEqual([
      { path: "src/a.ts", rules: [rule] },
      { path: "docs/readme.md", rules: [otherScope] },
    ]);
  });

  it("ignores a rule that is only proposed, not active", () => {
    const onlyProposed: GuardrailList = { schema: "guardrails/1", guardrails: [proposed] };
    expect(selectProse(onlyProposed, ["src/a.ts"])).toEqual([]);
  });

  it("skips build output and lockfiles even when a rule's scope would otherwise match", () => {
    const wide: Guardrail = { ...rule, scope: ["**/*"] };
    const wideList: GuardrailList = { schema: "guardrails/1", guardrails: [wide] };
    const picked = selectProse(wideList, ["src/a.ts", "package-lock.json", "dist/bundle.js"]);
    expect(picked.map((p) => p.path)).toEqual(["src/a.ts"]);
  });
});

describe("anyProseApplies", () => {
  it("is false when nothing changed is covered", () => {
    expect(anyProseApplies(list, ["other/x.ts"])).toBe(false);
  });
  it("is true once at least one changed file is covered", () => {
    expect(anyProseApplies(list, ["other/x.ts", "src/a.ts"])).toBe(true);
  });
});

describe("runProseGate", () => {
  it("is neutral with nothing to say when no rule covers what changed", async () => {
    const r = await runProseGate({ root: "/x", list, changedFiles: ["other/x.ts"], ai: ai("{}", "NO") });
    expect(r.conclusion).toBe("neutral");
    expect(r.findings).toEqual([]);
    expect(r.unread).toBe(0);
    expect(r.summary).toMatch(/none of the/);
  });

  it("is neutral, by name, when the repo has no written rules at all", async () => {
    const empty: GuardrailList = { schema: "guardrails/1", guardrails: [] };
    const r = await runProseGate({ root: "/x", list: empty, changedFiles: ["src/a.ts"], ai: ai("{}", "NO") });
    expect(r.summary).toMatch(/no written rules yet/);
  });

  it("succeeds when every covered file is read and keeps its rules", async () => {
    const r = await runProseGate({ root: "/x", list, changedFiles: ["src/b.ts"], ai: ai('{"flags":[]}', "NO") });
    expect(r.conclusion).toBe("success");
    expect(r.findings).toEqual([]);
    expect(r.summary).toMatch(/kept every rule/);
  });

  it("fails the gate when a written rule is broken, naming the file, line and rule", async () => {
    const flagText = '{"flags":[{"rule":"server-checks","line":2,"why":"saves the form unchecked"}]}';
    const r = await runProseGate({ root: "/x", list, changedFiles: ["src/a.ts"], ai: ai(flagText, "YES: it saves without checking.") });
    expect(r.conclusion).toBe("failure");
    expect(r.findings).toEqual([{ rule: "server-checks", path: "src/a.ts", line: 2, why: "it saves without checking." }]);
    expect(r.summary).toMatch(/src\/a\.ts:2/);
    expect(r.summary).toMatch(/A written rule was broken/);
  });

  it("fails, not passes, a file the rules cover that it could not finish reading", async () => {
    const down: Complete = async () => ({ text: "", tokensIn: 0, tokensOut: 0, error: "the model API answered HTTP 529" });
    const r = await runProseGate({ root: "/x", list, changedFiles: ["src/a.ts"], ai: { ...ai("", ""), flag: down, confirm: down } });
    expect(r.conclusion).toBe("failure");
    expect(r.unread).toBeGreaterThan(0);
    expect(r.summary).toMatch(/could not be read against the written rules/);
  });
});

describe("summarizeProse", () => {
  it("says plainly when there are no rules yet, distinct from no rule applying", () => {
    expect(summarizeProse(null, 0)).toMatch(/no written rules yet/);
    expect(summarizeProse(null, 3)).toMatch(/none of the 3 written rule/);
  });
});
