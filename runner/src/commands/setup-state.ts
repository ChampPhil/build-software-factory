/**
 * setup-state.ts — deterministic local setup state machine stored at `.factory/setup-state.json`.
 *
 * WHY THIS EXISTS
 *
 * Factory setup is a multi-step, ~1-hour multi-chore workflow spanning local
 * scripts, human approvals, and GitHub Actions boots. Relying on prose memory
 * across dozens of tool calls and context compactions causes weaker models to
 * execute steps out of order, skip the grouped environment-key review,
 * resurrect pre-uninstall `.factory/` files from git history, spin blindly on
 * identical CI failures, or stop mid-turn after a status summary.
 *
 * This module persists a small, git-excluded JSON state file and exposes
 * `bsf setup next`, `bsf setup complete <step>`, `bsf setup confirm-env`,
 * `bsf setup record-boot`, `bsf setup local-status`, and `bsf setup reset` so
 * any coding agent has one mechanical source of truth after every action.
 */

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Relative path of the local setup state file inside a target repository. */
export const SETUP_STATE_REL = ".factory/setup-state.json";

/** Ordered identifiers for every step of the local-first factory setup. */
export const LOCAL_SETUP_STEPS = [
  "preflight",
  "user_choices",
  "anthropic_key",
  "github_app",
  "env_review",
  "assess",
  "bootstrap_pr",
  "sandbox_boot_stage1",
  "sandbox_boot_stage2",
  "guardrails_static",
  "guardrails_formal",
  "guardrails_runtime",
  "guardrails_prose",
  "compliance_estimate",
  "comply_static_formal",
  "comply_prose",
  "comply_runtime",
  "record_audit",
  "define_and_instrument",
  "switch_on_and_smoke",
] as const;

/** Union of valid local setup step names. */
export type LocalSetupStep = (typeof LOCAL_SETUP_STEPS)[number];

/**
 * Metadata describing one step in the local setup state machine.
 *
 * @property id - Canonical step identifier matching `LOCAL_SETUP_STEPS`.
 * @property number - 1-based step number displayed to the agent and user.
 * @property title - Short plain-English title of the step.
 * @property instruction - Exact next command or action the agent should execute.
 * @property humanGate - True when this step requires explicit user input before advancing.
 */
export interface LocalStepSpec {
  readonly id: LocalSetupStep;
  readonly number: number;
  readonly title: string;
  readonly instruction: string;
  readonly humanGate: boolean;
  /** The exact question to put to the person at this gate, given their choices. */
  readonly gateQuestion?: (choices: LocalSetupState["choices"]) => string;
}

/**
 * Recorded outcome of one `factory-setup-check.yml` attempt for circuit-breaker tracking.
 *
 * @property attempt - 1-based sequential boot attempt counter.
 * @property stage - Which stage (`1` deterministic trial or `2` Playwright walkthrough) ran.
 * @property status - Outcome of the boot (`pass` or `fail`).
 * @property runId - Optional GitHub Actions run ID for traceability.
 * @property errorHash - Short SHA-256 fingerprint of the normalized failure string (null on pass).
 * @property errorSummary - First 240 chars of the error text (null on pass).
 * @property at - ISO timestamp when this boot attempt was recorded.
 */
export interface BootAttemptRecord {
  readonly attempt: number;
  readonly stage: 1 | 2;
  readonly status: "pass" | "fail";
  readonly runId: string | null;
  readonly errorHash: string | null;
  readonly errorSummary: string | null;
  readonly at: string;
}

/** The stages a boot passes through, in order; a boot's progress is how far along this it got. */
export const BOOT_STAGES = ["install", "build", "seed", "run", "sign_in", "probes", "test", "walkthrough"] as const;

/** One stage of {@link BOOT_STAGES}. */
export type BootStage = (typeof BOOT_STAGES)[number];

/**
 * One boot as `bsf setup boot` recorded it from the files the run uploaded.
 *
 * runId: the Actions run.
 * head: the commit it booted.
 * stage: what was dispatched, `boot` or `walkthrough`.
 * furthest: the furthest stage passed with every stage before it passed; null when not even install passed.
 * journeysOk: walkthrough journeys that passed, which counts as progress within the walkthrough stage.
 * failing: each failing stage with a hash of its output tail, so the same failure is recognised.
 * cancelled: the run was cancelled; it counts toward nothing.
 * at: when it was recorded.
 */
export interface BootRecord {
  readonly runId: string;
  readonly head: string;
  readonly stage: "boot" | "walkthrough";
  readonly furthest: BootStage | null;
  readonly journeysOk: number;
  readonly failing: readonly { readonly stage: string; readonly tailHash: string }[];
  readonly cancelled: boolean;
  readonly at: string;
  /** Set when the boot was told to stop after this stage; such a boot is not counted for progress. */
  readonly until?: string;
}

/** How many boots in a row may fail to beat the best one before the approach has to change. */
export const PROGRESS_BREAKER_BOOTS = 3;

