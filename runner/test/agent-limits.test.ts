import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { limitsFooter, limitsNote, limitsPath, readLimits, runsInAgentFolder, writeLimits } from "../src/lib/agent-limits.js";

const at = "2026-12-11T00:00:00Z";
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bsf-lim-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("what an agent is told about its limit", () => {
  it("gets firmer as the allowance runs out, and is the same plain line for every role", () => {
    const early = limitsNote({ cap_usd: 3.53, spent_usd: 0.4, at });
    const mid = limitsNote({ cap_usd: 3.53, spent_usd: 2.4, at });
    const late = limitsNote({ cap_usd: 3.53, spent_usd: 3.2, at });
    expect(early).toContain("$0.40 spent of $3.53 (11% used)");
    expect(early).toContain("Plan the whole job to fit");
    expect(mid).toContain("68% used");
    expect(mid).toContain("leave out what is optional");
    expect(late).toContain("Almost out");
    expect(late).toContain("write your report now");
    for (const s of [early, mid, late]) expect(s).not.toMatch(/builder|verifier|hardener|briefer/i);
  });

  it("never says more than 100% used", () => {
    expect(limitsNote({ cap_usd: 1, spent_usd: 1.4, at })).toContain("100% used");
  });

  it("is written whole and read back, and a damaged file reads as nothing", () => {
    writeLimits({ cap_usd: 2, spent_usd: 0.5, at }, limitsPath(dir));
    expect(readLimits(limitsPath(dir))).toEqual({ cap_usd: 2, spent_usd: 0.5, at });
    writeFileSync(limitsPath(dir), "{not json");
    expect(readLimits(limitsPath(dir))).toBeNull();
    writeFileSync(limitsPath(dir), JSON.stringify({ cap_usd: 0, spent_usd: 0 }));
    expect(readLimits(limitsPath(dir))).toBeNull();
  });

  it("prints only for the copy of the program that sits in the agent's folder", () => {
    writeLimits({ cap_usd: 2, spent_usd: 0.5, at }, limitsPath(dir));
    expect(runsInAgentFolder(join(dir, "bin", "bsf.mjs"), dir)).toBe(true);
    expect(limitsFooter(join(dir, "bin", "bsf.mjs"), dir)).toContain("Your limit");
    expect(limitsFooter(join(tmpdir(), "elsewhere", "bsf.mjs"), dir)).toBeNull();
    expect(limitsFooter(undefined, dir)).toBeNull();
    expect(limitsFooter(join(`${dir}-other`, "bsf.mjs"), dir)).toBeNull();
  });

  it("prints nothing when there is no limits file", () => {
    expect(limitsFooter(join(dir, "bin", "bsf.mjs"), dir)).toBeNull();
  });
});
