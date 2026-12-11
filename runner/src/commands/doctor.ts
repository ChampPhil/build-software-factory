import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { GATES_CHECK } from "./gates-run.js";
import { measuredEnforcement } from "../lib/enforcement.js";
import { validate, type SchemaName } from "../lib/schema.js";
import { parseYaml } from "../lib/yaml.js";
import { staleLockFiles } from "./audit.js";
import { GUARDRAILS_PATH, parseGuardrails } from "../lib/guardrails.js";
import type { GitHub } from "../lib/github.js";
import { loadManifest } from "./sandbox.js";
import { FactoryStore } from "../lib/store.js";
import { DEFAULT_REFRESH_DAYS, PICTURE_PATH, ageDays, parsePicture } from "../lib/picture.js";

/**
 * `bsf doctor` — what is wrong with an installed factory.
 *
 * The skill's repair mode is required to "diagnose first and say what is
 * wrong, before changing anything", because a repair that silently fixes
 * three things teaches the user nothing about their own factory. This is that
 * diagnosis, and it changes nothing by design.
 *
 * It is not `bsf audit`. Audit asks whether something got past the gates on a
 * given commit. This asks whether the factory is installed and intact: the
 * files it needs, the secrets, the variables, the data ref, the workflows and
 * their lock files.
 */

export type Severity = "broken" | "degraded" | "note";

export interface Finding {
  readonly check: string;
  readonly severity: Severity;
  readonly detail: string;
  /** What would put it right. `null` when only a person can. */
  readonly repair: string | null;
}

export interface DoctorReport {
  readonly installed: boolean;
  /** How the default branch is guarded, when it could be read. */
  readonly enforcement?: "branch_protection" | "audit";
  readonly findings: readonly Finding[];
  readonly checked: readonly string[];
}

/**
 * The roles a factory configures: a model, a role file, a rubric.
 *
 * The conversation is not one of them: it is a plain job with a model setting
 * of its own (`models.brainstorm`) and nothing for a rubric to judge.
 */
const ROLES = ["triage", "spec", "builder", "verifier", "hardener", "scorer"] as const;
/**
 * Roles added after the first release. They need no model line of their own
 * (a stand-in model runs them), so a missing line says nothing about whether
 * they are wanted. They are always checked. Named by their file, so the
 * finder's model line (`guardrail_finder`) and its files (`guardrail-finder`)
 * are never confused.
 */
const ADDED_ROLES = ["briefer", "picture", "guardrail-finder"] as const;
type RoleName = (typeof ROLES)[number] | (typeof ADDED_ROLES)[number];
/**
 * The fix for a missing file the factory itself ships: the update install
 * writes back exactly the files that are missing and keeps the user's own.
 * It is not "re-run setup", which starts the whole thing again.
 */
const UPDATE_INSTALL =
  "run the update install: `node scripts/install-factory.mjs --into <checkout>` from the skill folder (it restores missing files and keeps yours; see references/re-running.md)";

const CONTEXT = ["feature-map.md", "runbook.md", "fundamentals.md", "history.md"] as const;
const TRIGGERS = [
  "factory-intake.yml",
  "factory-talk.yml",
  "factory-run.yml",
  "factory-gates.yml",
  "factory-policy.yml",
  "factory-rollup.yml",
  "factory-merge.yml",
  "factory-garden.yml",
  "factory-audit.yml",
  "factory-conflicts.yml",
  "factory-review.yml",
  "factory-sync.yml",
  "factory-upgrade.yml",
] as const;

/** Secrets and variables the workflows read. Names only; values are never read. */
/**
 * Used only when no factory workflow is installed yet to read the real list
 * from. Once one is, the requirement is whatever the workflows reference.
 */
const FALLBACK_SECRETS = ["FACTORY_APP_PRIVATE_KEY"] as const;
const FALLBACK_VARS = ["FACTORY_APP_CLIENT_ID"] as const;