/**
 * A boot's progress as a number: the furthest stage's position, plus a fraction for walkthrough journeys.
 *
 * r: the boot.
 */
export function bootProgress(r: BootRecord): number {
  const stage = r.furthest === null ? -1 : BOOT_STAGES.indexOf(r.furthest);
  return stage + Math.min(r.journeysOk, 999) / 1000;
}

/**
 * Whether the boots since the last reset have stopped making progress.
 *
 * A boot makes progress when it gets further than every boot before it;
 * cancelled runs and boots told to stop early count for nothing. After PROGRESS_BREAKER_BOOTS boots in a
 * row that do not, the breaker trips.
 *
 * boots: every recorded boot, oldest first.
 * resetAt: the index from which boots count again, set when the breaker last tripped.
 * Returns whether it tripped, how many boots in a row made no progress, and the best progress so far.
 */
export function progressBreaker(boots: readonly BootRecord[], resetAt = 0): { tripped: boolean; sinceBest: number; best: number } {
  // Progress is any of three things, because each alone missed real progress:
  // getting further through the stages; passing more walkthrough journeys
  // than any boot before (a walkthrough-only boot whose trial wobbled at an
  // earlier stage used to hide a rising journey count); or no longer failing
  // a stage the previous boot failed, into a set of failing stages never seen
  // before. A failure is known by its stage, not its output: the tail of the
  // same failure differs on every run (times, ids), so counting tails as
  // fixes would never let the breaker trip.
  let best = -Infinity;
  let bestJourneys = 0;
  let sinceBest = 0;
  let previous: ReadonlySet<string> | null = null;
  const seen = new Set<string>();
  boots.forEach((b, i) => {
    if (b.cancelled || b.until !== undefined) return;
    const p = bootProgress(b);
    const failing = new Set(b.failing.map((f) => f.stage));
    const key = [...failing].sort().join("|");
    const fixedOne = previous !== null && [...previous].some((f) => !failing.has(f)) && !seen.has(key);
    const moreJourneys = b.journeysOk > bestJourneys;
    if (p > best || moreJourneys || fixedOne) {
      best = Math.max(best, p);
      bestJourneys = Math.max(bestJourneys, b.journeysOk);
      sinceBest = 0;
    } else if (i >= resetAt) sinceBest++;
    seen.add(key);
    previous = failing;
  });
  return { tripped: sinceBest >= PROGRESS_BREAKER_BOOTS, sinceBest, best };
}

/**
 * Persisted local setup state stored in `.factory/setup-state.json`.
 *
 * @property version - Schema version (`1`).
 * @property createdAt - ISO timestamp when setup state was initialized.
 * @property updatedAt - ISO timestamp of the latest state mutation.
 * @property completed - Map of step IDs to ISO completion timestamps.
 * @property notes - Optional short notes attached when completing a step.
 * @property choices - User preferences recorded during `user_choices` (`autoMerge`, `localHook`).
 * @property envConfirmed - True only after explicit user confirmation via `bsf setup confirm-env`.
 * @property bootAttempts - Chronological log of `factory-setup-check.yml` runs.
 * @property lastErrorHash - Fingerprint of the most recent failing boot error (null after a pass).
 * @property consecutiveSameError - Count of consecutive failing boots with identical `errorHash`.
 * @property circuitBreakerTripped - True when `consecutiveSameError >= 2`; cleared by a new error or pass.
 */
export interface LocalSetupState {
  readonly version: 1;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completed: Readonly<Partial<Record<LocalSetupStep, string>>>;
  readonly notes: Readonly<Partial<Record<LocalSetupStep, string>>>;
  readonly choices: {
    readonly autoMerge?: "on" | "off";
    readonly localHook?: "on" | "off";
  };
  readonly envConfirmed: boolean;
  readonly bootAttempts: readonly BootAttemptRecord[];
  readonly lastErrorHash: string | null;
  readonly consecutiveSameError: number;
  readonly circuitBreakerTripped: boolean;
  /** Boots recorded by `bsf setup boot`, oldest first. */
  readonly boots?: readonly BootRecord[];
  /** Index into `boots` from which the progress breaker counts again. */
  readonly progressResetAt?: number;
  /** True from a progress-breaker trip until the next boot is recorded. */
  readonly progressTripped?: boolean;
  /**
   * When setup finished. The state is kept, not deleted, so the next
   * `bsf setup next` still says SETUP_COMPLETE instead of starting over and
   * calling the installed factory's files resurrected.
   */
  readonly completedAt?: string;
}

/**
 * The money question, word for word. `references/what-to-say.md` carries the same
 * words as its `money-question` message, and a test keeps the two equal.
 * The parts in angle brackets are filled in from the estimate before it is said.
 */
export const MONEY_QUESTION =
  "Making your code follow every rule will use your Anthropic account on GitHub: at most <most the boots can cost> in dollars, " +
  "which is part of the <monthly limit> you can spend each month. <what is already spent> of it is spent so far. " +
  "Shall I go ahead, or would you like to change the monthly limit first?";

