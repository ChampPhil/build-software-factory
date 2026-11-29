/**
 * output-safe.test.ts — a setup brief must survive GitHub's secret hiding.
 *
 * Purpose:
 *     Live, the recipe writer started with no brief and failed. GitHub drops a
 *     whole job output when it contains any line of a secret the job can read.
 *     The saved env file had `#` lines, so any `#` in the brief (a markdown
 *     heading in a failure message) made GitHub drop it. These tests model
 *     that rule and prove the brief and the saved env text are safe from it.
 *
 * Key terms:
 *     - Hidden line: a trimmed non-empty line of the secret blob.
 *     - Dropped output: an output that contains a hidden line.
 *
 * Exports:
 *     None. Vitest loads the file.
 */

import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs helper, no declarations
import { cleanEnvBlob } from "../../skill/scripts/env-blob.mjs";
import { hiddenLines, safeBriefOutputs, scrubHidden } from "../src/commands/output-safe.js";

/**
 * The rule GitHub applies, as code.
 *
 * output: a job output.
 * blob: the secret.
 * Returns true when GitHub would drop the output.
 */
function githubDrops(output: string, blob: string): boolean {
  return hiddenLines(blob).some((line) => output.includes(line));
}

/** An env file the way a person writes one: dividers, a lone `#`, comments. */
const RAW_ENV = [
  "#",
  "# ---- Auth ----",
  "CLERK_SECRET_KEY=sk_test_synthetic_0001",
  "#",
  "",
  "DATABASE_URL=postgres://u:p@127.0.0.1:5432/app",
  "# NEXT_PUBLIC_FLAG=1",
  "",
].join("\n");

describe("cleanEnvBlob", () => {
  it("keeps only setting lines, so no comment line can hide text in a log", () => {
    const blob = cleanEnvBlob([RAW_ENV]);
    expect(blob).toBe("CLERK_SECRET_KEY=sk_test_synthetic_0001\nDATABASE_URL=postgres://u:p@127.0.0.1:5432/app\n");
    expect(githubDrops("## Failure\nsomething # else", blob)).toBe(false);
  });

  it("keeps a private key that spans lines, untouched", () => {
    const pem = 'PRIVATE_KEY="-----BEGIN KEY-----\nabc\n-----END KEY-----"\nOTHER=1\n';
    expect(cleanEnvBlob([pem])).toBe(pem);
  });

  it("joins several files in order and keeps export lines", () => {
    expect(cleanEnvBlob(["A=1\n", "# note\nexport B=2\n"])).toBe("A=1\nexport B=2\n");
  });

  it("returns nothing when no file has a setting", () => {
    expect(cleanEnvBlob(["# only a comment\n\n"])).toBe("");
  });
});

describe("safeBriefOutputs", () => {
  const brief = {
    focus: "recipe",
    last_failure: { step: "recipe", code: "shape", detail: "## What went wrong\n# Section\nthe seed was thinner" },
  };

  it("would be dropped by GitHub without the scrub, and is not with it", () => {
    expect(githubDrops(JSON.stringify(brief), RAW_ENV)).toBe(true);
    const out = safeBriefOutputs(brief, RAW_ENV);
    expect(out.scrubbed).toBe(true);
    expect(githubDrops(out.full, RAW_ENV)).toBe(false);
    expect(JSON.parse(out.full).focus).toBe("recipe");
    expect(JSON.parse(out.full).last_failure.detail).toContain("the seed was thinner");
  });

  it("leaves a brief alone when nothing in it matches", () => {
    const out = safeBriefOutputs(brief, "A=1\n");
    expect(out.scrubbed).toBe(false);
    expect(out.full).toBe(JSON.stringify(brief));
  });

  it("always writes a short brief of fixed words that carries the failure code", () => {
    const out = safeBriefOutputs(brief, RAW_ENV);
    const short = JSON.parse(out.short);
    expect(short.focus).toBe("recipe");
    expect(short.last_failure.code).toBe("shape");
    expect(githubDrops(out.short, RAW_ENV)).toBe(false);
  });

  it("falls back to the short brief when a hidden line cannot be removed", () => {
    // A secret line that is JSON punctuation cannot be taken out of JSON.
    const out = safeBriefOutputs({ focus: "journeys", last_failure: null }, "{\nA=1\n");
    expect(out.full).toBe(out.short);
  });

  it("removes a secret value that leaked into a failure message", () => {
    const blob = "TOKEN=abcdef1234567890\n";
    const out = safeBriefOutputs({ focus: "recipe", last_failure: { step: "boot", code: "x", detail: "saw TOKEN=abcdef1234567890 in the log" } }, blob);
    expect(out.full).not.toContain("abcdef1234567890");
  });
});

describe("scrubHidden", () => {
  it("cleans strings at any depth, including keys", () => {
    const out = scrubHidden({ "#": ["a # b", { c: "#" }] }, ["#"]) as Record<string, unknown>;
    expect(JSON.stringify(out)).not.toContain("#");
  });
});