/**
 * The secrets and variables the installed factory workflows actually use.
 *
 * Derived rather than listed. A hardcoded list said ANTHROPIC_API_KEY while
 * every role workflow asked for MODEL_API_KEY, which nothing created — so a
 * repo could pass this check and then fail every role job at startup. Reading
 * the workflows means the requirement follows whichever engine each role uses,
 * with no map of engines to key names to keep in step.
 */
export function referencedInWorkflows(root: string): {
  secrets: string[];
  vars: string[];
  optionalVars: string[];
} {
  const dir = join(root, ".github", "workflows");
  const secrets = new Set<string>();
  const required = new Set<string>();
  const seen = new Set<string>();
  if (!existsSync(dir)) return { secrets: [], vars: [], optionalVars: [] };
  for (const f of readdirSync(dir)) {
    if (!/^factory-.*\.(md|ya?ml)$/.test(f) || f.endsWith(".lock.yml")) continue;
    for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
      for (const m of line.matchAll(/\$\{\{[^}]*?\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
        if (m[1] !== undefined && m[1] !== "GITHUB_TOKEN") secrets.add(m[1]);
      }
      for (const m of line.matchAll(/\$\{\{[^}]*?\bvars\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
        const name = m[1];
        if (name === undefined) continue;
        seen.add(name);
        // A variable bound only to an uppercase env name reaches a step that
        // can supply its own default, so its absence is the step's business.
        // Anywhere else — an engine's model, an App's client id, an action's
        // input — an empty string is configuration that is simply wrong.
        const key = /^\s*([A-Za-z0-9_-]+)\s*:/.exec(line)?.[1] ?? "";
        if (!/^[A-Z][A-Z0-9_]*$/.test(key)) required.add(name);
      }
    }
  }
  return {
    secrets: [...secrets].sort(),
    vars: [...required].sort(),
    optionalVars: [...seen].filter((v) => !required.has(v)).sort(),
  };
}

/**
 * The launchers under `.factory/bin` that git records without the execute bit.
 *
 * A Windows checkout drops modes, so a launcher committed from there is stored
 * as 100644, and the workflow that copies it onto PATH dies with "permission
 * denied" on its first line. Reading the committed mode (not the file on disk)
 * is the only check that matches what Actions will check out. `null` means
 * this is not a git repo, so there is nothing to say.
 */
export function execBitProblems(root: string): string[] | null {
  let out: string;
  try {
    out = execFileSync("git", ["ls-files", "-s", "--", ".factory/bin"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
  const bad: string[] = [];
  for (const line of out.split("\n")) {
    const m = /^(\d{6}) \S+ \d\t(.+)$/.exec(line);
    if (m !== null && m[1] !== "100755" && isLauncher(m[2]!)) bad.push(m[2]!);
  }
  return bad;
}

/**
 * True when a path under `.factory/bin` is a program a workflow runs.
 *
 * The folder also holds data (the packed runner, its version stamp and the
 * record of installed files) and the Windows launcher; none of those are executed on
 * GitHub's Linux machines, so none need the execute bit.
 *
 * path: the repository-relative path from `git ls-files`.
 */
function isLauncher(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  return !name.endsWith(".cmd") && !name.endsWith(".tgz") && name !== "VERSION" && name !== "MANIFEST";
}

/** Re-commit the modes: stage the bit, which the caller then commits. */
export function restoreExecBits(root: string, files: readonly string[]): boolean {
  try {
    execFileSync("git", ["update-index", "--chmod=+x", "--", ...files], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export interface DoctorOptions {
  /** Stage the execute bit on launchers that lack it, and look again once. */
  readonly fixModes?: boolean;
  readonly root: string;
  /** Omitted for a local-only check: everything needing the API is skipped. */
  readonly gh?: GitHub;
  readonly dataRef?: string;
  /** For tests: the moment the picture's age is measured against. */
  readonly now?: Date;
}

export async function runDoctor(opts: DoctorOptions): Promise<DoctorReport> {
  const findings: Finding[] = [];
  const checked: string[] = [];
  const def = join(opts.root, ".factory/definition");

  const add = (check: string, severity: Severity, detail: string, repair: string | null) =>
    void findings.push({ check, severity, detail, repair });
  const did = (check: string) => void checked.push(check);

  /* ------------------------------------------------- is there a factory here */

  did("definition");
  if (!existsSync(join(def, "factory.yaml"))) {
    // Not a fault. The skill calls this to find out which mode it is in, and
    // "there is no factory here yet" is the answer that means plain setup.
    add(
      "definition",
      "note",
      ".factory/definition/factory.yaml is not there, so this repo has no factory yet",
      "run the setup skill to install one",
    );
    return { installed: false, findings, checked };
  }

  /* ----------------------------------------------------------- exec bits */

  did("exec-bits");
  {
    let bad = execBitProblems(opts.root);
    if (bad !== null && bad.length > 0 && opts.fixModes === true) {
      // One retry: an antivirus scan can hold the index for a moment on Windows.
      if (!restoreExecBits(opts.root, bad)) restoreExecBits(opts.root, bad);
      bad = execBitProblems(opts.root);
    }
    if (bad !== null && bad.length > 0) {
      add(
        "exec-bits",
        "broken",
        `${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} committed without the execute bit, so every workflow that runs them fails with "permission denied"`,
        `run \`bsf doctor --fix-modes\` and commit the change (git update-index --chmod=+x ${bad.join(" ")})`,
      );
    }
  }

  /* ---------------------------------------------------------- the definition */

  for (const [file, schema] of [
    ["factory.yaml", "factory"],
    ["policy.yaml", "policy"],
  ] as const) {
    const path = join(def, file);
    if (!existsSync(path)) {
      add("definition", "broken", `${file} is missing`, UPDATE_INSTALL);
      continue;
    }
    const problem = yamlProblem(path, schema);
    if (problem !== null) {
      add(
        "definition",
        "broken",
        `${file} does not match its schema: ${problem}`,
        // Not repairable without a decision: the file holds the user's own
        // choices, and overwriting it with a template would discard them.
        null,
      );
    }
  }

  // Which roles this factory actually needs, from its own models block
  // rather than from a list here: a role no pipeline uses being absent is
  // not a fault, and the factory decides which those are.
  const config = readYaml(join(def, "factory.yaml"));
  const wantedRoles = rolesOf(config);

  did("roles");
  for (const role of wantedRoles) {
    if (!existsSync(join(def, "roles", `${role}.yaml`))) {
      add(
        "roles",
        // factory.yaml names a model for this role, so something expects to
        // run it; without its config that step fails rather than degrades.
        "broken",
        `roles/${role}.yaml is missing, but factory.yaml gives ${role} a model, so that step cannot run`,
        // Not "drop it from factory.yaml": the schema requires a model for
        // every role, so removing one makes factory.yaml invalid instead.
        UPDATE_INSTALL,
      );
    }
  }

  did("context");
  for (const file of CONTEXT) {
    const path = join(def, "context", file);
    if (!existsSync(path)) {
      add("context", "degraded", `context/${file} is missing`, UPDATE_INSTALL);
    } else if (readFileSync(path, "utf8").trim() === "") {
      // An empty context file is worse than a missing one: the roles load it
      // and get nothing, and nothing says why their work is poor.
      add("context", "degraded", `context/${file} is empty`, null);
    }
  }

  did("rubrics");
  for (const file of rubricsOf(config)) {
    if (!existsSync(join(def, "rubrics", file))) {
      add("rubrics", "degraded", `rubrics/${file} is missing, so that pipeline cannot be scored`, UPDATE_INSTALL);
    }
  }

  /* ----------------------------------------------------------- the guardrails */

  did("guardrails");
  for (const [file, schema] of [
    ["baselines.json", "baselines"],
    ["coverage.json", "coverage"],
  ] as const) {
    const path = join(opts.root, ".factory/guardrails", file);
    if (!existsSync(path)) continue; // Legitimately absent on a clean repo.
    const problem = jsonProblem(path, schema);
    if (problem !== null) {
      add(
        "guardrails",
        "broken",
        `guardrails/${file} does not match its schema: ${problem}`,
        // The gates read these every run; a broken one fails every PR.
        null,
      );
    }
  }

  const listPath = join(opts.root, GUARDRAILS_PATH);
  if (existsSync(listPath)) {
    try {
      parseGuardrails(readFileSync(listPath, "utf8"));
    } catch (err) {
      // The gates read the list every run; a broken one fails every PR.
      add("guardrails", "broken", `guardrails/guardrails.yaml does not match its schema: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`, null);
    }
  }

  /* ------------------------------------------------------------- the workflows */

  did("workflows");
  const wf = join(opts.root, ".github/workflows");
  const roleWorkflows = wantedRoles;
  if (!existsSync(wf)) {
    add("workflows", "broken", ".github/workflows is not there", UPDATE_INSTALL);
  } else {
    const present = new Set(readdirSync(wf));
    for (const file of TRIGGERS) {
      if (!present.has(file)) {
        add("workflows", "broken", `${file} is missing, so that part of the factory never fires`, UPDATE_INSTALL);
      }
    }
    for (const role of roleWorkflows) {
      if (!present.has(`factory-role-${role}.md`)) {
        add("workflows", "broken", `factory-role-${role}.md is missing`, UPDATE_INSTALL);
      }
    }
    // A role's prompt is a file its workflow imports when a run starts. Without it
    // the role would run with nothing to follow.
    for (const file of [...present].filter((f) => /^factory-.*\.md$/.test(f)).sort()) {
      const text = readFileSync(join(wf, file), "utf8");
      for (const m of text.matchAll(/\{\{#runtime-import (\.github\/bsf\/[^\s}]+)\}\}/g)) {
        if (!existsSync(join(opts.root, m[1]!))) {
          add("workflows", "broken", `${file} gets its instructions from ${m[1]!}, and that file is missing, so the role would run with nothing to follow`, UPDATE_INSTALL);
        }
      }
    }
    findings.push(...(await staleLockFiles(opts.root, ".github/workflows")).map(lockFinding));
  }

  /* ------------------------------------------- what only the API can tell us */

  if (opts.gh === undefined) {
    add(
      "remote",
      "note",
      "secrets, variables and the data ref were not checked: no repo was given",
      "re-run with --repo OWNER/REPO",
    );
    return { installed: true, findings, checked };
  }

  const referenced = referencedInWorkflows(opts.root);
  // FACTORY_SANDBOX_ENV carries test-mode keys for sandboxes that need them.
  // Every role that starts a sandbox references it, but it is required only
  // when the manifest actually sources a variable from a secret.
  const needsSandboxSecret = (() => {
    const loaded = loadManifest(opts.root);
    return loaded.kind === "ok" && loaded.manifest.env.some((v) => v.secret !== undefined);
  })();
  // The recompiler App is optional; its credentials are needed only once
  // factory.yaml turns it on. Its workflow checks for them and stands down.
  const recompilerOn = (() => {
    try {
      const doc = parseYaml(readFileSync(join(opts.root, ".factory/definition/factory.yaml"), "utf8")) as {
        recompiler?: { enabled?: boolean };
      };
      return doc.recompiler?.enabled === true;
    } catch {
      return false;
    }
  })();
  // COPILOT_GITHUB_TOKEN is declared `required: false` by every compiled role
  // workflow: gh-aw hands it only to its check for an OAuth token, and the
  // Claude engine runs on ANTHROPIC_API_KEY. The live harness runs real Claude
  // without it, so reporting it broken made a working factory fail doctor.
  const optional = (name: string): boolean =>
    (name === "FACTORY_SANDBOX_ENV" && !needsSandboxSecret) ||
    (name.startsWith("RECOMPILER_APP_") && !recompilerOn) ||
    name === "COPILOT_GITHUB_TOKEN";
  const fromWorkflows = referenced.secrets.filter((s) => !optional(s));
  const REQUIRED_SECRETS = fromWorkflows.length > 0 ? fromWorkflows : FALLBACK_SECRETS;
  const requiredVars = referenced.vars.filter((v) => !optional(v));
  const REQUIRED_VARS = requiredVars.length > 0 ? requiredVars : FALLBACK_VARS;

  did("secrets");
  const secretNames = await names(opts.gh, "actions/secrets", (r) => r.secrets);
  if (secretNames === null) {
    add("secrets", "note", "the secret list could not be read; the token may lack the scope", null);
  } else {
    for (const want of REQUIRED_SECRETS) {
      if (!secretNames.includes(want)) {
        add(
          "secrets",
          "broken",
          `the ${want} secret is not set, so every run that needs it fails`,
          // Only the user can: a secret's value must never pass through here.
          null,
        );
      }
    }
  }

  did("variables");
  const varNames = await names(opts.gh, "actions/variables", (r) => r.variables);
  if (varNames === null) {
    add("variables", "note", "the variable list could not be read", null);
  } else {
    for (const want of REQUIRED_VARS) {
      if (!varNames.includes(want)) {
        add("variables", "broken", `the ${want} variable is not set`, "re-run the App setup step");
      }
    }
  }

  did("data ref");
  const ref = opts.dataRef ?? "refs/factory/data";
  const hasRef = await refExists(opts.gh, ref);
  if (hasRef === null) {
    add("data ref", "note", `${ref} could not be checked`, null);
  } else if (!hasRef) {
    add(
      "data ref",
      "degraded",
      `${ref} does not exist yet, so there is no run history to read`,
      // Not broken: the first run creates it.
      "nothing — the first run creates it",
    );
  }

  did("picture");
  if (hasRef === true) {
    const read = await new FactoryStore(opts.gh).data.read(PICTURE_PATH).then(
      (text) => ({ text }),
      () => null,
    );
    const f = pictureFinding(read === null ? undefined : read.text, refreshDaysOf(config), (opts.now ?? new Date()).toISOString());
    if (f !== null) add("picture", f.severity, f.detail, f.repair);
  }

  did("how to use the product");
  if (existsSync(join(opts.root, ".factory/sandbox/manifest.json")) && !existsSync(join(opts.root, ".factory/sandbox/how-to-use.md"))) {
    add(
      "how to use the product",
      "note",
      "there is no .factory/sandbox/how-to-use.md, the page that tells the agents how to use the product. The factory writes a default one from the sandbox recipe on every run, so the agents are not left without it",
      "to change what it says, commit your own .factory/sandbox/how-to-use.md; the factory then leaves yours alone",
    );
  }

  did("event policy");
  const policy = await eventPolicyFinding(opts.gh);
  if (policy !== null) add("event policy", "broken", policy.detail, policy.repair);

  did("enforcement");
  const enforcement = await measuredEnforcement(opts.gh, GATES_CHECK);

  return { installed: true, findings, checked, ...(enforcement === null ? {} : { enforcement }) };
}

/** The policy the owner adds: lets the factory's own workflows run on pull requests. */
export const POLICY_EVENTS = ["pull_request_target","pull_request","pull_request_review","pull_request_review_comment","merge_group","push","schedule","check_run","check_suite","issues","issue_comment","workflow_run","workflow_call","workflow_dispatch"] as const;
const POLICY_BODY = JSON.stringify({ name: "factory: allow its workflows", enforcement: "active", conditions: { workflow_path: { include: [".github/workflows/factory-*.yml"], exclude: [] } }, rules: [{ type: "restrict_action_events", parameters: { allowed_events: POLICY_EVENTS } }] });

/**
 * On a public repository, GitHub refuses to start a workflow that runs on a
 * pull request unless the owner has added an Actions policy that allows it.
 * Without one, the factory's checks fail the moment they start and nothing
 * says why. Private repositories are not held to this, and a repository whose
 * answer cannot be read is not called broken, because we cannot tell.
 *
 * The factory never adds the policy itself: it widens what a trigger may do,
 * so the owner decides.
 *
 * gh: the repository's API.
 * Returns the finding, or null when there is nothing to say.
 */
export async function eventPolicyFinding(gh: GitHub): Promise<{ detail: string; repair: string } | null> {
  let policies: unknown;
  try {
    const repo = await gh.get<{ private?: boolean }>(`repos/${gh.repo}`);
    if (repo.private !== false) return null;
    policies = await gh.get<unknown>(`repos/${gh.repo}/actions/policies`);
  } catch {
    return null;
  }
  const list = Array.isArray(policies) ? policies : ((policies as { policies?: unknown } | null)?.policies ?? []);
  if (!Array.isArray(list)) return null;
  const allows = list.some((p: { enforcement?: string; rules?: { type?: string; parameters?: { allowed_events?: unknown } }[] }) =>
    p?.enforcement === "active" &&
    (p.rules ?? []).some((r) => r.type === "restrict_action_events" && Array.isArray(r.parameters?.allowed_events) && ["pull_request_target", "pull_request"].every((e) => (r.parameters!.allowed_events as unknown[]).includes(e))),
  );
  if (allows) return null;
  return {
    detail:
      "this repository is public, and GitHub does not let a public repository start workflows that run on a pull request until its owner allows it. Right now the factory's checks stop the moment they start, so nothing it does will work",
    repair:
      `the repository owner adds one Actions policy (Settings, then Actions, then Policies), or makes this call: \`gh api -X POST repos/${gh.repo}/actions/policies --input -\` with the body ${POLICY_BODY}. The factory does not add it for you, because it widens what a workflow may do`,
  };
}

/** How often factory.yaml says the picture of the repo is rebuilt. */
function refreshDaysOf(config: unknown): number {
  const n = (config as { context?: { refresh_days?: unknown } } | null)?.context?.refresh_days;
  return typeof n === "number" && n > 0 ? n : DEFAULT_REFRESH_DAYS;
}

/**
 * What the doctor says about the picture of the repo, in plain words. It is
 * never "broken": every role falls back to the owners' files without it. It
 * is "degraded" when there is none or the refresh has stopped, and a note
 * otherwise, so the person always sees whether it is there and how old.
 */
export function pictureFinding(
  /** The file's text; `null` when it is not there; `undefined` when it could not be read. */
  text: string | null | undefined,
  refreshDays: number,
  now: string,
): { severity: Severity; detail: string; repair: string | null } {
  if (text === undefined) {
    return { severity: "note", detail: "the picture of this repo could not be read from the factory's data", repair: null };
  }
  const picture = parsePicture(text);
  if (picture === null) {
    return {
      severity: "degraded",
      detail:
        text === null
          ? "there is no picture of this repo yet, so agents read only what the owners wrote and find the rest in the code themselves"
          : "the picture of this repo is there but cannot be read, so agents ignore it",
      repair: "nothing: the next scheduled refresh builds it",
    };
  }
  const days = ageDays(picture.built_at, now);
  const old = days === 1 ? "1 day old" : `${days} days old`;
  // Twice the refresh time: one late refresh is not worth a word, two means it has stopped.
  if (days >= refreshDays * 2) {
    return {
      severity: "degraded",
      detail: `the picture of this repo is ${old} and should be rebuilt every ${refreshDays} days, so the refresh has stopped`,
      repair: "run the picture workflow by hand, and find out why it did not run by itself",
    };
  }
  return { severity: "note", detail: `the picture of this repo is there and ${old} (rebuilt every ${refreshDays} days)`, repair: null };
}

function lockFinding(f: { readonly kind: string; readonly detail: string }): Finding {
  return {
    check: "workflows",
    // A stale lock file is the one gh-aw refuses to run, so the role silently
    // never starts. That is broken, not a note.
    severity: "broken",
    detail: f.detail,
    repair: "recompile with gh-aw, or let the recompiler App do it",
  };
}

/** The roles this factory names a model for, in a stable order. */
export function rolesOf(config: unknown): readonly RoleName[] {
  const models = (config as { models?: Record<string, unknown> } | null)?.models;
  if (models === undefined || models === null) return [...ROLES, ...ADDED_ROLES];
  const named = ROLES.filter((r) => models[r] !== undefined);
  // A factory with an empty or unrecognizable models block is checked against
  // every role rather than against none: silence here would hide a missing
  // role file behind a second mistake.
  return [...(named.length === 0 ? ROLES : named), ...ADDED_ROLES];
}

/**
 * The pipelines whose runs the scorer grades, so the only ones with a rubric.
 * factory.yaml's `pipelines` block also holds settings for pipelines that are
 * never scored (definition_change, conflict_fix) or are not pipelines at all
 * (concurrency, shares); a rubric for those does not exist and is not missing.
 */
const SCORED_PIPELINES = ["product_work", "gardening", "hardening"] as const;

/** One rubric per scored pipeline the config names, plus the shared one. */
export function rubricsOf(config: unknown): readonly string[] {
  const pipelines = (config as { pipelines?: Record<string, unknown> } | null)?.pipelines;
  const names = pipelines === undefined || pipelines === null ? [] : Object.keys(pipelines);
  const scored = names.filter((n) => (SCORED_PIPELINES as readonly string[]).includes(n));
  const wanted = scored.length === 0 ? [...SCORED_PIPELINES] : scored;
  return [...wanted.map((n) => `${n}.yaml`), "shared.yaml"];
}

function readYaml(path: string): unknown {
  try {
    return parseYaml(readFileSync(path, "utf8"));
  } catch {
    // Already reported by the definition check; this one just falls back to
    // checking every role rather than failing twice for the same reason.
    return null;
  }
}

function yamlProblem(path: string, schema: SchemaName): string | null {
  let doc: unknown;
  try {
    doc = parseYaml(readFileSync(path, "utf8"));
  } catch (err) {
    return `could not be parsed (${String(err).slice(0, 120)})`;
  }
  return schemaProblem(schema, doc);
}

function jsonProblem(path: string, schema: SchemaName): string | null {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return `is not valid JSON (${String(err).slice(0, 120)})`;
  }
  return schemaProblem(schema, doc);
}

function schemaProblem(schema: SchemaName, doc: unknown): string | null {
  const res = validate(schema, doc);
  if (res.ok) return null;
  return res.errors
    .slice(0, 3)
    .map((e) => `${e.path} ${e.message}`)
    .join("; ");
}

async function names(
  gh: GitHub,
  path: string,
  pick: (r: { secrets?: { name: string }[]; variables?: { name: string }[] }) => { name: string }[] | undefined,
): Promise<readonly string[] | null> {
  try {
    const r = await gh.get<{ secrets?: { name: string }[]; variables?: { name: string }[] }>(
      `repos/${gh.repo}/${path}?per_page=100`,
    );
    return (pick(r) ?? []).map((s) => s.name);
  } catch {
    return null;
  }
}

async function refExists(gh: GitHub, ref: string): Promise<boolean | null> {
  try {
    await gh.get(`repos/${gh.repo}/git/${ref}`);
    return true;
  } catch (err) {
    if (/not found/i.test(String(err))) return false;
    return null;
  }
}

export function formatReport(report: DoctorReport): string {
  if (!report.installed) {
    return report.findings.map((f) => `${f.severity.padEnd(9)} ${f.detail}`).join("\n");
  }
  const guarded =
    report.enforcement === undefined
      ? []
      : [
          report.enforcement === "audit"
            ? "enforcement: audit (nothing requires factory/gates here; merge when it passes, and factory-audit checks afterwards)"
            : "enforcement: branch_protection (the default branch requires factory/gates)",
        ];
  if (report.findings.length === 0) {
    return [`nothing wrong (${report.checked.join(", ")} all checked)`, ...guarded].join("\n");
  }
  const order: Record<Severity, number> = { broken: 0, degraded: 1, note: 2 };
  const lines = [...report.findings]
    .sort((a, b) => order[a.severity] - order[b.severity])
    .map((f) => `${f.severity.padEnd(9)} ${f.check.padEnd(11)} ${f.detail}${f.repair === null ? "" : `\n${" ".repeat(22)}→ ${f.repair}`}`);
  const broken = report.findings.filter((f) => f.severity === "broken").length;
  return [
    ...lines,
    ...guarded,
    "",
    broken > 0
      ? `${broken} thing(s) broken. Nothing has been changed; fix these before relying on the factory.`
      : "Nothing broken. Nothing has been changed.",
  ].join("\n");
}