/** Static step catalog in exact execution order. */
export const STEP_SPECS: readonly LocalStepSpec[] = [
  {
    id: "preflight",
    number: 1,
    title: "Preflight checks",
    instruction:
      "Run `node <skill>/scripts/preflight.mjs` to verify clean working tree, gh auth, and repo plan, then run `bsf setup complete preflight`.",
    humanGate: false,
  },
  {
    id: "user_choices",
    number: 2,
    title: "Record user preferences",
    instruction:
      "Ask the user for auto-merge (`on`/`off`) and local correction hook (`on`/`off`), then run `bsf setup complete user_choices --auto-merge <on|off> --local-hook <on|off>`.",
    humanGate: true,
  },
  {
    id: "anthropic_key",
    number: 3,
    title: "Verify ANTHROPIC_API_KEY",
    instruction:
      "Confirm `ANTHROPIC_API_KEY` exists on the repository (or guide the user to add it and wait via `wait-for.mjs secret`), then run `bsf setup complete anthropic_key`.",
    humanGate: true,
  },
  {
    id: "github_app",
    number: 4,
    title: "Install Factory GitHub App",
    instruction:
      "Run `node <skill>/scripts/create-app.mjs` (never create a duplicate App if `FACTORY_APP_CLIENT_ID` is already set) and verify installation on this repo only, then run `bsf setup complete github_app`.",
    humanGate: true,
  },
  {
    id: "env_review",
    number: 5,
    title: "Screen & confirm FACTORY_SANDBOX_ENV [HARD GATE]",
    instruction:
      "Run `node <skill>/scripts/env-screen.mjs --list-only` (or `--development`), show the user EVERY grouped key name (names only, never values) plus missing keys, ask if any local key is a real production credential, upload excluding any `fake`/`ignore` keys, and after explicit user confirmation run `bsf setup confirm-env`.",
    humanGate: true,
  },
  {
    id: "assess",
    number: 6,
    title: "Mine history & write assessment",
    instruction:
      "Run `bsf mine-corrections`, classify findings locally into `classes.json`, write `assessment.json` + `assessment.md`, verify with `bsf assess check`, then run `bsf setup complete assess`.",
    humanGate: false,
  },
  {
    id: "bootstrap_pr",
    number: 7,
    title: "Install factory & merge bootstrap PR",
    instruction:
      "Run `node <skill>/scripts/install-factory.mjs`, open the bootstrap PR (NEVER restore old `.factory/` files from git history), wait for merge, pull default branch, then run `bsf setup complete bootstrap_pr`.",
    humanGate: true,
  },
  {
    id: "sandbox_boot_stage1",
    number: 8,
    title: "Sandbox design & Stage 1 deterministic boot",
    instruction:
      "Design `.factory/sandbox/manifest.json` on `factory/setup`, commit and push it, then run `bsf setup boot`. It checks the recipe, dispatches the boot on GitHub, waits, downloads what the run uploaded into `.factory/setup/boots/<run-id>/`, records the boot, and prints the phases, the failures and what changed since the last boot. Fix what it names and run it again; add `--until STAGE` to stop early while fixing an early stage.",
    humanGate: false,
  },
  {
    id: "sandbox_boot_stage2",
    number: 9,
    title: "Stage 2 Playwright journey walkthrough",
    instruction:
      "Verify Stage 2 Playwright walkthrough passes on `factory-setup-check.yml` (or record N/A for non-UI repos), then run `bsf setup complete sandbox_boot_stage2`.",
    humanGate: false,
  },
  {
    id: "guardrails_static",
    number: 10,
    title: "Static guardrails: the preset pack plus many of this repo's own",
    instruction:
      "Say the `start-guardrails` and `guardrail-intro` messages from `references/what-to-say.md`. Then follow `references/phase-3-guardrails.md` §1 and §2: write every static guardrail into `.factory/guardrails/guardrails.yaml` (the language's preset pack, plus every custom rule the repo's patterns, structure, public API, dependency edges and prose let a tool check), configure each on the tool the repo already runs, and run `bsf guardrails prove` until every one fails on its bad example and passes on its good one. Then run `bsf setup complete guardrails_static`.",
    humanGate: false,
  },
  {
    id: "guardrails_formal",
    number: 11,
    title: "Formal guardrails: every property a checker can prove",
    instruction:
      "Follow `references/phase-3-guardrails.md` §3: for each property of the code or its design that a machine checker can prove (invariants, protocols, state machines, data rules, algorithms, limits), choose the tool that fits that property, write the spec under `.factory/guardrails/formal/<id>/` with a seeded violation, add the entry to `guardrails.yaml`, and run `bsf guardrails prove --id <id>` until the checker passes the spec and fails the seeded violation inside its time limit. A repo with no such property writes none and says so in the setup record. Then run `bsf setup complete guardrails_formal`.",
    humanGate: false,
  },
  {
    id: "guardrails_runtime",
    number: 12,
    title: "Runtime guardrails: what must always be checked, per part of the product",
    instruction:
      "Follow `references/phase-3-guardrails.md` §4: for each part of the product (as `bsf surfaces discover` named them), write every check the verifier must always do there, as a runtime entry in `guardrails.yaml` with `steps` and `must_be_true`, scoped to the part's name. Then run `bsf guardrails check` and `bsf guardrails prove`. Then run `bsf setup complete guardrails_runtime`.",
    humanGate: false,
  },
  {
    id: "guardrails_prose",
    number: 13,
    title: "Prose guardrails: every general rule the code must live by",
    instruction:
      "Follow `references/phase-3-guardrails.md` §5: write every general rule the code must live by, drawn from the repo's own prose and from what the code shows, as prose entries in `guardrails.yaml` with a scope and a bad and a good example. Never contradict the repo's prose. If a proposed rule clashes with one the repo already states, quote both to the person with the `clash` message from `references/what-to-say.md`, ask the one question, and write what they decide. Run `bsf guardrails check` and `bsf guardrails prove`. Then run `bsf setup complete guardrails_prose`.",
    humanGate: false,
  },
  {
    id: "compliance_estimate",
    number: 14,
    title: "Show the estimate for making the code comply, and ask the money question",
    instruction:
      "Run `node <skill>/scripts/estimate-spend.mjs --repo <owner>/<repo> --compliance`. Say the `estimate` message from `references/what-to-say.md` with the real numbers it printed (dollars next to what they buy; never a figure the script did not give). Then ask the money question below and wait for the answer. If they want a different monthly limit, change it with `bsf settings --set` as phase 6 describes. Then run `bsf setup complete compliance_estimate`.",
    humanGate: true,
    gateQuestion: () => MONEY_QUESTION,
  },
  {
    id: "comply_static_formal",
    number: 15,
    title: "Make the code comply: static and formal, to zero",
    instruction:
      "Follow `references/phase-4-clean.md` \"Static and formal\": format first as its own commit, then lint fixes, then one rule at a time, at most 20 files per pull request, each saying what changes and that nothing behaves differently (the `cleanup-pr` message). Run the tools until every count is zero: `bsf guardrails require-zero`, `bsf guardrails check`, `bsf gates static`. Then run `bsf setup complete comply_static_formal`.",
    humanGate: false,
  },
  {
    id: "comply_prose",
    number: 16,
    title: "Make the code comply: prose rules, read and fixed by you",
    instruction:
      "Follow `references/phase-4-clean.md` \"Prose\": for each prose rule, read every file in its scope against the rule and fix what breaks it, in pull requests of one rule and at most 20 files, with the same behaviour as before unless the rule requires otherwise (then say in plain words what now behaves differently, and ask if two ways of complying give different results). Keep a list of every file you read and the rule list version for the audit record. Then run `bsf setup complete comply_prose`.",
    humanGate: false,
  },
  {
    id: "comply_runtime",
    number: 17,
    title: "Make the code comply: runtime checks, through the boot",
    instruction:
      "Bring the setup branch up to date with the default branch (the cleanup is merged there), push it, and run `bsf setup boot`. Its walkthrough does every runtime check on every part of the product and answers holds, broken or not checked, judged like the journeys. For each broken one, say the `runtime-broken` message from `references/what-to-say.md`, fix the code, and boot again. This step is done only when the boot passes through the walkthrough with every runtime check holding (or declared not exercised in the recipe). A repo with no runtime check completes this step at once. Then run `bsf setup complete comply_runtime`.",
    humanGate: false,
  },
  {
    id: "record_audit",
    number: 18,
    title: "Record what was checked, so gardening starts from \"everything checked\"",
    instruction:
      "Make sure the data refs exist (`node <skill>/scripts/init-data-refs.mjs`; it leaves ones that exist alone). Then run `bsf garden record-audit`: it writes the audit record on the data ref (the commit checked, the guardrail list version, a hash for every file read, and the commit each part of the product was last checked at). Then run `bsf guardrails check` once more. Then run `bsf setup complete record_audit`.",
    humanGate: false,
  },
  {
    id: "define_and_instrument",
    number: 19,
    title: "Compile roles, init data refs & instrument",
    instruction:
      "Compile any modified `factory-*.md` workflows (`gh aw compile`), initialize `refs/factory/data`, run spend estimate + optional local hook, verify `bsf audit`, then run `bsf setup complete define_and_instrument`.",
    humanGate: false,
  },
  {
    id: "switch_on_and_smoke",
    number: 20,
    title: "Merge setup PR, green audit & smoke-test PR",
    instruction:
      "Open and merge the `factory/setup` PR, confirm `factory-audit` is green on the default branch, run the smoke-test PR, then run `bsf setup complete switch_on_and_smoke`.",
    humanGate: true,
    // "Ask the user before completing" said nothing about what to ask, and
    // with auto-merge on there is no merge left for them to approve.
    gateQuestion: (choices) =>
      choices.autoMerge === "on"
        ? "The last change setup made to your code is checked, and it joins your code by itself once its checks pass. " +
          "After that I will file one small test request, to watch the factory do a real piece of work from start to finish. " +
          "Is there anything you want to look at before the factory starts taking work, or shall I go ahead?"
        : "The last change setup made to your code is ready, and its checks pass. Will you approve it and join it to your code yourself, or shall I? " +
          "After that I will file one small test request, to watch the factory do a real piece of work. " +
          "What it builds will wait for your review, like all later work.",
  },
];

