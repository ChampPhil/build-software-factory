import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { specProblems } from "../src/commands/spec-gate.js";

const root = (() => {
  const d = mkdtempSync(join(tmpdir(), "bsf-spec-"));
  mkdirSync(join(d, "lib"));
  writeFileSync(join(d, "lib/invoices.ts"), "a\nb\nc\n");
  return d;
})();
const base = { root, protectedPaths: [".github/workflows/**", ".github/reviews/**"] };
const research = [{ claim: "x", source: "lib/invoices.ts" }];

describe("a conflict between the repo's rules and the factory's limits is raised up front (F4)", () => {
  it("accepts a plan that opens with a CONFLICT paragraph naming the file", () => {
    const plan =
      "CONFLICT: CONTRIBUTING.md (Reviews) requires .github/reviews/<change>.md, and .github/reviews/** is a protected path.\n\nExport adds a CSV button.";
    expect(specProblems({ ...base, spec: { plan, files: ["lib/invoices.ts"], research } })).toEqual([]);
  });
  it("rejects a conflict buried after the plan as a footnote", () => {
    const plan = "Export adds a CSV button.\n\nCONFLICT: .github/reviews/x.md is required but protected.";
    expect(specProblems({ ...base, spec: { plan, research } }).join()).toContain("footnote");
  });
  it("rejects a conflict note that names no file", () => {
    const plan = "CONFLICT: the rules ask for something we may not do.\n\nBody.";
    expect(specProblems({ ...base, spec: { plan, research } }).join()).toContain("does not name the file");
  });
  it("tells a plan that lists a protected path how to raise it", () => {
    const spec = { files: [".github/reviews/x.md"], research };
    expect(specProblems({ ...base, spec }).join()).toContain("CONFLICT:");
  });
  it("ignores plans with no conflict", () => {
    expect(specProblems({ ...base, spec: { plan: "Adds a button.", research } })).toEqual([]);
  });
});

describe("the spec prompt reads the repo's own rules and raises conflicts first (F4)", () => {
  // Where rules live is found by code (repo-prose.md lists them); a conflict
  // buried as a footnote is refused by specProblems above.
  it("reads the rules the factory found and opens with the CONFLICT note", () => {
    const t = readFileSync(resolve(__dirname, "../../templates/workflows/factory-role-spec.md"), "utf8");
    for (const w of ["repo-prose.md", "wiki", "CONFLICT:", "first paragraph"]) {
      expect(t).toContain(w);
    }
  });
});
