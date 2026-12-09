import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOCAL_SETUP_STEPS,
  SETUP_STATE_REL,
  detectResurrectedFiles,
  fingerprintBootError,
  loadLocalSetupState,
  runSetupComplete,
  runSetupConfirmEnv,
  runSetupLocalStatus,
  runSetupNext,
  runSetupRecordBoot,
} from "../src/commands/setup-state.js";
import { isSetupChange } from "../src/commands/gates.js";
import { labelProblems } from "../src/commands/mine-classify.js";
import { runPolicy, type PolicyContext } from "../src/commands/policy.js";
import { blockingFindings, staleLockFiles } from "../src/commands/audit.js";
import { dockerRunArgs, parseDotenv, tailOf, type SandboxManifest } from "../src/commands/sandbox.js";
import {
  localValuesLeft,
  repoTestCommands,
  startedPorts,
  thinnerTest,
  unusedSandboxKeysProblem,
} from "../src/commands/boot-checks.js";
import type { Policy, PullRequestFacts } from "../src/lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");

/**
 * Create a temporary workspace directory with an initialized `.git/info` folder.
 *
 * @param prefix - Prefix for the temporary folder name.
 * @returns Absolute path to the freshly created temp directory.
 */
function makeTempRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  return dir;
}

/**
 * Build a minimal `PolicyContext` fixture for testing solo-owner initial setup PR policy behavior.
 *
 * @param prOverrides - Partial fields overriding the default `PullRequestFacts`.
 * @returns Complete `PolicyContext` suitable for `runPolicy`.
 */
function soloSetupPolicyCtx(
  prOverrides: Partial<PullRequestFacts> = {},
  opts: { readonly omitSoloSetup?: boolean } = {},
): PolicyContext {
  const policy: Policy = {
    schema: "policy/1",
    trust: {
      associations: ["OWNER", "MEMBER", "COLLABORATOR"],
      accept_label: "factory:accept",
      harden_label: "factory:harden",
      integration_bots: ["linear[bot]"],
    },
    paths: {
      definition: [".factory/definition/**"],
      guardrails: [".factory/guardrails/**"],
      tests: ["**/*.test.*"],
      protected: [".github/workflows/**"],
      baselines: [".factory/guardrails/baselines.json"],
      coverage: [".factory/guardrails/coverage.json"],
    },
    pipelines: {
      product_work: { may_change: ["code", "tests"] },
      gardening: { may_change: ["code", "tests"] },
      hardening: { may_change: ["code", "tests", "guardrails:tighten"] },
      definition: { may_change: ["definition"], requires: "trusted_human_approval" },
    },
    tests: { declared_edits: "required" },
    runner_upgrades: { author: "dependabot[bot]", may_change: "runner_pin", requires: "trusted_human_approval" },
    weakening: {
      requires: "trusted_human_approval",
      detects: ["rule_removed"],
    },
  };
  const basePr: PullRequestFacts = {
    number: 1,
    head_sha: "abc1234",
    base_ref: "main",
    author: "solo-owner",
    author_association: "OWNER",
    from_fork: false,
    draft: false,
    labels: [],
    changed_files: [".factory/definition/factory.yaml", ".github/workflows/factory-gates.yml"],
    reviews: [],
    ...(opts.omitSoloSetup
      ? {}
      : {
          solo_setup_edit: {
            author_association: "OWNER",
            author_has_write: true,
            author_is_bot: false,
          },
        }),
  };
  const pr: PullRequestFacts = { ...basePr, ...prOverrides };
  return { policy, pr, appLogins: ["factory-bot[bot]"] };
}