/**
 * Type guard verifying that a string is a valid `LocalSetupStep`.
 *
 * @param value - Candidate step string from CLI input.
 * @returns True when `value` is one of the canonical step IDs.
 */
export function isLocalSetupStep(value: string): value is LocalSetupStep {
  return (LOCAL_SETUP_STEPS as readonly string[]).includes(value);
}

/**
 * Normalize an error message into a stable 12-character hex fingerprint for circuit breaking.
 *
 * Strips timestamps, hex SHAs, line-specific run IDs, and extra whitespace so two
 * consecutive boots failing for the exact same root cause produce the same hash.
 *
 * @param raw - Raw failure text from `trial.json` or `gh run view --log-failed`.
 * @returns 12-character lowercase hex digest of the normalized error text.
 */
export function fingerprintBootError(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?/g, "<ts>")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<hex>")
    .replace(/\b\d{6,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

/**
 * Ensure `.factory/setup-state.json` is listed in `.git/info/exclude` so git never stages it.
 *
 * Operates only when `.git/info` exists (silently skips non-git folders or worktrees
 * where `.git` is a file pointing elsewhere).
 *
 * @param root - Repository root directory.
 */
export function ensureStateExcludedFromGit(root: string): void {
  const excludePath = join(root, ".git", "info", "exclude");
  if (!existsSync(dirname(excludePath))) return;
  try {
    const current = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
    const lines = current.split(/\r?\n/).map((l) => l.trim());
    if (lines.includes(SETUP_STATE_REL)) return;
    const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
    appendFileSync(excludePath, `${prefix}${SETUP_STATE_REL}\n`, "utf8");
  } catch {
    // Non-fatal: e.g. read-only .git metadata.
  }
}

/**
 * Create a fresh, empty `LocalSetupState` object.
 *
 * @param now - Optional ISO timestamp override (defaults to current clock).
 * @returns Initialized state with zero completed steps.
 */
export function emptyLocalSetupState(now = new Date().toISOString()): LocalSetupState {
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    completed: {},
    notes: {},
    choices: {},
    envConfirmed: false,
    bootAttempts: [],
    lastErrorHash: null,
    consecutiveSameError: 0,
    circuitBreakerTripped: false,
  };
}

/**
 * Read `.factory/setup-state.json` from `root`, returning a fresh state if absent or unreadable.
 *
 * @param root - Repository root directory.
 * @param now - Optional ISO timestamp for newly initialized state.
 * @returns Parsed `LocalSetupState` or a fresh state when the file does not exist yet.
 */
export function loadLocalSetupState(root: string, now = new Date().toISOString()): LocalSetupState {
  const file = join(root, SETUP_STATE_REL);
  if (!existsSync(file)) return emptyLocalSetupState(now);
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<LocalSetupState>;
    if (parsed.version !== 1) return emptyLocalSetupState(now);
    return {
      version: 1,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : now,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : now,
      completed: parsed.completed ?? {},
      notes: parsed.notes ?? {},
      choices: parsed.choices ?? {},
      envConfirmed: parsed.envConfirmed === true,
      bootAttempts: Array.isArray(parsed.bootAttempts) ? parsed.bootAttempts : [],
      lastErrorHash: typeof parsed.lastErrorHash === "string" ? parsed.lastErrorHash : null,
      consecutiveSameError: typeof parsed.consecutiveSameError === "number" ? parsed.consecutiveSameError : 0,
      circuitBreakerTripped: parsed.circuitBreakerTripped === true,
      ...(Array.isArray(parsed.boots) ? { boots: parsed.boots } : {}),
      ...(typeof parsed.progressResetAt === "number" ? { progressResetAt: parsed.progressResetAt } : {}),
      ...(parsed.progressTripped === true ? { progressTripped: true } : {}),
      ...(typeof parsed.completedAt === "string" ? { completedAt: parsed.completedAt } : {}),
    };
  } catch {
    return emptyLocalSetupState(now);
  }
}

