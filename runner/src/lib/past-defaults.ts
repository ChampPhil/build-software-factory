/**
 * Every default the factory has ever shipped for a setting in `factory.yaml`.
 *
 * Why it exists: `factory.yaml` is copied into a repository once. If a
 * release then improves a default (a better model, a lower budget, a gentler
 * limit), the copy never follows, so an owner who never chose the old value
 * keeps it for good. From a file alone the two cases cannot be told apart: a
 * value the owner picked and a value that was only the default of the day look
 * the same. This table is what tells them apart. A setting whose value is one
 * the factory itself once shipped is a default and moves to the new one; any
 * other value is a choice and stays.
 *
 * It is written by hand from the history of `templates/definition/factory.yaml`
 * (every commit that changed the file, read with `git show`). The rule for
 * keeping it true is one test: every value in the template today must be in
 * this table. So changing a default means adding the new value here and
 * leaving the old one, which is exactly the record an upgrade needs.
 *
 * Keyed by the setting's dotted path. A value is anything YAML holds as one
 * item (a number, a string, true, false, null).
 */
export type PastDefaults = Readonly<Record<string, readonly unknown[]>>;

export const PAST_DEFAULTS: PastDefaults = {
  schema: ["factory/1"],
  harness: ["claude-code"],

  // Models. The first value of each list is the oldest.
  "models.chief_of_staff": ["claude-haiku-5-5"],
  "models.judge": ["claude-haiku-5-5"],
  "models.brainstorm": ["claude-haiku-5-5", "claude-opus-5-5"],
  "models.triage": ["claude-haiku-5-5"],
  "models.spec": ["claude-opus-5", "claude-opus-5-5"],
  "models.builder": ["claude-opus-5", "claude-sonnet-5-5"],
  "models.verifier": ["claude-opus-5", "claude-haiku-5-5", "claude-sonnet-5-5"],
  "models.briefer": ["claude-sonnet-5-5"],
  "models.hardener": ["claude-opus-5", "claude-sonnet-5-5"],
  "models.scorer": ["claude-sonnet-5-5", "claude-haiku-5-5"],
  "models.picture": ["claude-sonnet-5-5"],
  "models.acceptance": ["claude-sonnet-5-5"],
  "models.garden_flag": ["claude-haiku-5-5"],
  "models.garden_confirm": ["claude-sonnet-5-5"],
  "models.guardrail_finder": ["claude-sonnet-5-5"],

  // The conversation about a request.
  "brainstorm.effort": ["medium"],
  "brainstorm.idle_minutes": [20],

  // Pipelines.
  "pipelines.product_work.auto_merge": [false],
  "pipelines.gardening.auto_merge": [false],
  "pipelines.gardening.schedule": ["0 6 * * *"],
  "pipelines.hardening.auto_merge": [false],
  "pipelines.definition_change.auto_merge": [false],
  "pipelines.conflict_fix.auto_merge": [false],

  "context.refresh_days": [4],

  "review.every_days": [3],
  "review.run_early_at_runs": [50],
  "review.skip_below_runs": [10, 5],

  // Limits.
  "limits.brainstorm_usd": [1, 3],
  "limits.retry_cap": [3],
  "limits.request_attempts": [3],
  "limits.step_time_budget_sec": [2700, 4500],
  "limits.concurrency.max_runs": [5],
  "limits.revisions": [3],
  "limits.reverifies": [2],
  "limits.sandbox_repair_attempts": [2],
  "limits.min_step_allowance_usd": [0.5],
  "limits.least_step_allowance_usd": [0.05],
  "limits.files_per_tidy_pr": [20],
  "limits.conflict_retry_minutes": [60],
  "limits.progress_publish_seconds": [30],
  "limits.progress_heartbeat_seconds": [120],
  "limits.progress_comment_seconds": [120],
  "limits.amendment_give_up_minutes": [180],
  "limits.amendment_ended_minutes": [30],
  "limits.mining_correction_threshold": [0.4],
  "limits.mining_strong_confidence": [0.7],

  // Budget.
  "budget.monthly_usd": [200, 35],
  "budget.monthly_actions_minutes": [2000],
  "budget.shares.product_work": [60],
  "budget.shares.gardening": [25],
  "budget.shares.review_and_benchmarks": [15],
  "budget.product_work_hard_stop_pct": [110],

  "triggers.issues": [true],
  "triggers.comments": [true],
  "triggers.ci_failure_on_main": [true],
  "triggers.dashboard_dispatch": [true],

  "data.location": ["same_repo"],
  "data.repo": [null],
  "data.sessions": ["auto"],
  "data.media_retention_months": [12],

  "enforcement.merge_queue": ["auto"],
  "enforcement.branch_protection": ["auto"],
  "enforcement.audit_revert_pr": [false],

  "sandbox.agent_runtime": ["docker"],
  "sandbox.open_network": [true],
  "sandbox.amendments_auto_merge": [true],
  "sandbox.secrets_guard": [true],

  "human_prs.gates": ["deterministic"],
  "human_prs.verify_label": ["factory:verify"],

  "existing_ci.test_check": [null],
  "existing_ci.wait_minutes": [15],

  "recompiler.enabled": [false],
};

/**
 * Every entry of a `paths` list in `policy.yaml` that an earlier release
 * shipped. A path an owner took out of a list stays out; a path no release
 * had shipped before is a new protection, and an upgrade adds it.
 */
export const PAST_POLICY_PATHS: Readonly<Record<string, readonly string[]>> = {
  protected: [".github/workflows/**", ".github/dependabot.yml", ".factory/bin/**", ".factory/definition/policy.yaml", ".factory/sandbox/**"],
  definition: [".factory/definition/**"],
  guardrails: [
    ".factory/guardrails/**", ".eslintrc*", "eslint.config.*", "eslint-suppressions.json", ".semgrep.yml",
    ".dependency-cruiser.js", ".gitleaks.toml", "pyproject.toml#tool.ruff",
  ],
  tests: ["**/*.test.*", "**/*.spec.*", "**/test_*.py", "tests/**"],
  baselines: [".factory/guardrails/baselines.json"],
  coverage: [".factory/guardrails/coverage.json"],
};
