import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import { validate } from "../src/lib/schema.js";
import { verifyRule, SemgrepRunner, type RulePack, type ToolRunner } from "../src/commands/rulepack.js";

/**
 * The nine packs added after the first eight (FeedbackV3Implementation 14.1
 * item 6). None of their linters is installed where they were written, so
 * each declares `verification: documented_not_run` and says UNVERIFIED in its
 * header; phase 3 runs every rule's two examples before installing a rule.
 * The Semgrep rules are run here whenever semgrep is present.
 */

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "rules")) && existsSync(join(dir, "runner"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}
const RULES = join(repoRoot(), "rules");

const NEW = {
  php: ".php", kotlin: ".kt", swift: ".swift", c: ".c", cpp: ".cpp",
  scala: ".scala", elixir: ".ex", dart: ".dart", shell: ".sh",
} as const;

function load(name: string): RulePack & { extensions?: string[]; verification?: string } {
  return parseYaml(readFileSync(join(RULES, `${name}.yaml`), "utf8")) as never;
}

function haveSemgrep(): boolean {
  try {
    execFileSync("semgrep", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

describe("the added language packs", () => {
  for (const [name, ext] of Object.entries(NEW)) {
    describe(name, () => {
      const pack = load(name);

      it("validates against the rulepack schema", () => {
        const res = validate("rulepack", pack);
        if (!res.ok) throw new Error(JSON.stringify(res.errors, null, 2));
        expect(res.ok).toBe(true);
      });

      it("names its language and extensions", () => {
        expect(pack.language).toBe(name);
        expect(pack.extensions).toContain(ext);
      });

      it("has a handful of rules, each on a tool the pack declares", () => {
        expect(pack.rules.length).toBeGreaterThanOrEqual(3);
        const ids = new Set(pack.tools.map((t) => t.id));
        for (const r of pack.rules) expect(ids, `${r.id} names ${r.tool}`).toContain(r.tool);
        expect(new Set(pack.rules.map((r) => r.id)).size).toBe(pack.rules.length);
      });

      it("every rule has a concern, and a violating and a clean example that differ", () => {
        for (const r of pack.rules) {
          expect(r.concern.length, r.id).toBeGreaterThan(40);
          expect(r.bad.trim(), r.id).not.toBe("");
          expect(r.good.trim(), r.id).not.toBe("");
          expect(r.bad.trim(), r.id).not.toBe(r.good.trim());
        }
      });

      it("declares a linter with its baseline named, and a formatter", () => {
        const kinds = new Set(pack.tools.map((t) => t.kind));
        expect(kinds).toContain("linter");
        expect(kinds).toContain("formatter");
        for (const l of pack.tools.filter((t) => t.kind === "linter")) expect(l).toHaveProperty("native_baseline");
        expect(pack.tools.map((t) => String(t.kind))).not.toContain("secrets");
      });

      it("says it was not run, in the field and in the file", () => {
        expect(pack.verification).toBe("documented_not_run");
        expect(readFileSync(join(RULES, `${name}.yaml`), "utf8")).toContain("UNVERIFIED");
      });

      it("stores every semgrep rule whole", () => {
        for (const rule of pack.rules.filter((r) => r.tool === "semgrep")) {
          const body = rule.config["semgrep"] as Record<string, unknown>;
          for (const k of ["id", "languages", "severity", "message"]) expect(body[k], `${rule.id}.${k}`).toBeDefined();
          expect(body["id"]).toBe(rule.id);
          expect(body["languages"]).toEqual([name === "shell" ? "bash" : name]);
        }
      });
    });
  }

  it.skipIf(!haveSemgrep())("semgrep rules fail on bad and pass on good", async () => {
    for (const name of Object.keys(NEW)) {
      const runner: ToolRunner = new SemgrepRunner(name);
      for (const rule of load(name).rules.filter((r) => r.tool === "semgrep")) {
        const verdict = await verifyRule(rule, runner);
        if (!verdict.ok) throw new Error(`${name}/${rule.id}: ${verdict.reason}\n${verdict.detail}`);
      }
    }
  }, 300_000);
});
