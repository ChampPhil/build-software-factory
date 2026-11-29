/**
 * Tests that factory-recompile does nothing, and fails nothing, when the
 * recompiler App is not set up.
 *
 * The live setup merged its PR, and factory-recompile then failed on main:
 * one step called `bsf` with no `if:`, while the step that puts `bsf` on PATH
 * only runs when the App is present. Without the App the job is meant to say
 * so and stop, and a failing run on every merge that touches
 * research-domains.txt (which setup's own PR does) reads as a broken factory.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** One step of a job, as far as these tests look. */
interface Step {
  readonly name?: string;
  readonly id?: string;
  readonly if?: string;
  readonly run?: string;
  readonly uses?: string;
}

describe("factory-recompile without the recompiler App", () => {
  const doc = parseYaml(readFileSync(join(ROOT, "templates/workflows/factory-recompile.yml"), "utf8")) as {
    jobs: { recompile: { steps: Step[] } };
  };
  const steps = doc.jobs.recompile.steps;
  const gateAt = steps.findIndex((s) => s.id === "app");

  it("has the step that says whether the App is present, first", () => {
    expect(gateAt).toBe(0);
  });

  it("runs nothing after that step unless the App is present", () => {
    const ungated = steps.slice(gateAt + 1).filter((s) => !(s.if ?? "").includes("steps.app.outputs.present"));
    expect(ungated.map((s) => s.name ?? s.uses ?? s.run)).toEqual([]);
  });

  it("calls bsf only in a step that is gated, since bsf is on PATH only then", () => {
    const callers = steps.filter((s) => /(^|\s)bsf\s/.test(s.run ?? ""));
    expect(callers.length).toBeGreaterThan(0);
    for (const s of callers) expect(s.if ?? "").toContain("steps.app.outputs.present");
  });
});
