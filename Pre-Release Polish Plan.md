# Pre-Release Polish Plan

> **Scope:** Six high-impact pre-release fixes and UX upgrades (items #2–#7 from the pre-release audit) to remove every remaining legacy `gh-aw` artifact, fix invalid default model slugs, wire real 2× Tournament execution, add 1-click GitHub App setup, finish `auto_merge` + automatic merge-conflict resolution, and align the Dashboard `Factory` page with `factory/3`.
> *(Supply-chain / `skills.sh` Snyk & Socket audit cleanup is intentionally deferred to a dedicated follow-up pass.)*

---

## 1. Fix Default Model Slugs & Model Health Validation (Item #2)

### Problem
- `templates/definition/factory.yaml` currently ships `claude-opus-5-5` and `claude-sonnet-5-5`, which return `404 model not found` on Anthropic's live API if a user keeps the default config without running `bsf connect`.

### Changes
1. **`templates/definition/factory.yaml`:** Update default role models to valid, live Anthropic model IDs (`claude-opus-4-6` for `chief_of_staff` & `builder`, `claude-sonnet-4-6` for `verifier` & `prose`, or `claude-sonnet-4-5` / `claude-opus-4-5` matching `providers.ts`).
2. **`runner/src/cli.ts` (`bsf doctor`) & `runner/src/harness/providers.ts`:**
   - Synchronize `providers.ts` default Anthropic/OpenAI/Gemini/Copilot model slugs with `templates/definition/factory.yaml`.
   - Have `bsf doctor` flag deprecated/non-existent placeholder slugs (e.g. `claude-*-5-5`) with a plain-English warning and one-line fix.

---

## 2. Purge Legacy `gh-aw` & Claude-Only Leftovers from Installer (Item #3)

### Problem
`skill/scripts/install-factory.mjs` still carries four leftovers from the retired `gh-aw` architecture:
- `--help` text (lines 45–48) claiming *"The factory runs its agents on Claude Code only… A factory.yaml that names another harness is switched back to Claude Code."*
- Lines 534–552 regex-rewriting `harness:` back to `claude-code` and rewriting retired role keys (`triage`, `scorer`, `spec`, `hardener`, `garden_flag`, `garden_confirm`) to `claude-*-5-5`.
- Lines 471–483 appending `.github/workflows/*.lock.yml` and `.github/workflows/factory-*.md` rules into `.gitattributes`.
- `upgradeBody()` (lines 578–596) referencing deleted `.github/bsf`, `factory/gates`, and rule packs, and `install` text saying "3 freehand prompts" instead of 4 (`builder.md`, `verifier.md`, `chief-of-staff.md`, `pr-presenter.md`).

### Changes
1. **`skill/scripts/install-factory.mjs`:**
   - Update `--help` to reflect multi-harness support (`bsf connect`) and the streamlined 4-workflow / 4-prompt layout.
   - Delete the legacy `harness: claude-code` reset block (lines 534–552); instead, if an ancient pre-`factory/3` scalar `harness: <string>` is encountered on upgrade, migrate it cleanly into the `factory/3` `harness: { driver, auth }` object without clobbering user choices.
   - Remove the obsolete `.lock.yml` / `factory-*.md` `.gitattributes` injection (and strip that marker block cleanly during upgrades if present).
   - Rewrite `upgradeBody()` and bootstrap PR text in plain bottoms-up English matching the current architecture (`factory/clear`, `factory/policy`, `.factory/prompts/`, `./.factory/bin/bsf connect`).

---

## 3. Real `2× Tournament` Parallel Candidate Execution (Item #4)

### Problem
- The Dashboard `SpecCard` exposes a `1× Standard | 2× Tournament` toggle (`candidates: 1 | 2`), `RunDoc` defines `winner_candidate?: "A" | "B"` and `trajectories.builder_b`, and `work-loop.ts` computes `mode = "tournament"`, **but `runWorkSupervisor` currently runs only one builder candidate**.

### Changes
1. **`runner/src/work/work-loop.ts`:**
   - When `mode === "tournament"` on Attempt 1:
     - Create two isolated git worktrees (`candidate-A` and `candidate-B`) and separate output/home directories (`attempt-1-builder-a-out`, `attempt-1-builder-b-out`).
     - Run two independent Builder sessions in parallel (`Promise.all`) against the spec (splitting/tracking spend across both, emitting live events prefixed `[A]` / `[B]`), then run deterministic gates (policy, secret scan, sandbox checks, static/formal/prose guardrails) on each candidate branch independently.
     - Filtering & Judging:
       - If only one candidate passes deterministic gates, that candidate wins automatically and proceeds to the Blind Verifier.
       - If both pass deterministic gates, present **both** clean diffs (`Candidate A` vs `Candidate B`) + any runtime proof artifacts to the Blind Verifier in a tournament comparison prompt; the Verifier verifies against the spec and outputs `{ "verdict": "pass" | "fail" | "blocked", "winner": "A" | "B", "breakdown": "..." }`.
       - Checkout/reset the work branch to the winning candidate's commit SHA, record `winner_candidate` (`"A"` or `"B"`), upload both `builder` and `builder_b` trajectories, and if further retry attempts (`attempt >= 2`) are needed, continue single-branch refinement on the winner.
2. **`templates/prompts/verifier.md` & `runner/src/isolate/agent-runner.ts` (`readVerifierResult`):**
   - Parse optional `winner?: "A" | "B"` in `VerifierResult` (`shared/src/types.ts` + `readVerifierResult`).
3. **Tests:** Add `runner/test/tournament.test.ts` testing: (a) Candidate A fails gates / Candidate B passes → B selected, (b) both pass gates → Verifier picks winner and `winner_candidate` + `trajectories.builder_b` are persisted on `RunDoc`.

---

## 4. Wire Existing 1-Click GitHub App Setup Back Into `SKILL.md` (Item #5)

### Findings
- **`skill/scripts/create-app.mjs`** (781 lines) + **`skill/manifests/factory-app.json`** **already exist** and implement the full GitHub App Manifest flow (localhost server → pre-filled Create App page → code conversion → automatic `FACTORY_APP_ID` variable & `FACTORY_APP_PRIVATE_KEY` secret upload → install redirect).
- We do **not** need to rebuild it. It was simply dropped from Step 4 of `skill/SKILL.md` during streamlining.
- Small cleanup spotted in `create-app.mjs`: remove the retired `recompiler-app.json` manifest (from the old `gh-aw` recompiler) and remove the hardcoded `vibecoding-for-marketing` example from the comment on line 28 (`AGENTS.md` principle #2: never write a repo's name into the factory).

### Changes
1. **`skill/SKILL.md` (Step 4):** Explicitly invoke `node <skill-dir>/scripts/create-app.mjs --repo <owner>/<name>` whenever `FACTORY_APP_ID` / `FACTORY_APP_PRIVATE_KEY` are not yet configured on the repo.
2. **`skill/scripts/create-app.mjs` & `skill/manifests/recompiler-app.json`:** Replace the repo-name comment example with a generic name (e.g. `my-cool-app`) and delete retired `skill/manifests/recompiler-app.json` if unused by tests.

---

## 5. End-to-End `auto_merge` & Automatic Merge-Conflict Resolution (Item #6)

### Problem
- `factory.yaml` defines `pipelines.<pipeline>.auto_merge` and a `conflict` pipeline, and `factory-work.yml` triggers on `push: branches: [__DEFAULT_BRANCH__]`, **but**:
  1. `work-loop.ts` never merges PRs when `auto_merge: true` (and `factory-check.yml` `clear` doesn't complete auto-merge either).
  2. Nothing runs on `push` to the default branch to detect open Factory PRs that now conflict with `main` (`mergeable === false` / `mergeable_state === "dirty"`) or to merge queued auto-merge PRs.

### Changes
1. **Auto-Merge execution (`runner/src/work/work-loop.ts` & `runner/src/commands/check-pr.ts`):**
   - When a Factory run passes (`finalOutcome === "passed"`), `prNumber` is open, and `config.pipelines[item.pipeline].auto_merge === true` (and `item.pipeline !== "definition"` unless policy permits, respecting `policy.pipelines[item.pipeline].requires !== "trusted_human_approval"`):
     - Mark PR ready for review (if draft), run policy + clear check, and merge via `PUT repos/{repo}/pulls/{pr}/merge` (`merge_method: "squash"`), updating `WorkItemDoc.status = "merged"` in `state.json` and posting a crisp chat/issue result card (`Merged PR #N automatically`).
     - If GitHub branch protection requires external CI checks to finish first, enable GitHub native auto-merge (or record in `state.merge_queue` so `check-pr` / `mainline-push` completes the squash merge as soon as checks go green).
2. **Mainline push handler (`bsf on-push` in `runner/src/commands/check-pr.ts` + `templates/workflows/factory-work.yml`):**
   - Add a lightweight `on-main-push` job in `factory-work.yml` (`if: github.event_name == 'push'`, `timeout-minutes: 5`) running `./.factory/bin/bsf check-pr on-push --default-branch "__DEFAULT_BRANCH__"`:
     1. Marks any `open_items` whose PR was just merged on GitHub as `status: "merged"` in `state.json` (keeping Dashboard `Requests` & `Spend` merge counts 100% accurate even when a human clicks Merge on GitHub!).
     2. Checks remaining `pr_open` Factory PRs (`GET repos/{repo}/pulls/{pr}` with brief retry while `mergeable === null`). For any PR with `mergeable === false` (merge conflict with `main`) that doesn't already have a `conflict` run queued/running:
        - Creates/queues a `conflict` work item (or dispatches `factory-work.yml` on that PR's branch in `conflict` pipeline mode with the exact conflicting file list & original spec) to rebase/merge `origin/<defaultBranch>` cleanly and re-verify!
3. **Tests:** Unit test `auto_merge` (immediate squash + policy block on `trusted_human_approval`), merged-PR state sync on push, and automatic `conflict` dispatch when `mergeable === false`.

---

## 6. Modernize the Dashboard `Factory` Page for `factory/3` (Item #7)

### Problem
1. **`dashboard/lib/settings.json` schema drift bug:** Currently writes `pipelines.definition_change.auto_merge`, `pipelines.conflict_fix.auto_merge`, and `sandbox.secrets_guard` — **none of which exist in `schema/factory.json` (`factory/3`, `additionalProperties: false`)**! Saving any of those 3 toggles from the Dashboard produces an invalid `factory.yaml` that fails `bsf doctor`.
2. **`dashboard/app/factory/page.tsx` legacy UI:** Still lists the 16 retired `gh-aw` workflows (`factory-audit.yml`, `factory-recompile.yml`, `factory-rollup.yml`, `factory-journeys.yml`, etc.) and legacy `Standing goals` (`goals.yaml`) instead of the 4 streamlined workflows and active `harness:` + `models:` configuration.

### Changes
1. **Fix `dashboard/lib/settings.json` + `dashboard/lib/settings.ts`:**
   - Fix paths to match `schema/factory.json` (`factory/3`) **and** support string/enum settings alongside numbers/booleans:
     - `pipelines.definition.auto_merge` (with backwards-compat read fallback for `definition_change`)
     - `pipelines.conflict.auto_merge` (with fallback for `conflict_fix`)
     - Replace removed `sandbox.secrets_guard` with `sandbox.image_cache` (`"Cache sandbox container image"`)
     - Add editable `models.chief_of_staff`, `models.builder`, `models.verifier`, `models.prose` text inputs so users can tune role models right from the Dashboard!
2. **Add Connected Harness Card on `dashboard/app/factory/page.tsx`:**
   - Display the active `harness` from `factory.yaml` (Driver: Claude Code / Codex / Copilot / Antigravity / OpenCode, Auth mode: Subscription / API Key / GitHub Token / Self-Hosted, Provider, and active Role Models) with a copyable 1-line terminal command (`./.factory/bin/bsf connect`) to switch harnesses or refresh subscription auth.
3. **Update Workflows Table on `dashboard/app/factory/page.tsx`:**
   - Replace the 16 legacy `gh-aw` entries with the 4 streamlined workflows (`factory-chat.yml`, `factory-work.yml`, `factory-check.yml`, `factory-schedule.yml`), plain-English descriptions, live status, `Re-run failed jobs` / `Cancel`, and `Run now` on `factory-schedule.yml` (`garden` / `harden` / `all`), while only showing `Standing goals` if a legacy `goals.yaml` actually exists in the repo.
4. **Visual & Unit Verification:**
   - Update `dashboard/test/apply-settings.test.ts` to assert that every setting in `settings.json` produces a `factory.yaml` that **validates cleanly against `schema/factory.json`**!
   - Verify `/factory/` in headless Chrome on Desktop (`1280×900`) and Mobile (`390×844`) in light and dark modes with `PAGE ERRORS: 0`.

---

## 7. Execution Order & Definition of Done

1. **Phase 1:** Default model slugs (`factory.yaml` + `providers.ts` + `bsf doctor`) & `install-factory.mjs` cleanup.
2. **Phase 2:** Wire existing `skill/scripts/create-app.mjs` back into `SKILL.md` Step 4 + clean up retired `recompiler-app.json` & repo-name comment.
3. **Phase 3:** Real `2× Tournament` parallel worktree execution + blind verifier comparison (`work-loop.ts` + `verifier.md` + tests).
4. **Phase 4:** End-to-end `auto_merge` + `bsf check-pr on-push` merged-PR sync & automatic `conflict` pipeline dispatch (`work-loop.ts`, `check-pr.ts`, `factory-work.yml` + tests).
5. **Phase 5:** Dashboard `Factory` page & `settings.json` `factory/3` alignment + schema-validated settings test + Desktop/Mobile headless Chrome verification.
6. **Phase 6:** Rebuild `@bsf/shared`, `@bsf/runner` bundle, and `skill/assets`, run full `lint` + `typecheck` + `test` + `schema-check`, merge PR to `main`, and run `npx skills update -g`.