describe("Canvas 1 — local setup CLI state machine & 2-strike circuit breaker", () => {
  it("walks every step in strict order, enforces env_review hard gate, excludes state from git, and cleans up on completion", () => {
    const dir = makeTempRepo("bsf-state-");
    try {
      const first = runSetupNext(dir, "2026-11-30T00:00:00Z");
      expect(first.code).toBe(0);
      expect(first.lines[0]).toContain(`SETUP STEP 1/${LOCAL_SETUP_STEPS.length}: preflight`);
      expect(existsSync(join(dir, SETUP_STATE_REL))).toBe(true);
      expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8")).toContain(SETUP_STATE_REL);

      // Out-of-order completion must be rejected.
      const outOfOrder = runSetupComplete(dir, "bootstrap_pr");
      expect(outOfOrder.code).toBe(1);
      expect(outOfOrder.lines.join("\n")).toContain("out of order");

      expect(runSetupComplete(dir, "preflight").code).toBe(0);
      expect(runSetupComplete(dir, "user_choices", { autoMerge: "on", localHook: "off" }).code).toBe(0);
      expect(runSetupComplete(dir, "anthropic_key").code).toBe(0);
      expect(runSetupComplete(dir, "github_app").code).toBe(0);

      // `env_review` hard gate cannot be bypassed via plain `complete`.
      const blockedEnv = runSetupComplete(dir, "env_review");
      expect(blockedEnv.code).toBe(1);
      expect(blockedEnv.lines.join("\n")).toContain("confirm-env");

      const confirmed = runSetupConfirmEnv(dir, "confirmed 12 keys");
      expect(confirmed.code).toBe(0);
      expect(loadLocalSetupState(dir).envConfirmed).toBe(true);

      expect(runSetupComplete(dir, "assess").code).toBe(0);
      expect(runSetupComplete(dir, "bootstrap_pr").code).toBe(0);
      expect(runSetupRecordBoot(dir, { stage: 1, status: "pass", runId: "999" }).code).toBe(0);
      expect(runSetupComplete(dir, "sandbox_boot_stage2").code).toBe(0);
      // The guardrail work comes after the private copy boots, and before the factory is switched on.
      const skipped = runSetupComplete(dir, "comply_prose");
      expect(skipped.code).toBe(1);
      expect(skipped.lines.join("\n")).toContain("guardrails_static");
      for (const step of [
        "guardrails_static", "guardrails_formal", "guardrails_runtime", "guardrails_prose", "compliance_estimate",
        "comply_static_formal", "comply_prose", "comply_runtime", "record_audit",
      ] as const) {
        expect(runSetupComplete(dir, step).code).toBe(0);
      }
      expect(runSetupComplete(dir, "define_and_instrument").code).toBe(0);

      // The last gate says what to ask, not just "ask the user".
      const gate = runSetupNext(dir).lines.join("\n");
      expect(gate).toContain("HUMAN GATE: Ask the user exactly this");
      expect(gate).toMatch(/small test request/);

      const statusMid = runSetupLocalStatus(dir);
      expect(statusMid.lines[0]).toContain(`${LOCAL_SETUP_STEPS.length - 1}/${LOCAL_SETUP_STEPS.length}`);

      const final = runSetupComplete(dir, "switch_on_and_smoke");
      expect(final.code).toBe(0);
      expect(final.lines.join("\n")).toContain("SETUP_COMPLETE");
      // Completion is durable: the installed factory's own files are not
      // "resurrected", and the next call does not start over.
      writeFileSync(join(dir, ".factory/env-decisions.json"), "{}");
      const again = runSetupNext(dir);
      expect(again.lines[0]).toBe("SETUP_COMPLETE");
      expect(again.lines.join("\n")).not.toContain("WARNING");
      expect(loadLocalSetupState(dir).completedAt).toBeDefined();
      expect(existsSync(join(dir, SETUP_STATE_REL))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("warns when pre-uninstall .factory/ files are resurrected out of order", () => {
    const dir = makeTempRepo("bsf-resurrect-");
    try {
      mkdirSync(join(dir, ".factory", "sandbox"), { recursive: true });
      writeFileSync(join(dir, ".factory", "env-decisions.json"), "{}");
      writeFileSync(join(dir, ".factory", "sandbox", "manifest.json"), "{}");
      const state = loadLocalSetupState(dir);
      const warnings = detectResurrectedFiles(dir, state);
      expect(warnings).toHaveLength(2);
      expect(warnings.join("\n")).toContain("env-decisions.json");
      expect(warnings.join("\n")).toContain("manifest.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trips the 2-strike identical-error circuit breaker and resets on a new error or pass", () => {
    const dir = makeTempRepo("bsf-cb-");
    try {
      for (const s of ["preflight", "user_choices", "anthropic_key", "github_app"] as const) {
        expect(runSetupComplete(dir, s).code).toBe(0);
      }
      expect(runSetupConfirmEnv(dir).code).toBe(0);
      expect(runSetupComplete(dir, "assess").code).toBe(0);
      expect(runSetupComplete(dir, "bootstrap_pr").code).toBe(0);

      // Two errors differing only in timestamp, SHA, and numeric run ID share the same fingerprint.
      const h1 = fingerprintBootError("2026-11-30T01:00:00Z Error at deadbeef1234 run 1234567: ECONNREFUSED 127.0.0.1:5432");
      const h2 = fingerprintBootError("2026-11-30T01:05:11Z Error at cafe98765432 run 7654321: ECONNREFUSED 127.0.0.1:5432");
      expect(h1).toBe(h2);

      const fail1 = runSetupRecordBoot(dir, {
        stage: 1,
        status: "fail",
        error: "2026-11-30T01:00:00Z ECONNREFUSED 127.0.0.1:5432",
      });
      expect(fail1.code).toBe(0);
      expect(loadLocalSetupState(dir).circuitBreakerTripped).toBe(false);

      const fail2 = runSetupRecordBoot(dir, {
        stage: 1,
        status: "fail",
        error: "2026-11-30T01:05:11Z ECONNREFUSED 127.0.0.1:5432",
      });
      expect(fail2.code).toBe(1);
      expect(fail2.lines.join("\n")).toContain("CIRCUIT BREAKER TRIGGERED");
      expect(loadLocalSetupState(dir).circuitBreakerTripped).toBe(true);

      // A genuinely different failure clears the circuit breaker back to strike 1.
      const fail3 = runSetupRecordBoot(dir, {
        stage: 1,
        status: "fail",
        error: "HTTP 500 on /api/health: missing REDIS_URL",
      });
      expect(fail3.code).toBe(0);
      expect(loadLocalSetupState(dir).circuitBreakerTripped).toBe(false);
      expect(loadLocalSetupState(dir).consecutiveSameError).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Canvas 2 — deep audit landmine fixes (F-01 through F-23)", () => {
  it("F-01 & F-04/F-05: factory-setup.yml has no push trigger and factory-setup-boot.yml uses claude-sonnet-5-5 + inputs.ref bin", () => {
    const setupYml = readFileSync(join(REPO, "templates/workflows/factory-setup.yml"), "utf8");
    expect(setupYml).toContain("workflow_dispatch:");
    expect(setupYml).not.toMatch(/^\s+push:/m);

    const bootYml = readFileSync(join(REPO, "templates/workflows/factory-setup-boot.yml"), "utf8");
    expect(bootYml).toContain("claude-sonnet-5-5");
    expect(bootYml).not.toContain("claude-sonnet-4-6");
    expect(bootYml).toContain(".factory/bin");
  });

  it("F-02: recognizes human-opened factory/setup PR as a setup change only before setup finishes", () => {
    expect(isSetupChange("factory/setup", false, 42, false)).toBe(true);
    expect(isSetupChange("factory/setup", false, 42, true)).toBe(false);
    expect(isSetupChange("factory/setup-20261130", true, 42, true)).toBe(true);
    expect(isSetupChange("feature/foo", false, 42, false)).toBe(false);
  });

  it("F-03: allows short (<12 char) quotes in mine-classify when the finding itself is short", () => {
    const pending = [
      {
        id: "fix:1",
        source: "fix_commit" as const,
        session: "commit:1234",
        at: "2026-11-30T00:00:00Z",
        text: "fix typo",
        files: ["a.ts"],
      },
    ];
    const problems = labelProblems(
      { labels: [{ id: "fix:1", class: "rule", quote: "fix typo", summary: "typo fix" }] },
      pending,
    );
    expect(problems).toEqual([]);
  });

  it("F-08: permits solo trusted owner's initial factory/setup PR without self-approval, but refuses forks, bots, or post-setup PRs", () => {
    const soloInitial = runPolicy(soloSetupPolicyCtx());
    expect(soloInitial.conclusion).toBe("success");
    expect(soloInitial.notes.join("\n")).toContain("Initial local-first setup PR authored by solo-owner");

    const afterSetup = runPolicy(soloSetupPolicyCtx({}, { omitSoloSetup: true }));
    expect(afterSetup.conclusion).toBe("failure");

    const fromFork = runPolicy(soloSetupPolicyCtx({ from_fork: true }));
    expect(fromFork.conclusion).toBe("failure");

    const byBot = runPolicy(
      soloSetupPolicyCtx({
        author: "factory-bot[bot]",
        solo_setup_edit: { author_association: "OWNER", author_has_write: true, author_is_bot: true },
      }),
    );
    expect(byBot.conclusion).toBe("failure");
  });

  it("F-10 & F-13: parseDotenv handles multi-line quoted PEM values + CRLF; tailOf keeps both head and tail", () => {
    const env = parseDotenv(
      'SINGLE=abc\r\nPEM="-----BEGIN KEY-----\r\nLINE1\r\nLINE2\r\n-----END KEY-----"\r\nAFTER=ok\r\n',
    );
    expect(env["SINGLE"]).toBe("abc");
    expect(env["PEM"]).toBe("-----BEGIN KEY-----\nLINE1\nLINE2\n-----END KEY-----");
    expect(env["AFTER"]).toBe("ok");

    const lines = Array.from({ length: 120 }, (_, i) => `line-${i + 1}`);
    const excerpt = tailOf(lines.join("\n"));
    expect(excerpt).toContain("line-1");
    expect(excerpt).toContain("line-25");
    expect(excerpt).toContain("line(s) omitted");
    expect(excerpt).toContain("line-120");
  });

  it("F-06 & F-07 & F-15: dockerRunArgs container_port/extra_ports, app_ports + kind=self loopback, env-decisions fake/ignore, thinnerTest --config, non-pytest pyproject", () => {
    const args = dockerRunArgs({
      name: "minio",
      image: "minio/minio:latest",
      port: 9000,
      container_port: 9001,
      extra_ports: [9009],
      env: {},
      why: "S3 emulator",
    });
    expect(args).toContain("127.0.0.1:9000:9001");
    expect(args).toContain("127.0.0.1:9009:9009");

    const ports = startedPorts({
      app_url: "http://127.0.0.1:3000",
      app_ports: [8000],
      services: [{ name: "s3", image: "x", port: 9000, extra_ports: [9001], env: {}, why: "S3" }],
    });
    expect(ports.has(3000)).toBe(true);
    expect(ports.has(8000)).toBe(true);
    expect(ports.has(9000)).toBe(true);
    expect(ports.has(9001)).toBe(true);

    // Explicit `kind: "self"` loopback URL is allowed even if its port isn't in `startedPorts`, while non-self still flags.
    const secret = {
      NEXT_PUBLIC_API_URL: "http://127.0.0.1:8000",
      OTHER_LOCAL_URL: "http://127.0.0.1:9999",
    };
    const left = localValuesLeft(secret, secret, new Set([3000]), new Set(["NEXT_PUBLIC_API_URL"]));
    expect(left).toEqual(["OTHER_LOCAL_URL"]);

    expect(thinnerTest(["vitest run"], "npx vitest run --config vitest.config.ts")).toBeNull();
    // The interpreter's -m names the runner; pytest's own -m/-k still narrow it.
    expect(thinnerTest(["pytest"], "python -m pytest")).toBeNull();
    expect(thinnerTest(["pytest"], "cd api && python3.12 -m pytest -q")).toBeNull();
    expect(thinnerTest(["pytest"], ".venv/bin/python -m pytest")).toBeNull();
    expect(thinnerTest(["pytest"], "python -m pytest -m 'not slow'")).toMatch(/thinner slice/);
    expect(thinnerTest(["pytest"], "python -m pytest -k invoices")).toMatch(/thinner slice/);

    // Non-pytest pyproject.toml should not demand pytest, and env-decisions fake/ignore should suppress unusedSandboxKeysProblem.
    const dir = makeTempRepo("bsf-bootchecks-");
    try {
      writeFileSync(join(dir, "pyproject.toml"), "[project]\nname = 'demo'\n");
      expect(repoTestCommands(dir)).toEqual([]);

      mkdirSync(join(dir, ".factory"), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "config.ts"), "export const a = process.env.OPT_OUT_KEY; export const b = process.env.FAKE_KEY;\n");
      writeFileSync(
        join(dir, ".factory", "env-decisions.json"),
        JSON.stringify({ fake: ["FAKE_KEY"], ignore: ["OPT_OUT_KEY"], replace: [], skipped_sign_in: [] }),
      );
      const manifest = {
        schema: "sandbox/1",
        tier: "run",
        commands: { install: "npm ci", build: null, migrate: null, seed: null, start: "npm start", test: null },
        app_url: "http://127.0.0.1:3000",
        services: [],
        dependencies: [],
        env: [],
        probed: { at: "2026-11-30T00:00:00Z", tier: "run", app_ok: true, services: {} },
      } as unknown as SandboxManifest;

      expect(
        unusedSandboxKeysProblem(manifest, dir, { OPT_OUT_KEY: "1", FAKE_KEY: "2" }),
      ).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("F-16: blockingFindings treats lock_file_stale and lock_file_missing as blocking and staleLockFiles scans factory-setup-walkthrough.md", async () => {
    const findings = blockingFindings([
      { kind: "lock_file_stale", detail: "stale" },
      { kind: "lock_file_missing", detail: "missing" },
      { kind: "gate_pending", detail: "still running" },
    ]);
    expect(findings.map((f) => f.kind)).toEqual(["lock_file_stale", "lock_file_missing"]);

    const dir = makeTempRepo("bsf-audit-");
    try {
      const wfDir = join(dir, ".github", "workflows");
      mkdirSync(wfDir, { recursive: true });
      writeFileSync(join(wfDir, "factory-setup-walkthrough.md"), "# walkthrough\n");
      const missing = await staleLockFiles(dir, ".github/workflows");
      expect(missing.some((f) => f.kind === "lock_file_missing" && f.detail.includes("factory-setup-walkthrough.md"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bsf audit run on a person's machine", () => {
  it("reports what only a merged, Actions-side commit can show under can't-check-locally, not as a failure", async () => {
    const { auditVerdict } = await import("../src/commands/audit.js");
    const findings = [
      { kind: "direct_push", detail: "d" },
      { kind: "gate_not_run", detail: "g" },
      { kind: "app_login_stale", detail: "a" },
      { kind: "lock_file_stale", detail: "l" },
    ] as const;
    const local = auditVerdict(findings, true);
    expect(local.blocking.map((f) => f.kind)).toEqual(["lock_file_stale"]);
    expect(local.cannotCheckLocally.map((f) => f.kind)).toEqual(["direct_push", "gate_not_run", "app_login_stale"]);
    expect(auditVerdict(findings, false).blocking).toHaveLength(4);
  });
});