/**
 * Persist `LocalSetupState` to `.factory/setup-state.json` and exclude it from git.
 *
 * @param root - Repository root directory.
 * @param state - State snapshot to persist.
 */
export function saveLocalSetupState(root: string, state: LocalSetupState): void {
  const file = join(root, SETUP_STATE_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  ensureStateExcludedFromGit(root);
}

/**
 * Delete `.factory/setup-state.json` if present.
 *
 * @param root - Repository root directory.
 */
export function removeLocalSetupState(root: string): void {
  const file = join(root, SETUP_STATE_REL);
  if (existsSync(file)) rmSync(file, { force: true });
}

/**
 * Return the first uncompleted step specification, or null when every step is done.
 *
 * @param state - Current local setup state.
 * @returns The next `LocalStepSpec` to execute, or null when complete.
 */
export function nextPendingStep(state: LocalSetupState): LocalStepSpec | null {
  for (const spec of STEP_SPECS) {
    if (state.completed[spec.id] === undefined) return spec;
  }
  return null;
}

/**
 * Detect whether pre-uninstall `.factory/` files were resurrected on disk out of order.
 *
 * Checks for `.factory/sandbox/manifest.json` before `bootstrap_pr` is done or
 * `.factory/env-decisions.json` before `env_review` is confirmed.
 *
 * @param root - Repository root directory.
 * @param state - Current local setup state.
 * @returns List of plain-English warnings (empty when clean).
 */
export function detectResurrectedFiles(root: string, state: LocalSetupState): readonly string[] {
  const warnings: string[] = [];
  if (state.completed.env_review === undefined && existsSync(join(root, ".factory/env-decisions.json"))) {
    warnings.push(
      "WARNING: `.factory/env-decisions.json` exists on disk before `env_review` was confirmed. " +
        "Do NOT restore old `.factory/` files from git history (`git checkout <old-sha> -- .factory/`). " +
        "Delete the stale file or re-confirm every grouped key with the user before running `bsf setup confirm-env`.",
    );
  }
  if (state.completed.bootstrap_pr === undefined && existsSync(join(root, ".factory/sandbox/manifest.json"))) {
    warnings.push(
      "WARNING: `.factory/sandbox/manifest.json` exists on disk before `bootstrap_pr` completed. " +
        "Never resurrect an old sandbox manifest from git history on a fresh install — design it fresh after bootstrap merges.",
    );
  }
  return warnings;
}

/**
 * Result returned by any local setup state-machine CLI action.
 *
 * @property code - Process exit code (`0` ok, `1` blocked/circuit-breaker, `2` usage error).
 * @property lines - Lines to print to stdout/stderr.
 */
export interface LocalSetupResult {
  readonly code: number;
  readonly lines: readonly string[];
}

/**
 * Evaluate and report the single next step for `bsf setup next`.
 *
 * When every step is complete, prints `SETUP_COMPLETE` and records the
 * completion in `.factory/setup-state.json`, so every later call says so too. Otherwise prints exact next instructions, any
 * resurrection or circuit-breaker alerts, and `SETUP NOT COMPLETE — DO NOT END TURN`.
 *
 * @param root - Repository root directory.
 * @param now - Optional ISO timestamp override.
 * @returns Exit code and output lines.
 */
export function runSetupNext(root: string, now = new Date().toISOString()): LocalSetupResult {
  const state = loadLocalSetupState(root, now);
  const next = nextPendingStep(state);
  if (next === null || state.completedAt !== undefined) {
    const completedAt = state.completedAt ?? now;
    if (state.completedAt === undefined) saveLocalSetupState(root, { ...state, updatedAt: now, completedAt });
    return {
      code: 0,
      lines: [
        "SETUP_COMPLETE",
        `All ${STEP_SPECS.length} setup steps were complete at ${completedAt}. ` +
          "To set the factory up again from the start, run `bsf setup reset` first.",
      ],
    };
  }
  // Ensure the state file exists and is git-excluded as soon as setup begins.
  if (!existsSync(join(root, SETUP_STATE_REL))) saveLocalSetupState(root, state);

  const doneCount = Object.keys(state.completed).length;
  const lines: string[] = [
    `SETUP STEP ${next.number}/${STEP_SPECS.length}: ${next.id} — ${next.title} (${doneCount} completed)`,
    `NEXT ACTION: ${next.instruction}`,
  ];
  for (const w of detectResurrectedFiles(root, state)) lines.push(w);

  if (state.progressTripped === true && (next.id === "sandbox_boot_stage1" || next.id === "sandbox_boot_stage2")) {
    lines.push(...changeOfApproach(state));
  }

  if (state.circuitBreakerTripped && next.id === "sandbox_boot_stage1") {
    lines.push(
      `CIRCUIT BREAKER ACTIVE: ${state.consecutiveSameError} consecutive boots failed with the exact same error (${state.lastErrorHash ?? "unknown"}).`,
      "DO NOT push another blind tweak. Download `setup-boot-trial` (`trial.json`), inspect the FULL head+tail error output AND the failing route/test source code, identify the root cause, and explain the exact fix before dispatching another boot.",
    );
  }

  if (next.humanGate) {
    lines.push(
      next.gateQuestion !== undefined
        ? `HUMAN GATE: Ask the user exactly this, and wait for the answer before completing this step: "${next.gateQuestion(state.choices)}"`
        : "HUMAN GATE: Ask the user (or run the same-turn chore watch) before completing this step. Do not skip or guess.",
    );
  } else {
    lines.push("SETUP NOT COMPLETE — DO NOT END TURN. Execute NEXT ACTION now, then run `bsf setup next` again.");
  }
  return { code: 0, lines };
}

/**
 * What to do instead when boots have stopped getting further: the two changes of approach from repair.md.
 *
 * state: the setup state, for the stage the boots keep stopping at.
 * Returns the lines `bsf setup next` prints.
 */
export function changeOfApproach(state: LocalSetupState): string[] {
  const boots = state.boots ?? [];
  const last = [...boots].reverse().find((b) => !b.cancelled);
  const stuck = last?.failing[0]?.stage ?? "the same stage";
  return [
    `CHANGE OF APPROACH: ${PROGRESS_BREAKER_BOOTS} boots in a row got no further than the best one before them; they keep stopping at ${stuck}.`,
    "Do not push another fix of the same kind. Take one of these two, decide which yourself, and do not ask the person:",
    `  1. Yield the dependency behind ${stuck}: give it a stand-in and list it in capabilities.not_exercised with why, so the boot gets past it and everything after it is measured.`,
    "  2. If the failure is the factory's, not the recipe's, fix it in this repo's copy of the workflow or runner, and write what you changed and why in the setup record.",
    "Then run `bsf setup boot` again. The count starts over from this boot.",
  ];
}

/**
 * Mark a step complete while enforcing strict prerequisite ordering and the `env_review` hard gate.
 *
 * @param root - Repository root directory.
 * @param step - Target step identifier to mark complete.
 * @param opts - Optional note, user choices, and timestamp override.
 * @returns Exit code (`0` on success, `1` if prerequisite missing, `2` if invalid step).
 */
export function runSetupComplete(
  root: string,
  step: string,
  opts: {
    readonly note?: string;
    readonly autoMerge?: string;
    readonly localHook?: string;
    readonly allowEnvGate?: boolean;
    readonly now?: string;
  } = {},
): LocalSetupResult {
  if (!isLocalSetupStep(step)) {
    return {
      code: 2,
      lines: [`Unknown setup step "${step}". Valid steps: ${LOCAL_SETUP_STEPS.join(", ")}`],
    };
  }
  if (step === "env_review" && opts.allowEnvGate !== true) {
    return {
      code: 1,
      lines: [
        "BLOCKED: `env_review` is a hard gate and can only be completed via `bsf setup confirm-env` AFTER showing the user the grouped FACTORY_SANDBOX_ENV keys and receiving explicit confirmation.",
      ],
    };
  }
  const now = opts.now ?? new Date().toISOString();
  const state = loadLocalSetupState(root, now);
  const idx = LOCAL_SETUP_STEPS.indexOf(step);
  const missing = LOCAL_SETUP_STEPS.slice(0, idx).filter((prev) => state.completed[prev] === undefined);
  if (missing.length > 0) {
    return {
      code: 1,
      lines: [
        `BLOCKED: Cannot complete "${step}" out of order. Complete prerequisite step(s) first: ${missing.join(", ")}`,
        `Run \`bsf setup next\` to see the current required step.`,
      ],
    };
  }

  const autoMergeVal: "on" | "off" | undefined =
    opts.autoMerge === "on" || opts.autoMerge === "off" ? opts.autoMerge : state.choices.autoMerge;
  const localHookVal: "on" | "off" | undefined =
    opts.localHook === "on" || opts.localHook === "off" ? opts.localHook : state.choices.localHook;
  const nextChoices: LocalSetupState["choices"] = {
    ...(autoMergeVal !== undefined ? { autoMerge: autoMergeVal } : {}),
    ...(localHookVal !== undefined ? { localHook: localHookVal } : {}),
  };
  const updated: LocalSetupState = {
    ...state,
    updatedAt: now,
    completed: { ...state.completed, [step]: now },
    notes: opts.note ? { ...state.notes, [step]: opts.note } : state.notes,
    choices: nextChoices,
    envConfirmed: step === "env_review" ? true : state.envConfirmed,
  };
  saveLocalSetupState(root, updated);

  const followUp = runSetupNext(root, now);
  return {
    code: 0,
    lines: [`Completed step "${step}".`, ...followUp.lines],
  };
}

/**
 * Record explicit user confirmation of the grouped `FACTORY_SANDBOX_ENV` review (`env_review` hard gate).
 *
 * @param root - Repository root directory.
 * @param note - Optional short summary of user confirmation (e.g. `"confirmed 24 dev keys, 2 marked fake"`).
 * @param now - Optional ISO timestamp override.
 * @returns Exit code and next-step instructions.
 */
export function runSetupConfirmEnv(root: string, note = "user confirmed grouped env keys", now = new Date().toISOString()): LocalSetupResult {
  return runSetupComplete(root, "env_review", { note, allowEnvGate: true, now });
}

/**
 * Record the outcome of a `factory-setup-check.yml` run and enforce the 2-strike identical-error circuit breaker.
 *
 * @param root - Repository root directory.
 * @param opts - Boot outcome (`pass`/`fail`), stage (`1` or `2`), optional error text, run ID, and timestamp.
 * @returns Exit code (`0` on pass or first fail, `1` when circuit breaker trips, `2` on invalid input).
 */
export function runSetupRecordBoot(
  root: string,
  opts: {
    readonly status: string;
    readonly stage?: number;
    readonly error?: string;
    readonly runId?: string;
    readonly now?: string;
  },
): LocalSetupResult {
  if (opts.status !== "pass" && opts.status !== "fail") {
    return { code: 2, lines: ["usage: bsf setup record-boot --status pass|fail [--stage 1|2] [--error TEXT] [--run-id ID]"] };
  }
  const stage: 1 | 2 = opts.stage === 2 ? 2 : 1;
  const now = opts.now ?? new Date().toISOString();
  const state = loadLocalSetupState(root, now);
  const stepId: LocalSetupStep = stage === 2 ? "sandbox_boot_stage2" : "sandbox_boot_stage1";
  const idx = LOCAL_SETUP_STEPS.indexOf(stepId);
  const missing = LOCAL_SETUP_STEPS.slice(0, idx).filter((prev) => state.completed[prev] === undefined);
  if (missing.length > 0) {
    return {
      code: 1,
      lines: [`BLOCKED: Cannot record Stage ${stage} boot before completing: ${missing.join(", ")}`],
    };
  }

  const attemptNum = state.bootAttempts.length + 1;
  if (opts.status === "pass") {
    const record: BootAttemptRecord = {
      attempt: attemptNum,
      stage,
      status: "pass",
      runId: opts.runId ?? null,
      errorHash: null,
      errorSummary: null,
      at: now,
    };
    const updated: LocalSetupState = {
      ...state,
      updatedAt: now,
      completed: { ...state.completed, [stepId]: now },
      bootAttempts: [...state.bootAttempts, record],
      lastErrorHash: null,
      consecutiveSameError: 0,
      circuitBreakerTripped: false,
    };
    saveLocalSetupState(root, updated);
    const followUp = runSetupNext(root, now);
    return { code: 0, lines: [`Recorded Stage ${stage} boot PASS (attempt #${attemptNum}).`, ...followUp.lines] };
  }

  const errText = (opts.error ?? "boot failed (no error text supplied)").trim();
  const hash = fingerprintBootError(errText);
  const same = state.lastErrorHash === hash ? state.consecutiveSameError + 1 : 1;
  const tripped = same >= 2;
  const record: BootAttemptRecord = {
    attempt: attemptNum,
    stage,
    status: "fail",
    runId: opts.runId ?? null,
    errorHash: hash,
    errorSummary: errText.slice(0, 240),
    at: now,
  };
  const updated: LocalSetupState = {
    ...state,
    updatedAt: now,
    bootAttempts: [...state.bootAttempts, record],
    lastErrorHash: hash,
    consecutiveSameError: same,
    circuitBreakerTripped: tripped,
  };
  saveLocalSetupState(root, updated);

  if (tripped) {
    return {
      code: 1,
      lines: [
        `CIRCUIT BREAKER TRIGGERED: Stage ${stage} boot failed ${same} consecutive times with the exact same error fingerprint (${hash}).`,
        `Error summary: ${record.errorSummary}`,
        "STOP pushing blind tweaks. Download `setup-boot-trial` (`trial.json`), read the FULL head+tail error output AND the failing app/test source file, diagnose the root cause, and explain the exact fix before dispatching another boot.",
        "SETUP NOT COMPLETE — DO NOT END TURN.",
      ],
    };
  }
  return {
    code: 0,
    lines: [
      `Recorded Stage ${stage} boot FAIL (attempt #${attemptNum}, fingerprint ${hash}).`,
      "Inspect the failure output, fix the root cause on `factory/setup`, push, and re-run `factory-setup-check.yml`.",
      "SETUP NOT COMPLETE — DO NOT END TURN.",
    ],
  };
}

/**
 * Render a concise status summary of every local setup step.
 *
 * @param root - Repository root directory.
 * @returns Exit code `0` and formatted progress lines.
 */
export function runSetupLocalStatus(root: string): LocalSetupResult {
  const state = loadLocalSetupState(root);
  const lines: string[] = [
    `Local setup progress (${Object.keys(state.completed).length}/${STEP_SPECS.length} complete):`,
  ];
  for (const spec of STEP_SPECS) {
    const doneAt = state.completed[spec.id];
    const mark = doneAt !== undefined ? "[x]" : "[ ]";
    const note = state.notes[spec.id] ? ` — ${state.notes[spec.id]}` : "";
    lines.push(`  ${mark} ${spec.number}. ${spec.id}: ${spec.title}${note}`);
  }
  if (state.bootAttempts.length > 0) {
    lines.push(
      `Boot attempts: ${state.bootAttempts.length} (consecutive same error: ${state.consecutiveSameError}${state.circuitBreakerTripped ? ", CIRCUIT BREAKER ACTIVE" : ""})`,
    );
  }
  return { code: 0, lines };
}
