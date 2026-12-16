# Phase 4 — Bring the Codebase Into Compliance

Compliance happens **during setup, before the factory is switched on** — so the factory starts from a clean green baseline instead of immediately failing on pre-existing violations.

---

## 1. Core Principle: Codebase as Context

Every future Cloud Factory agent reads this codebase as its primary context:
- **Good code produces more good code.**
- **Bad code produces more bad code.**

Therefore, **fixing all violations to zero is always the default and recommended path.** Only scope a rule to newly touched paths if the user explicitly chose that option in Checkpoint 1 on a very large legacy repository.

---

## 2. Fix All 4 Kinds

1. **Static guardrails — fix to zero:**
   - Run `./.factory/bin/bsf guardrails run-static`.
   - Fix every violation cleanly (formatting first, then lint/autofixes, then structural/pattern fixes).
   - Re-run until `bsf guardrails run-static` exits `0`.
2. **Formal guardrails — fix to zero:**
   - Run `./.factory/bin/bsf guardrails run-formal`.
   - Fix any real codebase bug surfaced by a formal invariant (never weaken a seeded violation to make a broken check pass).
   - Re-run until every formal guardrail passes AND catches its seeded violation.
3. **Prose guardrails — read and fix in scope:**
   - For each active prose guardrail, inspect the files matching its `paths` globs and fix clear violations.
   - If complying changes observable behavior (for example, adding missing input validation that now rejects invalid payloads), note that plainly in the setup PR summary.
4. **Runtime guardrails — verify against the booted artifact:**
   - Exercise each active runtime check against the built/booted sandbox artifact and fix any broken journey before moving on.

---

## 3. Clean Commit Separation

Keep the setup PR easy to review by separating commits cleanly on `factory/install`:
1. **Factory installation commit:** `.factory/`, `.github/workflows/factory-*.yml`, `AGENTS.md` / `CLAUDE.md` pointer.
2. **Formatting commit (if any):** pure formatting changes in their own commit (`style: format codebase for factory guardrails`), optionally recorded in `.git-blame-ignore-revs`.
3. **Compliance commit(s):** `chore: bring codebase into compliance with starter guardrails` — fixing static, formal, prose, and runtime violations.

Re-run `./.factory/bin/bsf check-local` after the compliance commits to confirm everything is green, then proceed to `references/phase-5-connect.md`.
