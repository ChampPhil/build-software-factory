# Phase 3 — Write and Prove All 4 Guardrail Kinds

Guardrails are the backbone of an autonomous software factory. **Never ship an empty `.factory/guardrails/guardrails.yaml`.**

Draft a high-signal starter set in `.factory/guardrails/guardrails.yaml` (`schema: "guardrails/2"`) covering **all 4 guardrail kinds** (`static`, `formal`, `runtime`, `prose`), tailored to this exact repository from what you learned in Phase 1.

---

## 0. Minimum Toolchain Check

If Phase 1 found that the repository has no linter or formatter at all, include the smallest standard toolchain for its primary language in the setup PR (e.g., `eslint`/`prettier` for JS/TS, `ruff` for Python, `gofmt`/`go vet` for Go, `rustfmt`/`clippy` for Rust) and disclose it clearly in Checkpoint 1.

---

## 1. The 4 Guardrail Kinds (`guardrails/2`)

Avoid duplicating checks that are already verbatim in `sandbox.json` `checks[]` — instead, use guardrails for architectural boundaries, stricter repo-specific rules, executable invariants, runtime journeys, and engineering practices.

### A. Static (`kind: "static"`)
Deterministic rules checked by code without running the app:
- Dominant pattern enforcement (e.g., all HTTP calls go through one client, all DB queries through one layer, no banned imports or raw secrets).
- Folder/package dependency boundaries and public API boundaries.
- Suppression control (no unexplained `eslint-disable`, `# noqa`, `@ts-ignore`, `// nolint`), file-size/complexity caps, or schema/doc consistency checks.
- **Required fields:** `id`, `kind: "static"`, `status: "active"`, `title`, `why`, `paths` (glob array), `command`, `bad_example`, `good_example`.
- You may place small repo-specific check scripts under `.factory/guardrails/checks/` and invoke them from `command`.

### B. Formal (`kind: "formal"`)
Executable invariant checks for critical logic — state machines, auth/tenant isolation, ID/key stability, schema contracts, serialization round-trips, or idempotency:
- **Required fields:** `id`, `kind: "formal"`, `status: "active"`, `title`, `why`, `paths`, `command`, `seeded_violation_command`, optional `time_limit_s`.
- **Mandatory Seeded-Violation Proof:** Every `formal` guardrail **MUST** define a real `seeded_violation_command` that temporarily injects a known bug and proves `command` catches it (exits non-zero). A formal check that cannot catch a seeded bug is worthless.
- Prove every formal guardrail right now:
  ```bash
  ./.factory/bin/bsf guardrails run-formal
  ```
  Verify both that the real codebase passes (or surfaces real violations to fix in Phase 4) AND that the seeded violation is caught.

### C. Runtime (`kind: "runtime"`)
Real behaviors the Blind Verifier must exercise on the built/booted artifact:
- Core user journeys, API contracts, CLI commands, error states, or generated outputs that static tests alone cannot prove.
- **Required fields:** `id`, `kind: "runtime"`, `status: "active"`, `title`, `why`, `paths`, `check` (clear, observable assertion).

### D. Prose (`kind: "prose"`)
Concrete engineering practices from `AGENTS.md`, `CLAUDE.md`, mined local corrections, or codebase conventions that deterministic tools cannot check:
- Must be specific enough that a reviewer reading a diff can clearly decide pass vs fail.
- **Required fields:** `id`, `kind: "prose"`, `status: "active"`, `title`, `why`, `paths`, `rule`, optional `bad_example`, `good_example`.

---

## 2. Sync & Validate Before Checkpoint 1

1. Run:
   ```bash
   ./.factory/bin/bsf guardrails sync
   ./.factory/bin/bsf doctor
   ```
   This validates every entry against `guardrails/2` and generates `.factory/guardrails/GUARDRAILS.md` (which local agents and Cloud Factory agents both read).
2. Run a dry check of your static and formal guardrails to count how many existing violations the codebase currently has (for Phase 4):
   ```bash
   ./.factory/bin/bsf guardrails run-static
   ./.factory/bin/bsf guardrails run-formal
   ```

---

## 3. Pause for Human Checkpoint 1 (One Batched Message)

Now present **one** concise, plain-English message to the user covering:
1. **What you found** (stack, test environment status, any tooling added).
2. **Proposed starter code rules** (grouped cleanly in plain English — what each rule protects, plus any existing violation count found).
   - If the repository is very large and has a high volume of pre-existing violations, state the exact count and ask:
     1. **Fix all to zero now (Recommended)** — every future agent reads this codebase as context; clean code produces clean code, messy code produces messy code.
     2. **Scope new rules to newly touched files first** — only if you want to defer cleanup on legacy folders.
3. **Coding harness:**
   - If a native harness was detected (`claude-code`, `codex`, `copilot`, or `antigravity`), ask: *"I see you're running `<Harness>` — want me to connect it to run your Cloud Factory?"*
   - For **Antigravity (`agy`)**, offer: *(a) run on your own machine/server using your Google AI Pro subscription (\$0 extra)* or *(b) run in GitHub Cloud using a `GEMINI_API_KEY`*.
   - Otherwise (or if they decline subscription auth), offer the 16+ supported API-key providers.
4. **Local learning hook:** Ask if they want the silent git hook that learns from their local coding corrections and feeds them into the factory's rules.
5. **Only if needed:**
   - **Test-only secrets:** list the grouped key names found by `env-screen --list-only` (never values!) and confirm none are production keys before uploading to `FACTORY_SANDBOX_ENV`.
   - **GitHub App:** let them know if you will open the 1-click GitHub App creator (only if `FACTORY_APP_ID` or `FACTORY_APP_PRIVATE_KEY` is missing).
   - **Monthly budget (API-key plans only):** skip this entirely if they choose a flat-rate subscription (`claude-code` OAuth, `codex` ChatGPT sub, `copilot` credits, `antigravity` self-hosted). For API-key plans, suggest a sensible monthly USD cap.

Wait for the user's reply, apply any rule adjustments they requested, and then proceed to `references/phase-4-comply.md`.
