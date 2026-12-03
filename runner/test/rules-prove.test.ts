import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { formatProofs, PROOFS_PATH, proveRules, runnerFor, writeProofs } from "../src/commands/rules-prove.js";
import type { RulePack } from "../src/commands/rulepack.js";

const pack: RulePack = {
  schema: "rulepack/1",
  language: "typescript",
  extensions: [".ts"],
  tools: [{ id: "eslint", kind: "linter" }, { id: "semgrep", kind: "linter" }, { id: "prettier", kind: "formatter" }],
  rules: [
    { id: "no-var", concern: "c", tool: "eslint", config: {}, bad: "BAD", good: "GOOD" },
    { id: "broken", concern: "c", tool: "eslint", config: {}, bad: "GOOD", good: "GOOD" },
    { id: "no-eval", concern: "c", tool: "semgrep", config: {}, bad: "BAD", good: "GOOD" },
  ],
};

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "bsf-prove-"));
  mkdirSync(join(root, ".factory", "rules"), { recursive: true });
  writeFileSync(join(root, ".factory", "rules", "typescript.yaml"), stringify(pack));
  return root;
}

// A runner that "violates" exactly when the example says BAD.
const fake = { violates: async (_r: unknown, src: string) => ({ violates: src.includes("BAD"), detail: src }) };

describe("bsf rules prove", () => {
  it("runs each rule on its own examples and names the one that does not catch its bad example", async () => {
    const root = repo();
    const p = await proveRules({ root, now: "t", runner: () => fake });
    expect(p.rules["typescript/no-var"]?.ok).toBe(true);
    expect(p.rules["typescript/broken"]).toMatchObject({ ok: false, reason: "accepted_the_bad_example", tool: "eslint" });
    expect(formatProofs(p)[0]).toBe("2 of 3 rule(s) proved on their own examples");
  });

  it("proves one tool at a time and keeps what was proved before", async () => {
    const root = repo();
    writeProofs(root, await proveRules({ root, now: "1", runner: () => fake }));
    const again = writeProofs(root, await proveRules({ root, tool: "semgrep", now: "2", runner: () => fake }));
    expect(Object.keys(again.rules).sort()).toEqual(["typescript/broken", "typescript/no-eval", "typescript/no-var"]);
    expect(JSON.parse(readFileSync(join(root, PROOFS_PATH), "utf8")).proved_at).toBe("2");
  });

  it("says which tools it has no runner for instead of calling their rules proved", async () => {
    const root = repo();
    const p = await proveRules({ root, runner: (_p, t) => (t.id === "semgrep" ? null : fake) });
    expect(p.unproved_tools).toEqual(["semgrep"]);
    expect(p.rules["typescript/no-eval"]).toBeUndefined();
    expect(runnerFor(root, pack, { id: "prettier", kind: "formatter" })).toBeNull();
  });
});
