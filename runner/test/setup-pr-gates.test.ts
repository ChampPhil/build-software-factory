/**
 * Tests that the factory's own gates never ask the setup pull request for
 * what only a later change can supply.
 *
 * The live setup PR failed its own checks three ways: the coverage floor was
 * still 0 (nothing set it), diff coverage judged the standard rules' lint
 * fixes as new untested behaviour, and agent verification was planned for a
 * change that has no work item and no spec. Each is a catch-22: the gate
 * demands, of the change that installs the baseline, something the baseline
 * would later supply.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SETUP_PR_CHECKS, isSetupChange, planGates, queuedPullNumber, zeroFloorWithTests } from "../src/commands/gates.js";
import { runCoverageGate } from "../src/commands/gates-run.js";
import { coverageAfterSetup } from "../src/commands/setup-pr.js";

/** The repository root, two folders above this test. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** A gate request with only the fields a test changes. */
function request(over: Partial<Parameters<typeof planGates>[0]>): Parameters<typeof planGates>[0] {
  return {
    commit: "abc123",
    actor: "agent",
    labels: [],
    alreadyChecked: {},
    isUpdateFromMain: false,
    mainTouchesFeatureFolders: false,
    verifyLabel: "factory:verify",
    ...over,
  };
}

describe("which pull request is the setup pull request", () => {
  it("is the factory's App on a factory/setup- branch, and nobody else", () => {
    expect(isSetupChange("factory/setup-46204791744", true, 8)).toBe(true);
    // Anyone can name a branch factory/setup-...; only the App's counts.
    expect(isSetupChange("factory/setup-46204791744", false, 8)).toBe(false);
    expect(isSetupChange("factory/fix-login", true, 8)).toBe(false);
    expect(isSetupChange("feature/setup-thing", true, 8)).toBe(false);
  });

  it("is not the branch setup saves its own files on", () => {
    expect(isSetupChange("factory/setup-state", true, 0)).toBe(false);
  });

  it("is found on the native merge queue's temporary branch by its number", () => {
    expect(queuedPullNumber("gh-readonly-queue/main/pr-8-3bc05e193f9536b364619b3b57ef930ed4b3fc24")).toBe(8);
    expect(queuedPullNumber("refs/heads/gh-readonly-queue/main/pr-120-abcdef0")).toBe(120);
    expect(queuedPullNumber("factory/setup-1")).toBeNull();
    expect(queuedPullNumber("main")).toBeNull();
  });
});

describe("the gates the setup pull request gets", () => {
  it("are static, tests and coverage, with no agent verification", () => {
    const plan = planGates(request({ actor: "setup" }));
    expect(plan).toMatchObject({ static: true, tests: true, coverage: true, agentVerification: false });
    expect(plan.reasons.join(" ")).toMatch(/no spec/);
  });

  it("do not include agent verification even when the agent actor's would", () => {
    expect(planGates(request({ actor: "agent" })).agentVerification).toBe(true);
    expect(planGates(request({ actor: "setup" })).agentVerification).toBe(false);
  });

  it("do not repeat a gate already recorded on the commit", () => {
    const plan = planGates(request({ actor: "setup", alreadyChecked: { abc123: ["static", "verification"] } }));
    expect(plan).toMatchObject({ static: false, tests: false, coverage: false, agentVerification: false });
  });
});

