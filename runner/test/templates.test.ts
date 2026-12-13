import { execFileSync, spawnSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { execBitProblems } from "../src/commands/doctor.js";
import { assertValid, validate } from "../src/lib/schema.js";
import type { Policy } from "../src/lib/types.js";
import { promptOf } from "./helpers/role-text.js";

/**
 * The shipped defaults are validated here, so templates and schemas cannot
 * drift apart silently: a change to either that breaks the other fails a test
 * rather than a user's setup.
 */

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "templates")) && existsSync(join(dir, "schema"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}

// Ajv is CommonJS. createRequire is how an ESM test loads it without a
// bundler. The validator is built from the packed schema, not the source one.
const require = createRequire(import.meta.url);

/** The slice of Ajv this test calls. The full class is the CJS export. */
interface AjvLike {
  addSchema(schema: object, key: string): void;
  getSchema(key: string): ((data: unknown) => boolean) & { errors?: unknown } | undefined;
}

const ROOT = repoRoot();
const TEMPLATES = join(ROOT, "templates");
const WORKFLOWS = join(TEMPLATES, "workflows");

/** Every role with a workflow of its own. */
const ROLES = ["builder", "verifier", "briefer", "hardener", "scorer", "picture"] as const;

/**
 * The roles a factory configures: a model in factory.yaml, a role file, a
 * rubric. The conversation is not one of them — it shares triage's model and
 * writes nothing for a rubric to judge, so requiring an entry for it would
 * make every factory that predates it fail its own doctor.
 */
const CONFIGURED_ROLES = ROLES;

describe("default factory.yaml", () => {
  const doc = parseYaml(readFileSync(join(TEMPLATES, "definition/factory.yaml"), "utf8")) as unknown;

  it("validates against the factory schema", () => {
    const res = validate("factory", doc);
    if (!res.ok) throw new Error(JSON.stringify(res.errors, null, 2));
    expect(res.ok).toBe(true);
  });

  it("validates against the schema the skill's runner ships", () => {
    // Source schema and the copy in the skill can drift: the unit test above
    // reads schema/factory.json, and `bsf models` on a user's machine reads the
    // copy in skill/runner/schema (packed into runner.tgz at install; the
    // skill-package tests check that archive holds exactly these files).
    const ajvMod = require("ajv/dist/2020.js") as { default?: new (opts: object) => AjvLike } | (new (opts: object) => AjvLike);
    const Ajv2020 = typeof ajvMod === "function" ? ajvMod : ajvMod.default;
    if (Ajv2020 === undefined) throw new Error("ajv did not export a constructor");
    const formatsMod = require("ajv-formats") as { default?: (ajv: AjvLike) => void } | ((ajv: AjvLike) => void);
    const addFormats = typeof formatsMod === "function" ? formatsMod : formatsMod.default;
    if (addFormats === undefined) throw new Error("ajv-formats did not export a function");
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    const schemaDir = join(ROOT, "skill/runner/schema");
    for (const file of readdirSync(schemaDir)) {
      if (!file.endsWith(".json") || file === "SURFACE.json") continue;
      ajv.addSchema(JSON.parse(readFileSync(join(schemaDir, file), "utf8")) as object, file);
    }
    const check = ajv.getSchema("factory.json");
    if (check === undefined) throw new Error("skill/runner/schema/factory.json did not register");
    if (!check(doc)) throw new Error(JSON.stringify(check.errors, null, 2));
  });

  it("names a model for every role a factory configures", () => {
    const models = (doc as { models: Record<string, string> }).models;
    for (const r of CONFIGURED_ROLES) expect(models[r.replace("-", "_")], `no model for ${r}`).toBeTruthy();
  });

  it("starts with every auto-merge toggle off", () => {
    const p = (doc as { pipelines: Record<string, { auto_merge: boolean }> }).pipelines;
    expect(p["product_work"]?.auto_merge).toBe(false);
    expect(p["gardening"]?.auto_merge).toBe(false);
    expect(p["hardening"]?.auto_merge).toBe(false);
    expect(p["definition_change"]?.auto_merge).toBe(false);
    expect(p["conflict_fix"]?.auto_merge).toBe(false);
  });

  it("product work's hard-stop grace is over 100%, not a cut", () => {
    const pct = (doc as { budget: { product_work_hard_stop_pct: number } }).budget.product_work_hard_stop_pct;
    expect(pct).toBeGreaterThanOrEqual(100);
  });

  it("defaults to the stronger sandbox profile", () => {
    // docker-sudo-iptables runs AWF with host privileges, so it is opt-in at
    // setup for repos whose app needs a services: sidecar (spike §4a).
    expect((doc as { sandbox?: { agent_runtime?: string } }).sandbox?.agent_runtime).toBe("docker");
  });

  it("spends nothing on models for human PRs by default", () => {
    expect((doc as { human_prs: { gates: string } }).human_prs.gates).toBe("deterministic");
  });
});

describe("default policy.yaml", () => {
  const doc = parseYaml(readFileSync(join(TEMPLATES, "definition/policy.yaml"), "utf8")) as Policy;

  it("validates against the policy schema", () => {
    const res = validate("policy", doc);
    if (!res.ok) throw new Error(JSON.stringify(res.errors, null, 2));
    expect(res.ok).toBe(true);
  });

  it("protects the workflows and the dependabot config", () => {
    expect(doc.paths.protected).toContain(".github/workflows/**");
    expect(doc.paths.protected).toContain(".github/dependabot.yml");
  });

  it("protects the prompts the role workflows import, which steer the agents as the workflows do", () => {
    expect(doc.paths.protected).toContain(".github/bsf/**");
  });

  it("lets gardening and hardening tighten guardrails and protects the factory definition", () => {
    expect(doc.pipelines["product_work"]?.may_change).not.toContain("guardrails:tighten");
    expect(doc.pipelines["gardening"]?.may_change).toContain("guardrails:tighten");
    expect(doc.pipelines["hardening"]?.may_change).toContain("guardrails:tighten");
    expect(doc.pipelines["definition"]?.may_change).toContain("definition");
    expect(doc.pipelines["definition"]?.requires).toBe("trusted_human_approval");
  });

  it("detects all nine kinds of weakening", () => {
    expect(doc.weakening.detects).toHaveLength(9);
  });

  it("treats integration bots as untrusted", () => {
    expect(doc.trust.integration_bots).toContain("linear[bot]");
    expect(doc.trust.integration_bots).toContain("sentry-io[bot]");
  });

  it("never excludes .github/ from gh-aw's protected files, in any pipeline", () => {
    const exclude = doc.protected_files?.exclude ?? {};
    for (const [pipeline, list] of Object.entries(exclude)) {
      for (const entry of list) {
        expect(entry.startsWith(".github/"), `${pipeline} excludes ${entry}`).toBe(false);
      }
    }
  });

  it("excludes .factory/guardrails/ for hardening only, so its PRs are not auto-rejected", () => {
    const exclude = doc.protected_files?.exclude ?? {};
    expect(exclude["hardening"]).toContain(".factory/guardrails/");
    expect(exclude["product_work"] ?? []).toHaveLength(0);
    expect(exclude["gardening"] ?? []).toHaveLength(0);
  });
});

describe("default guardrail files", () => {
  it("baselines.json and coverage.json are valid and empty", () => {
    const read = (f: string): unknown => JSON.parse(readFileSync(join(TEMPLATES, "guardrails", f), "utf8"));
    assertValid("baselines", read("baselines.json"));
    assertValid("coverage", read("coverage.json"));
  });

  it("the coverage default makes diff coverage the main check", () => {
    const cov = JSON.parse(readFileSync(join(TEMPLATES, "guardrails/coverage.json"), "utf8")) as { diff_min_pct: number };
    expect(cov.diff_min_pct).toBe(80);
  });
});

describe("role workflows", () => {
  const frontmatter = (role: string): Record<string, unknown> => {
    const text = readFileSync(join(WORKFLOWS, `factory-role-${role}.md`), "utf8");
    const m = /^---\n([\s\S]*?)\n---/.exec(text);
    if (m?.[1] === undefined) throw new Error(`no frontmatter in ${role}`);
    return parseYaml(m[1]) as Record<string, unknown>;
  };

  it("there is one workflow per role", () => {
    // Plus the host-access variants, which are derived, not separate roles.
    const files = readdirSync(WORKFLOWS).filter((f) => f.startsWith("factory-role-") && !f.endsWith("-host.md") && !f.endsWith("-light.md"));
    expect(files).toHaveLength(ROLES.length);
    for (const r of ROLES) expect(files).toContain(`factory-role-${r}.md`);
  });

  for (const role of ROLES) {
    describe(role, () => {
      const fm = frontmatter(role);

      it("is a workflow_call reusable workflow, not a dispatched one", () => {
        // The spike's finding: as jobs, nothing polls and nothing is billed
        // while waiting, and transcript isolation becomes structural.
        const on = fm["on"] as Record<string, unknown>;
        expect(on).toHaveProperty("workflow_call");
        expect(on).not.toHaveProperty("workflow_dispatch");
      });

      it("mints safe-output tokens from the factory App, so its pushes start the gates", () => {
        expect(fm["github-app"]).toBeDefined();
      });

      it("runs the agent in AWF's read-only sandbox", () => {
        const sandbox = fm["sandbox"] as { agent?: { id?: string } } | undefined;
        expect(sandbox?.agent?.id).toBe("awf");
      });

      it("holds no write permission on the agent job", () => {
        const perms = fm["permissions"] as Record<string, string>;
        for (const [scope, level] of Object.entries(perms)) {
          expect(level, `${role} has ${scope}: ${level}`).toBe("read");
        }
      });

      it("reaches the model API and every common package ecosystem", () => {
        // Builder and verifier also load the repo's app. AWF rejects a
        // match-all domain, so they use this same ecosystem baseline.
        // Hosts that belong to one repo are the manifest's egress list,
        // passed in at runtime, not written into the template.
        const net = fm["network"] as { allowed?: string[]; "allowed-input"?: boolean } | undefined;
        if (role === "builder" || role === "verifier") {
          expect(net?.allowed).not.toContain("*");
          expect(net?.["allowed-input"]).toBeUndefined();
          for (const host of ["cdn.playwright.dev", "playwright.download.prss.microsoft.com"]) {
            expect(net?.allowed, host).toContain(host);
          }
          return;
        }
        expect(net?.allowed).toContain("api.anthropic.com");
        for (const eco of ["node", "python", "go", "rust", "ruby", "java", "dotnet"]) {
          expect(net?.allowed, eco).toContain(eco);
        }
      });

      it("stays within factory.yaml's step time budget, well under the 6-hour job limit", () => {
        const factory = parseYaml(readFileSync(join(TEMPLATES, "definition/factory.yaml"), "utf8")) as {
          limits: { step_time_budget_sec: number };
        };
        const minutes = fm["timeout-minutes"] as number;
        expect(minutes * 60).toBeLessThanOrEqual(factory.limits.step_time_budget_sec);
        expect(minutes).toBeLessThan(360);
      });
    });
  }

  it("only the builder and the hardener may open or push to a PR", () => {
    for (const role of ROLES) {
      const fm = frontmatter(role);
      const so = (fm["safe-outputs"] ?? {}) as Record<string, unknown>;
      const writes = "create-pull-request" in so || "push-to-pull-request-branch" in so;
      const expected = role === "builder" || role === "hardener";
      expect(writes, `${role} write access`).toBe(expected);
    }
  });

  it("every role that can write code passes a protected-files policy from its caller", () => {
    for (const role of ["builder", "hardener"] as const) {
      const fm = frontmatter(role);
      const so = fm["safe-outputs"] as Record<string, Record<string, unknown>>;
      const cpr = so["create-pull-request"]!;
      expect(cpr["protected-files"]).toBeDefined();
      expect(JSON.stringify(cpr["protected-files"])).toContain("protected_files_policy");
    }
  });

  it("every role runs threat detection on its safe outputs", () => {
    for (const role of ROLES) {
      const so = (frontmatter(role)["safe-outputs"] ?? {}) as Record<string, unknown>;
      expect(so["threat-detection"], `${role} has no threat detection`).toBeDefined();
    }
  });

  it("the verifier takes a commit, so its results are keyed by commit", () => {
    const on = frontmatter("verifier")["on"] as { workflow_call: { inputs: Record<string, unknown> } };
    expect(on.workflow_call.inputs["commit"]).toBeDefined();
  });

  it("no role declares workflow_call outputs, because gh-aw does not accept them", () => {
    // gh-aw's workflow_call takes inputs and secrets only. So roles cannot
    // return a value as a job output; they exchange results by uploading an
    // artifact under a deterministic name within the run, which the next
    // role's pre-agent-steps downloads.
    for (const role of ROLES) {
      const on = frontmatter(role)["on"] as { workflow_call: Record<string, unknown> };
      expect(Object.keys(on.workflow_call), `${role} declares outputs`).not.toContain("outputs");
    }
  });

  it("every role uploads its step report as an artifact, which is how results travel", () => {
    for (const role of ROLES) {
      const post = frontmatter(role)["post-steps"] as { run?: string; uses?: string }[] | undefined;
      const text = JSON.stringify(post ?? []);
      expect(text, `${role} writes no step report`).toContain("step-report");
    }
  });

  // gh-aw marks a run that ends with no safe output as failed
  // (missing_terminal_safe_output). Brainstorm posts through `bsf`, so a good
  // conversation ended with none, and every one was reported as a failure.
  it("every role's prompt tells its agent to end with a safe output, noop when nothing else fits", () => {
    for (const role of ROLES) {
      expect(promptOf(role), `${role}'s prompt never names noop`).toMatch(/`noop`/);
    }
  });

  it("the verifier never pushes code: it has no PR-writing safe output", () => {
    const so = frontmatter("verifier")["safe-outputs"] as Record<string, unknown>;
    expect(so).not.toHaveProperty("create-pull-request");
    expect(so).not.toHaveProperty("push-to-pull-request-branch");
    expect(so).toHaveProperty("upload-artifact");
  });

  it("the sandbox runtime is a literal, since gh-aw takes no expression there", () => {
    // Posture is therefore a compile-time decision: phase 2 picks it, phase 6
    // writes it in before compiling, and changing it later needs a recompile.
    for (const role of ROLES) {
      const sandbox = frontmatter(role)["sandbox"] as { agent?: { runtime?: string } } | undefined;
      const runtime = sandbox?.agent?.runtime;
      if (runtime !== undefined) {
        expect(runtime, `${role} runtime is an expression`).not.toContain("${{");
        expect(["docker", "docker-sudo-iptables", "cloud-hypervisor", "nvx"]).toContain(runtime);
      }
    }
  });

  it("no role sets allowed-files, which is an exclusive allowlist that would refuse normal source files", () => {
    for (const role of ROLES) {
      const so = (frontmatter(role)["safe-outputs"] ?? {}) as Record<string, Record<string, unknown>>;
      for (const [name, cfg] of Object.entries(so)) {
        if (cfg !== null && typeof cfg === "object") {
          expect(cfg["allowed-files"], `${role}.${name} sets allowed-files`).toBeUndefined();
        }
      }
    }
  });

  it("every role can be run in staged mode, so acceptance tests need not spend on writes", () => {
    for (const role of ROLES) {
      const on = frontmatter(role)["on"] as { workflow_call: { inputs: Record<string, unknown> } };
      expect(on.workflow_call.inputs["staged"], `${role} has no staged input`).toBeDefined();
    }
  });
});

/** The prompt itself: the file the role's workflow imports, which is all the agent is told. */
function promptBody(role: string): string {
  return promptOf(role);
}

describe("role prompts are short statements of the job (fix 8)", () => {
  // A ceiling per role, in bytes of prompt. Before fix 8 the builder was 21 KB,
  // the verifier 18 KB, the spec 11 KB. A rule that code now enforces (the
  // promise check, code deciding pass or fail) is not a reason to grow it back.
  // The hardener's is higher: it now chooses among four kinds of guardrail and
  // proves each one, which is instructions the old prompt did not carry.
  const CEILING: Record<string, number> = {
    builder: 11_000, verifier: 10_500, hardener: 9_500, briefer: 7_500, scorer: 4_000,
  };
  for (const [role, max] of Object.entries(CEILING)) {
    it(`${role} stays under ${max} bytes`, () => {
      expect(Buffer.byteLength(promptBody(role))).toBeLessThan(max);
    });
  }

  it("every role that judges or plans from the repo reads the picture of it", () => {
    for (const role of ["builder", "verifier", "scorer", "hardener"]) {
      // Roles that run bsf in their container ask it; the others are handed it as a file.
      expect(promptBody(role), role).toMatch(/bsf\/bin\/bsf picture show|agent\/bsf\/picture\.md/);
    }
  });

  it("does not restate what code now decides: no verdict word, no grading its own work", () => {
    expect(promptBody("verifier")).toContain("The factory decides pass or fail from your answers");
    expect(promptBody("builder")).toContain("A separate verifier checks the promises");
  });

  it("puts the strong judges in the default models: Opus plans, Sonnet or better verifies", () => {
    const cfg = parseYaml(readFileSync(join(TEMPLATES, "definition/factory.yaml"), "utf8")) as { models: Record<string, string> };
    expect(cfg.models["brainstorm"]).toMatch(/opus/);
    expect(cfg.models["builder"]).toBeTruthy();
    expect(cfg.models).not.toHaveProperty("spec");
    expect(cfg.models["verifier"]).not.toMatch(/haiku/);
  });
});

describe("trigger workflows", () => {
  const load = (f: string): Record<string, unknown> =>
    parseYaml(readFileSync(join(WORKFLOWS, f), "utf8")) as Record<string, unknown>;

  it("factory-policy runs on pull_request_target, so it always uses main's copy", () => {
    const on = load("factory-policy.yml")["on"] as Record<string, unknown>;
    expect(on).toHaveProperty("pull_request_target");
    expect(on).not.toHaveProperty("pull_request");
  });

  it("factory-policy checks out the default branch, never the PR's head", () => {
    const doc = load("factory-policy.yml") as { jobs: Record<string, { steps: { with?: Record<string, unknown> }[] }> };
    const checkout = doc.jobs["policy"]!.steps.find((s) => s.with?.["ref"] !== undefined);
    expect(String(checkout?.with?.["ref"])).toContain("default_branch");
    expect(checkout?.with?.["persist-credentials"]).toBe(false);
  });

  it("factory-run calls the roles as jobs rather than dispatching them", () => {
    const doc = load("factory-run.yml") as { jobs: Record<string, { uses?: string }> };
    const roleJobs = Object.values(doc.jobs).filter((j) => j.uses?.includes("factory-role-") === true);
    expect(roleJobs.length).toBeGreaterThanOrEqual(3);
    for (const j of roleJobs) expect(j.uses).toContain(".lock.yml");
  });

  it("factory-run sequences the roles with needs, so nothing polls", () => {
    const doc = load("factory-run.yml") as { jobs: Record<string, { needs?: unknown }> };
    expect(doc.jobs["build"]?.needs).toBeDefined();
    expect(doc.jobs["spec"]).toBeUndefined();
  });

  it("gives prose-reading credentials only to a job that reads the change as data", () => {
    const workflow = load("factory-gates.yml") as {
      jobs: Record<string, { needs?: string[]; steps: { run?: string; env?: Record<string, string>; with?: Record<string, string> }[] }>;
    };
    const jobs = workflow.jobs;
    expect(jobs["static"]?.steps.some((step) => step.env?.["ANTHROPIC_API_KEY"] !== undefined)).toBe(false);
    const prose = jobs["prose"]!.steps;
    expect(prose.some((step) => step.run?.includes("sandbox start"))).toBe(false);
    expect(prose.some((step) => step.with?.["path"] === ".factory-change")).toBe(true);
    const reading = prose.find((step) => step.env?.["ANTHROPIC_API_KEY"] !== undefined);
    expect(reading?.run).toContain("BSF_TRUSTED_ROOT");
    expect(reading?.run).toContain("gates prose");
    expect(jobs["record"]?.needs).toContain("prose");
  });

  it("requires existing runtime checks before publishing a shared sandbox repair", () => {
    const workflow = load("factory-sandbox.yml") as {
      jobs: Record<string, { needs?: string; steps: { id?: string; if?: string; run?: string; env?: Record<string, string> }[] }>;
    };
    const trial = workflow.jobs["trial"]!.steps;
    const runtime = trial.findIndex((step) => step.id === "runtime");
    const verify = trial.findIndex((step) => step.run?.includes("bash .factory/sandbox/verify.sh"));
    expect(runtime).toBeGreaterThan(-1);
    expect(verify).toBeGreaterThan(runtime);
    expect(trial[runtime]?.run).toContain(".runtime_checks");
    expect(trial[runtime]?.run).toContain("exit 1");
    expect(trial[verify]?.if).toContain("steps.runtime.outputs.required");
    expect(trial[verify]?.run).toContain("bsf sandbox walkthrough-check");
    expect(trial[verify]?.env).not.toHaveProperty("FACTORY_SANDBOX_ENV");
    expect(workflow.jobs["publish"]?.needs).toBe("trial");
    const publication = workflow.jobs["publish"]!.steps.find((step) => step.id === "pr");
    expect(publication?.env?.["TESTED_RECIPE"]).toContain("needs.trial.outputs.recipe");
    expect(publication?.run).toContain("factory/sandbox-trial");
    expect(publication?.run).toContain("head_sha");
    expect(publication?.run).toContain("Trial and evidence");

  });

  it("factory-gates runs on merge_group, for repos with the native merge queue", () => {
    const on = load("factory-gates.yml")["on"] as Record<string, unknown>;
    expect(on).toHaveProperty("merge_group");
    expect(on).toHaveProperty("pull_request");
    // Not push as well: the same commit was judged twice, once without its PR.
    expect(on).not.toHaveProperty("push");
  });

  it("only four workflows run on a timer, and each is named here", () => {
    // An idle factory should cost almost nothing. Nightly gardening, the
    // daily review check, the daily rollup sweep and the daily look for a newer
    // factory release are the only schedules; anything else on a timer would
    // burn minutes doing nothing. The upgrade look is one cheap job that ends
    // after a single read of GitHub when there is nothing newer.
    const scheduled = readdirSync(WORKFLOWS)
      .filter((x) => x.endsWith(".yml"))
      .filter((f) => Object.prototype.hasOwnProperty.call(load(f)["on"] as object, "schedule"))
      .sort();
    expect(scheduled).toEqual(["factory-garden.yml", "factory-review.yml", "factory-rollup.yml", "factory-upgrade.yml"]);
  });

  it("there is one trigger workflow per row of doc 07's table", () => {
    const expected = [
      "factory-audit.yml", "factory-conflicts.yml", "factory-drop.yml", "factory-env-decide.yml",
      "factory-garden.yml", "factory-gates.yml", "factory-intake.yml", "factory-journeys.yml", "factory-merge.yml",
      "factory-policy.yml", "factory-recompile.yml", "factory-review.yml", "factory-rollup.yml", "factory-run.yml", "factory-sandbox.yml",
      "factory-setup-check.yml", "factory-setup-journeys.yml", "factory-setup-pr.yml", "factory-setup-recipe.yml",
      "factory-setup.yml", "factory-sync.yml", "factory-talk.yml", "factory-upgrade.yml",
    ];
    expect(readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml")).sort()).toEqual(expected);
  });

  it("every trigger workflow calls exactly one bsf command", () => {
    // The thin-trigger shape from doc 07: a workflow that did its own logic in
    // YAML would be logic nothing can test.
    for (const f of readdirSync(WORKFLOWS).filter((x) => x.endsWith(".yml"))) {
      const text = readFileSync(join(WORKFLOWS, f), "utf8");
      expect(/\bbsf [a-z-]+/.test(text), `${f} calls no bsf command`).toBe(true);
    }
  });

  it("every action is pinned to a commit SHA, in workflows this repo runs and workflows it ships", () => {
    // An action referenced by a moving tag is whatever that tag points at the
    // next time the workflow runs. These workflows are installed into other
    // people's repositories and mint tokens, so a tag that moves under them is
    // a supply-chain hole in every factory at once, not just in this repo.
    //
    // The compiled gh-aw locks are pinned by the compiler, which is why this was
    // invisible for so long: `.lock.yml` looked fine while the plain `.yml` that
    // actually runs did not. The `.md` sources are pinned too, so a lock
    // compiled by hand matches the one CI compiles.
    const uses = /uses: *([A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+)@([A-Za-z0-9._-]+)/g;
    const dirs = [WORKFLOWS, join(repoRoot(), ".github", "workflows")];
    let checked = 0;
    for (const dir of dirs) {
      if (!existsSync(dir)) continue;
      for (const f of readdirSync(dir).filter((x) => x.endsWith(".yml") || x.endsWith(".md"))) {
        const text = readFileSync(join(dir, f), "utf8");
        for (const m of text.matchAll(uses)) {
          checked += 1;
          expect(
            /^[0-9a-f]{40}$/.test(m[2] ?? ""),
            `${f}: ${m[1]}@${m[2]} is not pinned to a commit SHA. ` +
              "Resolve the tag (git ls-remote --tags https://github.com/" +
              `${m[1]}) and write it as ${m[1]}@<sha> # ${m[2]}.`,
          ).toBe(true);
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("each scheduled workflow can also be started by hand, so nobody waits a day to test it", () => {
    for (const f of ["factory-garden.yml", "factory-review.yml", "factory-rollup.yml", "factory-upgrade.yml"]) {
      expect(load(f)["on"]).toHaveProperty("workflow_dispatch");
    }
  });

  it("the single-concurrency workflows declare a concurrency group", () => {
    // intake, merge, rollup and sync must never run twice at once (doc 07).
    for (const f of ["factory-intake.yml", "factory-merge.yml", "factory-rollup.yml", "factory-sync.yml"]) {
      const doc = load(f) as { concurrency?: unknown; jobs?: Record<string, { concurrency?: unknown }> };
      const atJob = Object.values(doc.jobs ?? {}).some((j) => j.concurrency !== undefined);
      expect(doc.concurrency !== undefined || atJob, `${f} has no concurrency group`).toBe(true);
    }
  });

  it("intake queues pending runs rather than cancelling them, so no request is lost", () => {
    const text = readFileSync(join(WORKFLOWS, "factory-intake.yml"), "utf8");
    expect(text).toContain("cancel-in-progress: false");
    // GitHub keeps one pending run per group unless the group queues.
    expect(text).toContain("queue: max");
  });

  it("intake is one job: a second job only added a machine start to every event", () => {
    const doc = load("factory-intake.yml") as { jobs: Record<string, unknown> };
    expect(Object.keys(doc.jobs)).toEqual(["intake"]);
  });
});

describe("definition templates", () => {
  const DEF = join(TEMPLATES, "definition");

  it("there is one role file per role, and each validates", () => {
    const files = readdirSync(join(DEF, "roles")).filter((f) => f.endsWith(".yaml")).sort();
    expect(files).toEqual([...CONFIGURED_ROLES].sort().map((r) => `${r}.yaml`));
    for (const f of files) {
      const doc = parseYaml(readFileSync(join(DEF, "roles", f), "utf8")) as unknown;
      const res = validate("role", doc);
      if (!res.ok) throw new Error(`${f}: ${JSON.stringify(res.errors, null, 2)}`);
    }
  });

  it("no role file is told it may read the builder's transcript", () => {
    // The verifier grading its own work is the failure this prevents, and it
    // is structural: separate jobs, separate filesystems (doc 06).
    for (const f of readdirSync(join(DEF, "roles")).filter((x) => x.endsWith(".yaml"))) {
      const doc = parseYaml(readFileSync(join(DEF, "roles", f), "utf8")) as { sees_builder_transcript?: boolean };
      expect(doc.sees_builder_transcript, `${f}`).toBe(false);
    }
  });

  it("there is a rubric for each pipeline the review grades plus the shared one, and each validates", () => {
    const files = readdirSync(join(DEF, "rubrics")).filter((f) => f.endsWith(".yaml")).sort();
    // No definition rubric: /practice runs are a person's own change and are not graded.
    expect(files).toEqual(["gardening.yaml", "hardening.yaml", "product_work.yaml", "shared.yaml"]);
    for (const f of files) {
      const doc = parseYaml(readFileSync(join(DEF, "rubrics", f), "utf8")) as unknown;
      const res = validate("rubric", doc);
      if (!res.ok) throw new Error(`${f}: ${JSON.stringify(res.errors, null, 2)}`);
    }
  });

  it("every rubric's failure tags are the vocabulary the review groups on", () => {
    // review.ts groups problems by tag, so a tag must be a plain identifier.
    const tags = new Set<string>();
    for (const f of readdirSync(join(DEF, "rubrics")).filter((x) => x.endsWith(".yaml"))) {
      const doc = parseYaml(readFileSync(join(DEF, "rubrics", f), "utf8")) as { failure_tags?: string[] };
      for (const t of doc.failure_tags ?? []) tags.add(t);
    }
    expect(tags.size).toBeGreaterThan(5);
    for (const t of tags) expect(t).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("the context templates exist because roles read them", () => {
    const files = readdirSync(join(DEF, "context")).sort();
    expect(files).toEqual(["feature-map.md", "fundamentals.md", "history.md", "runbook.md"]);
  });

  it("the runbook template warns that the sandbox reads no .env file", () => {
    // This is the trinsports hazard generalized: a documented build command
    // that migrates a real database if a developer's .env is present.
    const text = readFileSync(join(DEF, "context/runbook.md"), "utf8");
    expect(text).toMatch(/\.env/);
    expect(text.toLowerCase()).toContain("persistent state");
  });
});

describe("factory-gates on the PR that installs the factory", () => {
  it("stands down instead of failing when the default branch has no runner yet", () => {
    const text = readFileSync(join(TEMPLATES, "workflows", "factory-gates.yml"), "utf8");
    const plan = text.slice(text.indexOf("\n  plan:\n"), text.indexOf("\n  static:\n"));
    expect(plan).toMatch(/if \[ ! -f \.factory-trusted\/\.factory\/bin\/bsf \]; then[\s\S]*installed=false[\s\S]*exit 0/);
    expect(plan).toContain("if: steps.trusted.outputs.installed == 'true'");
    expect(plan).toContain("judge: ${{ steps.trusted.outputs.installed == 'false' && 'false' ||");
  });

  it("judges by default: only an explicit 'false' skips the gates, so an older runner without the output still judges", () => {
    const text = readFileSync(join(TEMPLATES, "workflows", "factory-gates.yml"), "utf8");
    expect(text).not.toContain("outputs.judge == 'true'");
    expect(text.match(/outputs\.judge != 'false'/g)?.length).toBe(8);
  });
});

describe("factory-gates on a PR that upgrades the factory", () => {
  // trinsports#4: the default branch's runner, older than the PR's workflows,
  // failed every gate on a PR that changed nothing but the factory's files.
  const text = readFileSync(join(TEMPLATES, "workflows", "factory-gates.yml"), "utf8");
  const doc = parseYaml(text) as { jobs: { plan: { steps: { id?: string; run?: string }[] } } };
  const script = doc.jobs.plan.steps.find((st) => st.id === "trusted")!.run!;

  function runPlanStep(change: (dir: string) => void, inBase: (dir: string) => void = () => {}, body = ""): string {
    const dir = mkdtempSync(join(tmpdir(), "bsf-upgrade-"));
    const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir });
    git("init", "-q");
    mkdirSync(join(dir, ".factory/bin"), { recursive: true });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, ".factory/bin/VERSION"), "0.1.0 aaa\n");
    writeFileSync(join(dir, ".factory/bin/bsf"), "#!/bin/sh\necho bsf\n", { mode: 0o755 });
    writeFileSync(join(dir, "src/a.js"), "1\n");
    inBase(dir);
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    mkdirSync(join(dir, ".factory-trusted/.factory/bin"), { recursive: true });
    writeFileSync(join(dir, ".factory-trusted/.factory/bin/VERSION"), "0.1.0 aaa\n");
    writeFileSync(join(dir, ".factory-trusted/.factory/bin/bsf"), "#!/bin/sh\necho bsf\n", { mode: 0o755 });
    change(dir);
    git("add", "-A", "--", ".", ":(exclude).factory-trusted");
    git("commit", "-qm", "change");
    const out = join(dir, "out");
    writeFileSync(out, "");
    // The step reads these two from its env: block, as it does on GitHub.
    spawnSync("bash", ["-c", script], {
      cwd: dir,
      env: { ...process.env, EVENT_NAME: "pull_request", BASE_SHA: base, PR_BODY: body, GITHUB_OUTPUT: out, GITHUB_ENV: join(dir, "env"), GITHUB_PATH: join(dir, "path"), GITHUB_STEP_SUMMARY: join(dir, "sum"), RUNNER_TEMP: join(dir, "tmp") },
    });
    return readFileSync(out, "utf8");
  }

  it("stands down, and says why, when the PR changes only the runner and the factory's files", () => {
    const out = runPlanStep((d) => writeFileSync(join(d, ".factory/bin/VERSION"), "0.2.0 bbb\n"));
    expect(out).toContain("installed=false");
    expect(out).toContain("upgrade=true");
    expect(out).toMatch(/upgrades the factory from 0\.1\.0 aaa to 0\.2\.0 bbb/);
  });

  it("also stands down when the upgrade carries the agents' prompts, the request forms or the action pins, which it writes", () => {
    for (const file of [".github/bsf/factory-role-builder.md", ".github/ISSUE_TEMPLATE/new.yml", ".github/aw/actions-lock.json"]) {
      const out = runPlanStep((d) => {
        writeFileSync(join(d, ".factory/bin/VERSION"), "0.2.0 bbb\n");
        mkdirSync(join(d, file, ".."), { recursive: true });
        writeFileSync(join(d, file), "x\n");
      });
      expect(out, file).toContain("upgrade=true");
    }
  });

  it("names the release to check against only from the base branch's pin, the pull request's commit and a plain version", () => {
    const pin = (d: string) => {
      mkdirSync(join(d, ".github/workflows"), { recursive: true });
      writeFileSync(join(d, ".github/workflows/factory-runner-pin.yml"), "jobs:\n  trusted-source:\n    env:\n      FACTORY_REPOSITORY: o/factory\n");
    };
    const sha = "b".repeat(40);
    const body = `Some words.\n\nRelease commit: ${sha}\n`;
    const to = (version: string) => (d: string) => writeFileSync(join(d, ".factory/bin/VERSION"), `${version} bbb\n`);
    expect(runPlanStep(to("0.2.0-rc.1"), pin, body)).toMatch(new RegExp(`^repo=o/factory\\r?\\nsha=${sha}\\r?\\ntag=v0\\.2\\.0-rc\\.1$`, "m"));
    // No pin on the base branch, no commit in the text (or one that is not a full hash), or a version that is not one: nothing to check against.
    expect(runPlanStep(to("0.2.0"), () => {}, body)).not.toMatch(/^tag=/m);
    expect(runPlanStep(to("0.2.0"), pin)).not.toMatch(/^tag=/m);
    expect(runPlanStep(to("0.2.0"), pin, "Release commit: abc123\n")).not.toMatch(/^tag=/m);
    expect(runPlanStep(to("0.2.0"), pin, `Release commit: ${sha} and more\n`)).not.toMatch(/^tag=/m);
    expect(runPlanStep(to("main"), pin, body)).not.toMatch(/^tag=/m);
    const releaseSteps = (doc.jobs.plan.steps as { name?: string; if?: string; run?: string; with?: Record<string, unknown> }[]);
    const fetch = releaseSteps.find((st) => st.name === "Fetch the release this upgrade says it is")!;
    expect(fetch.with).toMatchObject({ repository: "${{ steps.trusted.outputs.repo }}", ref: "${{ steps.trusted.outputs.sha }}", path: ".factory-release", "persist-credentials": false });
    const report = releaseSteps.find((st) => st.name === "Report factory/gates for an upgrade")!;
    expect(report.run).toContain("node .factory-release/skill/scripts/verify-upgrade.mjs");
    expect(script).toContain('git show "$BASE_SHA:.github/workflows/factory-runner-pin.yml"');
  });

  it("still judges a PR that changes the runner and app code together", () => {
    const out = runPlanStep((d) => {
      writeFileSync(join(d, ".factory/bin/VERSION"), "0.2.0 bbb\n");
      writeFileSync(join(d, "src/a.js"), "2\n");
    });
    expect(out).toContain("installed=true");
    expect(out).not.toContain("upgrade=true");
  });
});

describe("host-access role variants", () => {
  it("are exactly what scripts/host-variants.mjs derives from the base roles", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "runner/scripts/host-variants.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("are listed, with every role, in the generated capability table", () => {
    const r = spawnSync(process.execPath, [join(ROOT, "scripts/capability-table.mjs"), "--check"], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("keeps triage and spec inside the builder session", () => {
    const { jobs } = parseYaml(readFileSync(join(WORKFLOWS, "factory-run.yml"), "utf8")) as { jobs: Record<string, unknown> };
    expect(jobs).not.toHaveProperty("triage");
    expect(jobs).not.toHaveProperty("reproduce");
    expect(jobs).not.toHaveProperty("spec");
    expect(promptOf("factory-role-builder.md")).toMatch(/phase triage[\s\S]*phase spec[\s\S]*phase build/);
  });
});

describe("installer and the harness", () => {
  it("switches a repo left on Cursor back to Claude Code, models included", () => {
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-harness-"));
    execFileSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, ".factory/definition"), { recursive: true });
    const cursorCfg = readFileSync(join(root, "templates/definition/factory.yaml"), "utf8")
      .replace("harness: claude-code", "harness: cursor-cli")
      .replace(/^(  \w+: )claude-[\w.-]+$/gm, "$1auto");
    writeFileSync(join(dir, ".factory/definition/factory.yaml"), cursorCfg);
    execFileSync("node", [join(root, "skill/scripts/install-factory.mjs"), "--into", dir], { encoding: "utf8" });
    const cfg = parseYaml(readFileSync(join(dir, ".factory/definition/factory.yaml"), "utf8")) as { harness: string; models: Record<string, string> };
    expect(cfg.harness).toBe("claude-code");
    // Every "auto" goes back to the release's own default, whatever that default is today.
    const defaults = (parseYaml(readFileSync(join(root, "templates/definition/factory.yaml"), "utf8")) as { models: Record<string, string> }).models;
    for (const role of ["spec", "builder", "verifier", "triage"]) expect(cfg.models[role], role).toBe(defaults[role]);
    expect(readFileSync(join(dir, ".github/workflows/factory-role-builder.md"), "utf8")).toContain("id: claude");
  });

  it("keeps an owner's setting and rule pack on a same-version rebuild", () => {
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-same-release-"));
    execFileSync("git", ["init", "-q", dir]);
    const script = join(root, "skill/scripts/install-factory.mjs");
    execFileSync("node", [script, "--into", dir, "--no-branch"], { encoding: "utf8" });
    const file = join(dir, ".factory/definition/factory.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^  monthly_usd: \d+/m, "  monthly_usd: 197"));
    // Seen live: a second install deleted the rule pack the repository wrote for
    // its own lint rules. Only a pack an earlier release shipped is the factory's to remove.
    // (Checked here, on the same two installs, so the suite does not pay for two more.)
    writeFileSync(join(dir, ".factory/rules/mine.yaml"), "rules: []\n");
    writeFileSync(join(dir, ".factory/rules/dropped.yaml"), "rules: []\n");
    const manifest = join(dir, ".factory/bin/MANIFEST");
    writeFileSync(manifest, `${readFileSync(manifest, "utf8")}${"a".repeat(64)}  .factory/rules/dropped.yaml\n`);
    execFileSync("node", [script, "--into", dir, "--no-branch"], { encoding: "utf8" });
    expect(readFileSync(file, "utf8")).toMatch(/^  monthly_usd: 197$/m);
    expect(existsSync(join(dir, ".factory/rules/mine.yaml"))).toBe(true);
    expect(existsSync(join(dir, ".factory/rules/dropped.yaml"))).toBe(false);
  }, 60_000);

  // Seen live: the briefer started on a pull request whose request had been stopped, and failed on a usage error.
  it("does not start the briefer on a pull request with no request behind it", () => {
    const gates = parseYaml(readFileSync(join(repoRoot(), "templates/workflows/factory-gates.yml"), "utf8")) as { jobs: Record<string, { if?: string }> };
    expect(gates.jobs["briefer"]?.if).toContain("needs.plan.outputs.work_item != ''");
  });

  it("replaces the runner on a second install", () => {
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-reinstall-"));
    execFileSync("git", ["init", "-q", dir]);
    const script = join(root, "skill/scripts/install-factory.mjs");
    execFileSync("node", [script, "--into", dir], { encoding: "utf8" });
    writeFileSync(join(dir, ".factory/bin/VERSION"), "stale\n");
    execFileSync("node", [script, "--into", dir], { encoding: "utf8" });
    expect(readFileSync(join(dir, ".factory/bin/VERSION"), "utf8")).toBe(
      readFileSync(join(root, "skill/runner/VERSION"), "utf8"),
    );
  });

  it("stages the launcher executable in the git index, not just on disk", () => {
    // `chmod` alone is what the first live install did, and on Windows the
    // filesystem carries no execute bit for git to read: the file was
    // committed 100644 and every pipeline step died with exit 126 on a Linux
    // runner, in a step that had nothing to do with the user's change.
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-mode-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("node", [join(root, "skill/scripts/install-factory.mjs"), "--into", dir], { encoding: "utf8" });
    const staged = execFileSync("git", ["-C", dir, "ls-files", "-s", "--", ".factory/bin/bsf"], { encoding: "utf8" }).trim();
    expect(staged.split(/\s+/)[0]).toBe("100755");
  });

  it("leaves an install that the factory's own doctor finds no exec-bit fault in", () => {
    // Live setup dispatched factory-setup.yml, whose `ready` job runs the
    // doctor. The install staged the launcher executable but left the packed
    // runner and version stamp 100644, and the doctor called that broken, so
    // setup never started. Install, stage everything, ask the doctor.
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-doctor-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("node", [join(root, "skill/scripts/install-factory.mjs"), "--into", dir], { encoding: "utf8" });
    execFileSync("git", ["-C", dir, "add", "-A"], { encoding: "utf8" });
    expect(execBitProblems(dir)).toEqual([]);
  });

  it("installs a launcher for Windows beside the POSIX one", () => {
    // Setup runs on the user's own machine, which is as often Windows as not.
    // A `sh` script there runs as nothing and exits 0, so `bsf dashboard-link`
    // and `bsf mine-corrections --list` both "succeeded" silently — and the
    // skill, told never to invent a dashboard link, said nothing about the
    // dashboard at all.
    const root = repoRoot();
    const dir = mkdtempSync(join(tmpdir(), "bsf-win-"));
    execFileSync("git", ["init", "-q", dir]);
    execFileSync("node", [join(root, "skill/scripts/install-factory.mjs"), "--into", dir], { encoding: "utf8" });
    const cmd = readFileSync(join(dir, ".factory/bin/bsf.cmd"), "utf8");
    expect(cmd.startsWith("@echo off")).toBe(true);
    // `cmd` mis-parses a batch file whose lines end with LF alone.
    expect(cmd).toContain("\r\n");
    expect(cmd).not.toMatch(/[^\r]\n/);
    // Both launchers must unpack the same runner.
    const sh = readFileSync(join(dir, ".factory/bin/bsf"), "utf8");
    const digest = /bsf-([0-9a-f]{12})/.exec(sh)?.[1];
    expect(digest, "the POSIX launcher names a cache directory").toBeDefined();
    expect(cmd).toContain(`bsf-${digest ?? ""}`);
    // A Git-for-Windows tar earlier on PATH cannot read a C:\ path, and the
    // unpack fails. The launcher calls Windows' own tar by full path first.
    expect(cmd).toContain("%SystemRoot%\\System32\\tar.exe");
    expect(cmd).not.toMatch(/^tar /m);
  });
});

describe("setup workflows that push with the App's token", () => {
  // `bsf setup start` pushes with a token in the remote URL. A checkout that
  // persisted the job's read-only token puts an Authorization header on every
  // request to github.com, and that header wins: the push got a 403 ("Write
  // access to repository not granted") and the old setup's state branch was
  // never deleted. So a job that mints the App token must not persist the
  // checkout's own.
  const files = readdirSync(WORKFLOWS).filter((f) => /^factory-setup(-[a-z]+)?\.yml$/.test(f));

  for (const file of files) {
    it(`${file}: no checkout persists credentials in a job that mints the App token`, () => {
      const doc = parseYaml(readFileSync(join(WORKFLOWS, file), "utf8")) as {
        jobs?: Record<string, { steps?: { uses?: string; with?: Record<string, unknown> }[] }>;
      };
      const offenders: string[] = [];
      for (const [name, job] of Object.entries(doc.jobs ?? {})) {
        const steps = job.steps ?? [];
        if (!steps.some((s) => (s.uses ?? "").startsWith("actions/create-github-app-token"))) continue;
        steps.forEach((s, i) => {
          if ((s.uses ?? "").startsWith("actions/checkout") && s.with?.["persist-credentials"] !== false) {
            offenders.push(`${name} step ${i + 1}`);
          }
        });
      }
      expect(offenders).toEqual([]);
    });
  }
});

describe("the budget in the workflows", () => {
  const AGENT_FILES = readdirSync(WORKFLOWS).filter((f) => /^factory-(role-.*|setup-agent)\.md$/.test(f));
  const fm = (f: string): Record<string, unknown> => {
    const text = readFileSync(join(WORKFLOWS, f), "utf8");
    return parseYaml(text.slice(4, text.indexOf("\n---\n", 4))) as Record<string, unknown>;
  };

  it("every step a workflow charges has a role the run record names", async () => {
    const { stepRole } = await import("../src/commands/run-lifecycle.js");
    const jobs = readdirSync(WORKFLOWS)
      .filter((f) => f.endsWith(".yml"))
      .flatMap((f) => [...readFileSync(join(WORKFLOWS, f), "utf8").matchAll(/budget_key: \$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}-([\w-]+)/g)].map((m) => m[1]!));
    expect(jobs.length).toBeGreaterThan(10);
    for (const j of jobs) expect(stepRole(j), j).not.toBe("other");
  });

  it("every agent step holds its budget before the agent, with detection's own cap", () => {
    for (const f of AGENT_FILES) {
      const doc = fm(f);
      const pre = (doc["pre-agent-steps"] as { run?: string }[]).map((s) => s.run ?? "").join("\n");
      const m = /bsf budget admit .*--detection-model ([\w.-]+) --detection-cap (\d+)/.exec(pre);
      expect(m, `${f} holds no budget`).not.toBeNull();
      const det = (doc["safe-outputs"] as { "threat-detection": { engine: { model: string }; "max-ai-credits": number } })["threat-detection"];
      expect(m![1], f).toBe(det.engine.model);
      expect(Number(m![2]), `${f}: --detection-cap differs`).toBe(det["max-ai-credits"]);
      // The hold comes before the sandbox starts or anything is fetched.
      const steps = doc["pre-agent-steps"] as { name: string }[];
      const hold = steps.findIndex((s) => s.name === "Read the balance before starting the model");
      const sandbox = steps.findIndex((s) => s.name === "Start the sandbox");
      if (sandbox >= 0) expect(hold, f).toBeLessThan(sandbox);
    }
  });

  it("the setup agent's daily credit cap is above the default that skipped computers on a zero spend", () => {
    const doc = fm("factory-setup-agent.md");
    expect(doc["max-daily-ai-credits"]).toBe(50000);
    const lock = readFileSync(join(ROOT, "templates/compiled/factory-setup-agent.lock.yml"), "utf8");
    expect(lock).toContain('GH_AW_MAX_DAILY_AI_CREDITS: "50000"');
    expect(lock).not.toContain("|| '5000'");
    expect(lock).toContain("group: factory-paid-role");
    expect(lock).toContain("gh-aw-claude-factory-setup-agent-${{ inputs.budget_key }}");
    expect(lock).toContain("gh-aw-conclusion-factory-setup-agent-${{ inputs.budget_key }}");
    expect(lock).not.toContain('group: "gh-aw-factory-setup-agent-${{ github.run_id }}"');
  });

  it("the setup agent ends every run with a noop, so gh-aw does not report a saved round as a failure", () => {
    // Live: a writer that saved its files and ended with no safe output made
    // gh-aw's conclusion job fail with `missing_terminal_safe_output`, so
    // the run was red and an [aw] issue opened, though setup had saved the step.
    const prompt = promptOf("factory-setup-agent");
    expect(prompt).toMatch(/call the `noop` safe output once/);
    const safe = fm("factory-setup-agent.md")["safe-outputs"] as { noop?: { "report-as-issue"?: boolean } };
    expect(safe.noop, "the noop output must stay allowed").toBeDefined();
    // gh-aw would otherwise post every noop on one shared issue forever.
    expect(safe.noop?.["report-as-issue"]).toBe(false);
    const lock = readFileSync(join(ROOT, "templates/compiled/factory-setup-agent.lock.yml"), "utf8");
    expect(lock).toContain('GH_AW_NOOP_REPORT_AS_ISSUE: "false"');
  });

  it("every agent step is capped at the allowance reserved for it, in the source and in the lock", async () => {
    const { DETECTION } = await import("../src/commands/budget.js");
    for (const f of AGENT_FILES) {
      // gh-aw has no per-run cap the walkthrough could reserve against: it is setup's own bounded step.
      const doc = fm(f);
      const env = (doc["engine"] as { env: Record<string, string> }).env;
      expect(env["GH_AW_MAX_AI_CREDITS"], f).toBe("${{ env.BSF_ALLOWANCE_CREDITS || '1' }}");
      // The compiler silently drops an expression here, so neither form may be used.
      expect(doc["max-ai-credits"], f).toBeUndefined();
      const text = readFileSync(join(WORKFLOWS, f), "utf8");
      expect(text, f).toContain("bsf budget admit");
      expect(text.indexOf("bsf budget admit"), f).toBeLessThan(text.indexOf("bsf live start"));
      expect(text, f).toContain('--cap-credits "$BSF_ALLOWANCE_CREDITS"');
      const lock = readFileSync(join(ROOT, "templates/compiled", f.replace(/\.md$/, ".lock.yml")), "utf8");
      const agent = lock.slice(lock.indexOf("\n  agent:\n"), lock.indexOf("\n  conclusion:\n"));
      expect(agent, `${f}: the lock's agent step does not take the allowance`).toContain("GH_AW_MAX_AI_CREDITS: ${{ env.BSF_ALLOWANCE_CREDITS || '1' }}");
      expect(agent, f).toContain('GH_AW_MAX_AI_CREDITS="${GH_AW_MAX_AI_CREDITS:-1000}"');
      const det = (doc["safe-outputs"] as { "threat-detection": { engine: { model: string }; "max-ai-credits": number } })["threat-detection"];
      expect(det["max-ai-credits"], f).toBe(DETECTION.capCredits);
      expect(det.engine.model, f).toBe(DETECTION.model);
      expect(lock.slice(lock.indexOf("\n  detection:\n")), f).toContain(`GH_AW_MAX_AI_CREDITS="${DETECTION.capCredits}"`);
    }
  });

  it("every agent step bounds each request, so it can pass its cap by at most one modest one", () => {
    for (const f of AGENT_FILES) {
      const doc = fm(f);
      const env = (doc["engine"] as { env: Record<string, string> }).env;
      expect(env["CLAUDE_CODE_DISABLE_1M_CONTEXT"], f).toBe("1");
      expect(env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], f).toBe("32000");
      const det = (doc["safe-outputs"] as { "threat-detection": { engine: { env: Record<string, string> }; "max-ai-credits": number } })["threat-detection"];
      expect(typeof det["max-ai-credits"], `${f}: detection is uncapped`).toBe("number");
      expect(det.engine.env["CLAUDE_CODE_DISABLE_1M_CONTEXT"], f).toBe("1");
      expect(det.engine.env["CLAUDE_CODE_MAX_OUTPUT_TOKENS"], f).toBe("32000");
    }
  });

  it("every agent step runs on a model the budget can price", async () => {
    const { PRICES } = await import("../src/lib/prices.js");
    const cfg = parseYaml(readFileSync(join(repoRoot(), "templates/definition/factory.yaml"), "utf8")) as { models: Record<string, string> };
    for (const [role, model] of Object.entries(cfg.models)) expect(PRICES[model], `${role}: ${model} has no price`).toBeDefined();
    for (const f of AGENT_FILES) {
      const det = (fm(f)["safe-outputs"] as { "threat-detection": { engine: { model: string } } })["threat-detection"];
      expect(PRICES[det.engine.model], f).toBeDefined();
    }
  });

  it("every agent step passes the model its caller was given, so factory.yaml decides it", () => {
    for (const f of AGENT_FILES) {
      expect((fm(f)["engine"] as { model: string }).model, f).toBe("${{ inputs.model }}");
    }
  });

  it("records spend inside each reusable role with the caller's key", () => {
    const checked = new Set<string>();
    for (const f of readdirSync(WORKFLOWS).filter((x) => x.endsWith(".yml"))) {
      const wf = parseYaml(readFileSync(join(WORKFLOWS, f), "utf8")) as {
        jobs: Record<string, { uses?: string; with?: Record<string, string> }>;
      };
      for (const [id, job] of Object.entries(wf.jobs ?? {})) {
        const role = job.uses?.split("/").pop();
        if (role === undefined || !/^factory-(role-|setup-agent)/.test(role)) continue;
        expect(job.with?.["budget_key"], `${f}:${id}`).toBe(`\${{ github.run_id }}-\${{ github.run_attempt }}-${id}`);
        if (checked.has(role)) continue;
        checked.add(role);
        const lock = readFileSync(join(ROOT, "templates/compiled", role), "utf8");
        const publish = lock.slice(lock.indexOf("\n  safe_outputs:\n"));
        expect(publish, role).toContain('bsf budget settle --key "$KEY"');
        expect(publish, role).toContain("KEY: ${{ inputs.budget_key }}");
        expect(publish, role).toContain("DETECTION_AIC: ${{ needs.detection.outputs.aic }}");
        expect(lock, role).toContain("group: factory-paid-role");
      }
    }
  });

  it("a boot replaces the stubs folder instead of copying into it (an amendment's new stubs must land at the path the manifest names)", () => {
    const steps = readFileSync(join(ROOT, "runner/src/commands/setup-steps.ts"), "utf8");
    expect(steps).toMatch(/rmSync\(home, \{ recursive: true, force: true \}\)/);
    expect(steps.indexOf("rmSync(home")).toBeLessThan(steps.indexOf("cpSync(savedStubs, home"));
    const pr = readFileSync(join(ROOT, "runner/src/commands/setup-pr.ts"), "utf8");
    expect(pr).toMatch(/rmSync\(join\(root, "\.factory\/sandbox\/stubs"/);
  });
  it("a factory upgrade does not design setup again once a sandbox is frozen, but a manual run still can", () => {
    const wf = readFileSync(join(TEMPLATES, "workflows/factory-setup.yml"), "utf8");
    expect(wf).toContain("bsf setup ready --trusted .factory-trusted");
    expect(wf).not.toMatch(/if: github\.event_name == 'push'/);
  });
  it("the pull request step is given the model key its report needs, and checks for it first", () => {
    const wf = readFileSync(join(TEMPLATES, "workflows/factory-setup-pr.yml"), "utf8");
    expect(wf).toContain("bsf credentials check --need app,model");
    expect(wf).toMatch(/ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}/);
  });
  it("the ready check sees the agents' prompt files, which the doctor looks for beside the workflows", () => {
    const wf = readFileSync(join(TEMPLATES, "workflows/factory-setup.yml"), "utf8").replace(/\r\n/g, "\n");
    const ready = wf.slice(wf.indexOf("  ready:"), wf.indexOf("    needs: ready"));
    expect(ready).toMatch(/sparse-checkout: \|[\s\S]*\.github\/workflows\n\s+\.github\/bsf\n/);
  });
});

describe("every role reports live while its agent runs", () => {
  // A running step was a black box until it ended. The reporter beside the
  // agent publishes what it is doing and what it has spent, so every role
  // starts it before the agent and stops it first after.
  const files = readdirSync(WORKFLOWS).filter((f) => /^factory-(role|setup)-.*\.md$/.test(f));
  for (const f of files) {
    it(f, () => {
      const doc = parseYaml(readFileSync(join(WORKFLOWS, f), "utf8").replace(/\r\n/g, "\n").split("\n---\n")[0]!.replace(/^---\n/, "")) as {
        "pre-agent-steps"?: { run?: string; env?: Record<string, string> }[];
        "post-steps"?: { run?: string; if?: string }[];
      };
      const pre = doc["pre-agent-steps"] ?? [];
      const start = pre.findIndex((s) => /^bsf live start --role \S+/.test(s.run ?? ""));
      expect(start, "a pre-agent step starts bsf live").toBeGreaterThanOrEqual(0);
      // Early, so the sandbox's phases and a refused budget show too.
      const sandbox = pre.findIndex((s) => /bsf sandbox start/.test(s.run ?? ""));
      if (sandbox >= 0) expect(start, "it starts before the sandbox").toBeLessThan(sandbox);
      expect(pre.slice(0, start).some((s) => /bsf.*--version/.test(s.run ?? "")), "it starts once bsf is on PATH").toBe(true);
      expect(pre[start]!.env?.["FACTORY_APP_PRIVATE_KEY"]).toContain("secrets.FACTORY_APP_PRIVATE_KEY");
      const post = doc["post-steps"] ?? [];
      expect(post[0]?.run).toBe("bsf live stop");
      expect(post[0]?.if).toBe("always()");
    });
  }
});

describe("the rollup that catches what a run leaves queued", () => {
  it("runs after every factory run, successful or not", () => {
    const y = readFileSync(new URL("../../templates/workflows/factory-rollup.yml", import.meta.url), "utf8");
    expect(y).toContain("workflows: [factory-run, factory-gates]");
    expect(y).not.toMatch(/if:.*workflow_run\.conclusion/);
  });
});

describe("gh-aw files no repository issue about a factory run", () => {
  const roles = readdirSync(WORKFLOWS).filter((f) => /^factory-(role|setup)-.*\.md$/.test(f));

  // Verifier run 47591362161 opened "[aw] Verifier (host access): reported
  // incomplete result" for a result the request already showed.
  it("turns every issue gh-aw would open off, in every role, and keeps the signal", () => {
    expect(roles.length).toBeGreaterThanOrEqual(9);
    for (const f of roles) {
      const text = readFileSync(join(WORKFLOWS, f), "utf8").replace(/\r\n/g, "\n");
      const front = parseYaml(text.slice(4, text.indexOf("\n---\n", 4))) as { "safe-outputs": Record<string, unknown> };
      expect(front["safe-outputs"], f).toMatchObject({
        "report-failure-as-issue": false,
        "report-failed-jobs": false,
        "report-incomplete": { "create-issue": false },
        "report-missing-tool": { "create-issue": false },
        "report-missing-data": { "create-issue": false },
        noop: { "report-as-issue": false },
        "threat-detection": { "report-as-issue": false },
      });
      const lock = readFileSync(join(TEMPLATES, "compiled", f.replace(/\.md$/, ".lock.yml")), "utf8");
      const flags = [...lock.matchAll(/GH_AW_\w*(?:REPORT_AS_ISSUE|CREATE_ISSUE): "?(\w+)/g)].map((m) => m[1]);
      expect(flags.length, f).toBeGreaterThanOrEqual(5);
      expect(new Set(flags), f).toEqual(new Set(["false"]));
      expect(lock, f).not.toMatch(/create_report_incomplete_issue|handle_detection_runs\.cjs|report_failed_jobs\.cjs/);
      // The agent can still say it could not finish, which the factory reads.
      expect(lock, f).toContain("report_incomplete_handler.cjs");
    }
  });
});

describe("the builder starts even when the code it must repair stops the app", () => {
  it("the builders tolerate a down app and the verifiers do not", () => {
    for (const f of ["factory-role-builder.md", "factory-role-builder-host.md"]) {
      expect(readFileSync(join(ROOT, "templates/workflows", f), "utf8")).toContain("bsf sandbox start --serve --app-may-be-down");
    }
    for (const f of ["factory-role-verifier.md", "factory-role-verifier-host.md"]) {
      expect(readFileSync(join(ROOT, "templates/workflows", f), "utf8")).not.toContain("--app-may-be-down");
    }
  });
});

describe("a later attempt continues on the work item's pull request", () => {
  for (const f of ["factory-role-builder.md", "factory-role-builder-host.md"]) {
    it(`${f} puts the agent on the PR's branch last, before the agent runs`, () => {
      const src = readFileSync(join(ROOT, "templates/workflows", f), "utf8");
      const front = parseYaml((src.split("\n---")[0] ?? "").replace(/^---\n/, "")) as { "pre-agent-steps": { name: string; if?: string; run?: string }[] };
      const steps = front["pre-agent-steps"];
      const last = steps[steps.length - 1]!;
      expect(last.name).toBe("Put the workspace on the pull request's branch");
      expect(last.if).toBe("inputs.pr_number != 0");
      expect(last.run).toContain("git checkout -q -B");
    });
  }
});

describe("every role that builds, plans, briefs or verifies is told what the code must keep", () => {
  // The guardrail list is only worth having if the agent that changes code has read it. A trusted step
  // writes the briefing before the agent starts, so no agent has to be trusted to go and look.
  const front = (f: string): { "pre-agent-steps": { name: string; run?: string }[] } =>
    parseYaml((readFileSync(join(ROOT, "templates/workflows", f), "utf8").replace(/\r\n/g, "\n").split("\n---")[0] ?? "").replace(/^---\n/, "")) as { "pre-agent-steps": { name: string; run?: string }[] };
  const roles = [
    ["factory-role-builder.md", "builder"],
    ["factory-role-builder-host.md", "builder"],
    ["factory-role-hardener.md", "hardener"],
    ["factory-role-briefer.md", "briefer"],
    ["factory-role-verifier.md", "verifier"],
    ["factory-role-verifier-host.md", "verifier"],
  ] as const;

  for (const [file, role] of roles) {
    it(`${file} writes the briefing for the ${role} before the agent starts`, () => {
      const steps = front(file)["pre-agent-steps"];
      const at = steps.findIndex((s) => new RegExp(`^bsf guardrails brief --role ${role}\\b`).test(s.run ?? ""));
      expect(at, "no step writes the briefing").toBeGreaterThanOrEqual(0);
      // The trusted runner is on the path by then, and nothing from a pull request's branch has run.
      expect(steps.slice(0, at).some((s) => /bsf.*--version/.test(s.run ?? ""))).toBe(true);
      // The agent's work item is fetched first where the briefing reads it.
      if (/--work-item/.test(steps[at]!.run ?? "")) {
        expect(steps.slice(0, at).some((s) => /bsf fetch-work-item/.test(s.run ?? ""))).toBe(true);
      }
    });

    it(`${file}'s prompt tells the ${role} to read the briefing and comply`, () => {
      const prompt = promptOf(file);
      expect(prompt).toContain("/tmp/gh-aw/agent/bsf/guardrails.md");
      expect(prompt).toMatch(/must (comply|respect|keep)|respect all of it|comply with all of it/);
    });
  }

  it("the builder and the hardener are told to change a proof in the same pull request as the code it covers", () => {
    for (const f of ["factory-role-builder.md", "factory-role-hardener.md"]) {
      expect(promptOf(f)).toContain("change the proof in the same pull request");
      expect(promptOf(f)).toContain("Proof still holds");
    }
  });

  it("the verifier is told every active check is given on every change, and how to answer each", () => {
    const prompt = promptOf("factory-role-verifier.md");
    expect(prompt).toContain('start with "Guardrail check:"');
    expect(prompt).toContain('"New guardrail check:"');
    for (const word of ["`holds`", "`broken`", "`not_checked`", "`not_affected`", "`could_not_do`", "`missing`"]) expect(prompt).toContain(word);
    expect(prompt).toMatch(/Every active one is given to you on every change/);
    expect(prompt).toMatch(/Never `not_affected`/);
    expect(prompt).toContain("sandbox-report.json");
  });
});

describe("the write token", () => {
  it("is minted even after an earlier step failed, so the steps that record why do not fail on an empty token", () => {
    const dir = join(repoRoot(), "templates", "workflows");
    for (const f of readdirSync(dir).filter((n) => /^factory-role-.*\.md$/.test(n))) {
      const text = readFileSync(join(dir, f), "utf8");
      const at = text.indexOf("id: write-token");
      if (at < 0) continue;
      expect(text.slice(at, at + 400), f).toMatch(/if: always\(\)/);
    }
  });
});

describe("setup is one agent session, not a researcher handed off to a writer", () => {
  // Issue #157: a separate researcher wrote research.md in its own words, and
  // the writer's from_research lines had to text-match that wording. Research
  // reworded between rounds, the match broke, and setup looped failing boot
  // for no real reason. The fix is one session that reads the repo and writes
  // the recipe itself, so there is no separate wording to match.
  it("has no separate researcher role, workflow, or compiled lock", () => {
    for (const f of [
      "templates/bsf/factory-setup-researcher.md",
      "templates/workflows/factory-setup-researcher.md",
      "templates/compiled/factory-setup-researcher.lock.yml",
    ]) {
      expect(existsSync(join(ROOT, f)), f).toBe(false);
    }
  });

  it("the recipe workflow has no research job, and the writer needs only plan", () => {
    const recipe = parseYaml(readFileSync(join(TEMPLATES, "workflows/factory-setup-recipe.yml"), "utf8")) as {
      jobs: Record<string, { uses?: string; needs?: string | string[] }>;
    };
    expect(recipe.jobs["research"]).toBeUndefined();
    expect(recipe.jobs["research-budget"]).toBeUndefined();
    expect(recipe.jobs["writer"]?.needs).toEqual(["plan"]);
  });

  it("the setup agent researches a repair itself instead of reading a researcher's file", () => {
    const role = readFileSync(join(TEMPLATES, "bsf/factory-setup-agent.md"), "utf8");
    expect(role).not.toMatch(/read the researcher's file/);
    expect(role).not.toMatch(/from_research/);
  });
});
