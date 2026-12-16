# Phase 4 — Bring the Codebase Into Compliance

Compliance happens **during setup, before the factory is switched on** — so the factory starts from a clean green baseline instead of immediately failing on pre-existing violations.

---

## 1. Core Principle: Codebase as Context

Every future Cloud Factory agent reads this codebase as its primary context:
- **Good code produces more good code.**
- **Bad code produces more bad code.**

Therefore, **fixing all violations to zero is always the default and recommended path.** Never skip or postpone compliance.

---

## 2. Fix All 4 Kinds to Zero

1. **Static guardrails — fix to zero:**
   - Run `./.factory/bin/bsf guardrails run-static`.
   - Fix every violation cleanly (formatting first, then lint/autofixes, then structural/boundary fixes).
   - Re-run until `bsf guardrails run-static` exits `0`.
2. **Formal guardrails — fix to zero:**
   - Run `./.factory/bin/bsf guardrails run-formal`.
   - Fix any real codebase bug surfaced by a formal invariant (never weaken a seeded violation to make a broken check pass).
   - Re-run until every formal guardrail passes AND catches its seeded violation.
3. **Prose guardrails — read and fix in scope:**
   - For each active prose guardrail, inspect the files matching its `paths` globs and fix clear violations.
   - If complying changes observable behavior (for example, adding missing input validation that now rejects invalid payloads), note that plainly in the PR description.
4. **Runtime behavioral contracts — verify against the built/booted artifact:**
   - Exercise each active runtime behavioral contract against the built/booted sandbox artifact and fix any broken contract before moving on.

---

## 3. Smart Compliance PR Strategy

Choose the cleanest merge strategy based on the size of the cleanup and the user's upfront preference:

### Case A — Small Cleanup (≤ 20 files total, or user asked to keep everything in one PR)
Keep everything on `factory/install` in **clean, separate commits**:
1. **Factory installation commit:** `.factory/`, `.github/workflows/factory-*.yml`, `AGENTS.md` / `CLAUDE.md` pointer.
2. **Formatting commit (if any):** `style: format codebase for factory guardrails` (optionally recorded in `.git-blame-ignore-revs`).
3. **Compliance commit(s):** `chore: bring codebase into compliance with starter guardrails`.

### Case B — Large Cleanup (> 20 files or multi-rule refactors, and user approved autonomous cleanup PRs — Default)
Do **not** stuff 50+ unrelated cleanup files into one unreviewable setup PR. Instead, land cleanups cleanly on the default branch first:
1. **Formatting PR first (if needed):** pure formatting in its own PR (`style: format codebase for factory guardrails`, exempt from the 20-file cap, recorded in `.git-blame-ignore-revs`).
2. **Per-rule / per-area cleanup PRs:** one rule or module per PR, **≤ 20 files each**, biggest violation counts first, from clean `factory/comply-<rule>` branches off the default branch.
3. **Autonomous merge ONLY when green:** Wait for the repository's own CI checks AND `./.factory/bin/bsf check-local` to pass before merging each cleanup PR (`gh pr merge --squash --delete-branch`). **Never merge a red PR.**
4. **Rebase `factory/install` onto the clean default branch:** Once the default branch is at zero violations, rebase `factory/install` so the final setup PR contains **only** the factory installation files — tiny, crystal-clear, and easy to review.

Re-run `./.factory/bin/bsf check-local` after compliance finishes, then proceed to `references/phase-6-verify-and-switch-on.md`.