describe("the coverage gate on the setup pull request", () => {
  /** A checkout whose report covers a file the PR changed not at all and another fully. */
  function checkout(): string {
    const dir = mkdtempSync(join(tmpdir(), "bsf-setup-cov-"));
    mkdirSync(join(dir, "coverage"), { recursive: true });
    writeFileSync(
      join(dir, "coverage/lcov.info"),
      "SF:lib/auth.ts\nDA:1,0\nLF:10\nLH:0\nend_of_record\nSF:lib/money.ts\nDA:1,1\nLF:10\nLH:10\nend_of_record\n",
    );
    return dir;
  }
  const floor = { schema: "coverage/1", high_pct: 50, floor_pct: 49, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 0, cap: 10 } } as const;
  const common = { current: floor, changedFiles: ["lib/auth.ts"], report: { path: "coverage/lcov.info", format: "lcov" }, repoHasTests: true } as const;

  it("holds a change to diff coverage when it is not setup", async () => {
    const result = await runCoverageGate({ root: checkout(), ...common });
    expect(result.conclusion).toBe("failure");
    expect(result.failures.join(" ")).toMatch(/diff coverage/);
  });

  it("holds setup to the floor it set and not to diff coverage on its lint fixes", async () => {
    const result = await runCoverageGate({ root: checkout(), ...common, pipeline: "setup" });
    expect(result.conclusion).toBe("success");
  });

  it("does not fail setup for a floor of 0 it could not measure, but still fails everyone after it", async () => {
    // The boot dropped coverage, so the PR carries floor 0 and no report.
    const zero = { ...floor, high_pct: 0, floor_pct: 0 };
    const bare = mkdtempSync(join(tmpdir(), "bsf-setup-zero-"));
    const setup = await runCoverageGate({ root: bare, current: zero, changedFiles: [], repoHasTests: true, pipeline: "setup" });
    expect(setup.conclusion).toBe("neutral");
    const later = await runCoverageGate({ root: bare, current: zero, changedFiles: [], repoHasTests: true });
    expect(later.conclusion).toBe("failure");
  });

  it("still fails setup when the total falls below the floor it set", async () => {
    const result = await runCoverageGate({ root: checkout(), ...common, current: { ...floor, floor_pct: 90 }, pipeline: "setup" });
    expect(result.conclusion).toBe("failure");
    expect(result.failures.join(" ")).toMatch(/below the floor/);
  });
});

describe("every check the factory reports on a pull request", () => {
  /** The files that name the checks the factory reports. */
  function sources(): readonly string[] {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|yml)$/.test(entry.name)) files.push(full);
      }
    };
    walk(join(ROOT, "runner/src"));
    walk(join(ROOT, "templates/workflows"));
    return files;
  }

  it("has a row saying what it asks of the setup pull request", () => {
    // A check's name is `factory/gate-...`, `factory/gates`, `factory/policy`
    // or `factory/pr-report`. A new gate named some other way would escape
    // this scan, which is why the row table also documents the rule.
    const named = new Set<string>();
    for (const file of sources()) {
      for (const m of readFileSync(file, "utf8").matchAll(/["' ](factory\/(?:gate-[a-z]+|gates|policy|pr-report))\b/g)) named.add(m[1] ?? "");
    }
    const missing = [...named].filter((name) => SETUP_PR_CHECKS[name] === undefined).sort();
    expect(missing, "add a row to SETUP_PR_CHECKS in gates.ts for each").toEqual([]);
    // The scan has to be finding the checks, or the test proves nothing.
    expect([...named].sort()).toEqual(expect.arrayContaining(["factory/gate-coverage", "factory/gate-static", "factory/gate-tests", "factory/gates", "factory/policy", "factory/pr-report"]));
  });

  it("has no row for a check that no longer exists", () => {
    // The table names every check itself, so look for uses in other files.
    const used = Object.keys(SETUP_PR_CHECKS).filter((name) =>
      sources().some((f) => !f.endsWith(join("commands", "gates.ts")) && readFileSync(f, "utf8").includes(name)),
    );
    expect(used.sort()).toEqual(Object.keys(SETUP_PR_CHECKS).sort());
  });
});

describe("the floor the setup pull request carries", () => {
  it("is never the 0 the zero-floor check refuses for a repo with tests", () => {
    const installed = { schema: "coverage/1", high_pct: 0, floor_pct: 0, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 0, cap: 10 } };
    const next = coverageAfterSetup(installed, 29.8) as { floor_pct: number };
    expect(zeroFloorWithTests(installed.floor_pct, true)).not.toBeNull();
    expect(zeroFloorWithTests(next.floor_pct, true)).toBeNull();
  });
});
