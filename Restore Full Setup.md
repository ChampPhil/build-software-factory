# Restore Full Setup Plan

> **Goal:** Restore the full depth, rigor, and craftsmanship of the original multi-phase Software Factory setup — **Assess → Sandbox → Write & Prove All 4 Guardrail Kinds → Comply to Zero → Connect & Instrument → Verify & Switch On** — while keeping the new **publishable `npx` CLI (`cli/`) + 100% pure-Markdown `skill/`** architecture, multi-harness support (`bsf connect`), and zero-caveat readiness gates.

---

## 1. Architecture Invariant (Preserved)

- **`skill/` stays 100% pure Markdown (`*.md` only — zero `.js`, `.mjs`, `.tgz`, or binaries):**
  - `skill/SKILL.md` — master orchestrator, communication rules, and phase index.
  - `skill/references/phase-1-assess.md` — full codebase survey, tooling gaps, real vs stub external integrations, and `memex` past-correction mining.
  - `skill/references/phase-2-sandbox.md` — universal `sandbox/2` + `how-to-verify.md`, local-first proof + real cloud-runner proof whenever the local machine cannot run the target runner environment or services.
  - `skill/references/phase-3-guardrails.md` — writing and proving a comprehensive set of all **4 guardrail kinds** (`static`, `formal` with seeded-violation proof, `runtime`, `prose`) in `guardrails/2`.
  - `skill/references/phase-4-comply.md` — bringing the codebase into compliance with all 4 guardrail kinds **before** switching the factory on (clean, separate commits).
  - `skill/references/phase-5-connect.md` — initializing `refs/factory/data` & `refs/factory/media`, connecting any harness (`bsf connect`), 1-click GitHub App (`setup-app`), safe `.env` screening (`env-screen` / `env-blob`), budget (API plans only), and universal `memex` local hook.
  - `skill/references/phase-6-verify-and-switch-on.md` — hard zero-caveat readiness gate (`bsf doctor --verify-remote`, `bsf check-local`, real proof), opening the setup PR, and closing handoff.
  - `skill/references/repair.md` & `skill/references/uninstalling.md` — clean repair and full uninstall playbooks.
- **`cli/` holds all executable setup scripts (zero npm dependencies):**
  - Restores from git history (`f701003~1`) and updates for `factory/3` + `sandbox/2` + `guardrails/2`:
    - `cli/scripts/env-screen.mjs` — inspects local `.env` files safely without leaking secret values into chat or logs.
    - `cli/scripts/env-blob.mjs` — builds and uploads `FACTORY_SANDBOX_ENV` cleanly (rejecting live/production keys).
    - `cli/scripts/init-data-refs.mjs` — initializes `refs/factory/data` (with initial valid `state/1` `state.json`) and `refs/factory/media` cleanly during setup so the Dashboard works immediately on first load.
    - `cli/scripts/verify-upgrade.mjs` — verifies upgrade PRs match `MANIFEST`.
  - Exposed through `cli/bin/bsf-cli.mjs` as:
    - `npx build-software-factory env-screen`
    - `npx build-software-factory env-blob`
    - `npx build-software-factory init-data-refs`
    - `npx build-software-factory verify-upgrade`

---

## 2. The Restored & Upgraded 6-Phase Setup Flow

```mermaid
flowchart TD
    P0["Pre-check & Install<br/>npx build-software-factory init"] --> P1["Phase 1: Assess<br/>Inventory stack, tooling, CI, external hosts,<br/>and mine past corrections via memex"]
    P1 --> P2["Phase 2: Sandbox<br/>Write sandbox.json + how-to-verify.md<br/>Prove locally OR on GitHub Linux runner"]
    P2 --> P3["Phase 3: Write & Prove Guardrails<br/>Draft all 4 kinds: Static, Formal (seeded proof),<br/>Runtime, Prose — never leave empty"]
    P3 --> CP1["HUMAN CHECKPOINT 1 (Batched)<br/>Approve starter guardrails, harness,<br/>local hook, budget (API only), test secrets"]
    CP1 --> P4["Phase 4: Comply to Zero<br/>Fix static, formal, prose, and runtime violations<br/>in clean commits before switching on"]
    P4 --> P5["Phase 5: Connect & Instrument<br/>init-data-refs, bsf connect, setup-app,<br/>env-blob, local-hook"]
    P5 --> CP2["HUMAN CHECKPOINT 2 (Only if browser click needed)<br/>Wait until Authorize / Create App completes"]
    CP2 --> P6["Phase 6: Hard Gate & Switch On<br/>bsf doctor --verify-remote + bsf check-local<br/>ZERO caveats → open PR & hand off Dashboard"]
```

---

## 3. Detailed Phase Specifications

### Phase 1 — Assess (`skill/references/phase-1-assess.md`)
- Inventory languages, frameworks, package managers, monorepo apps, existing CI workflows, existing linters/formatters/typecheckers/tests, and existing `AGENTS.md`/`CLAUDE.md`/docs conventions.
- Identify **what's good** (patterns worth preserving as guardrails) AND **what's missing** (missing formatter/typechecker/test runner, external CDN assets, real external integrations vs fake stubs).
- Scan for real third-party integrations (Stripe, auth providers, databases, queues) and distinguish between throwaway local containers (Postgres/Redis) vs real test-mode secrets.
- With consent (or via local `memex` if already installed), mine recent local coding sessions across **all 21+ harnesses** for repeated user corrections that should become day-1 guardrails.

### Phase 2 — Universal Sandbox (`skill/references/phase-2-sandbox.md`)
- Write `.factory/sandbox/sandbox.json` (`sandbox/2`) and `.factory/sandbox/how-to-verify.md`.
- **No fake-pass stubs:** A fake key that only lets a process boot without exercising real behavior does not count.
- **Prove it for real:**
  - Run `./.factory/bin/bsf sandbox setup` and `./.factory/bin/bsf sandbox checks` locally.
  - **Repo-agnostic cloud-runner proof:** Whenever the local machine cannot execute the repository's declared target runner environment or services (for example, OS mismatch between the local machine and `runs_on`, an unavailable local service/runtime, or a local port conflict), do **not** shrug and leave a caveat — push the draft `factory/install` branch and verify on the target GitHub Actions runner (`factory-check.yml` / `setup-trial`) to prove the sandbox boots and all checks pass for real before proceeding.

### Phase 3 — Write & Prove All 4 Guardrail Kinds (`skill/references/phase-3-guardrails.md`)
- Never ship an empty `guardrails.yaml`.
- Build a real, high-signal starter set across all 4 kinds (without duplicating linters already in `sandbox.json` `checks[]` — unless adding stricter repo-specific rules):
  1. **Static (`kind: "static"`):** Deterministic architectural/hygiene rules (import boundaries, forbidden patterns, formatting/lint rules not yet covered, doc/schema consistency).
  2. **Formal (`kind: "formal"`):** Executable invariant checks for critical logic (state machines, auth/tenant isolation, ID/key stability, schema contracts) — **every Formal guardrail MUST include a `seeded_violation_command` and pass `bsf guardrails run-formal` proving it catches a real seeded bug!**
  3. **Runtime (`kind: "runtime"`):** Real user journeys / API contracts / CLI behaviors the Blind Verifier must exercise on the running artifact.
  4. **Prose (`kind: "prose"`):** Concrete engineering practices from `AGENTS.md`, `CLAUDE.md`, or codebase conventions that tools can't check deterministically.
- Run `./.factory/bin/bsf guardrails sync` to generate `.factory/guardrails/GUARDRAILS.md`.

### Phase 4 — Comply Before Switching On (`skill/references/phase-4-comply.md`)
- Compliance happens **during setup, before the factory is switched on** — so the factory starts from a clean green baseline instead of immediately failing on pre-existing violations.
- Fix Static and Formal violations to zero using the tools.
- Read and fix Prose violations in scope.
- Verify Runtime checks against the booted artifact.
- **Clean commit separation:** Keep compliance fixes in their own clearly labeled commit(s) (`chore: bring codebase into compliance with starter guardrails`) separate from the factory installation commit so the user can review both cleanly in the setup PR.
- **Large legacy repos (Codebase-as-Context principle):** Because every future agent reads the codebase as its primary context — bad code produces more bad code, and good code produces good code — **fixing all violations to zero is always the default and recommended path.** Only when a very large legacy repo has a high volume of pre-existing violations should setup surface the exact count in Checkpoint 1 and ask: ***(1) Fix all to zero now (Recommended — keeps the codebase clean as agent context)*** vs *(2) Scope new rules to newly touched paths first*.

### Phase 5 — Connect & Instrument (`skill/references/phase-5-connect.md`)
1. **Initialize data & media refs:** Run `npx build-software-factory init-data-refs --repo <owner>/<name>` so `refs/factory/data` (with valid `state.json`) and `refs/factory/media` exist before the Dashboard is ever opened.
2. **Connect the user's harness:** Run `./.factory/bin/bsf connect` with explicit non-interactive flags (`--driver`, `--auth`, `--provider`). If browser auth (`claude setup-token`) is needed, tell the user explicitly and **wait** until it completes and `FACTORY_HARNESS_AUTH` is verified on GitHub.
3. **1-Click GitHub App:** Only if `FACTORY_APP_ID` or `FACTORY_APP_PRIVATE_KEY` is missing, run `npx build-software-factory setup-app --repo <owner>/<name>` and wait until installation succeeds.
4. **Safe Test-Only Sandbox Secrets:** Only if Phase 1/2 found real test-mode secrets needed, run `npx build-software-factory env-screen` and `npx build-software-factory env-blob` to upload `FACTORY_SANDBOX_ENV` without pasting secrets in chat.
5. **Budget (API plans only):** Skip asking for a USD budget if the user connected a flat-rate subscription (`claude-code` OAuth, `codex` ChatGPT sub, `copilot` credits, `antigravity` self-hosted). For API-key plans, suggest a sensible monthly cap in `factory.yaml`.
6. **Universal Local Hook:** If approved, install `./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]`.

### Phase 6 — Hard Readiness Gate & Switch On (`skill/references/phase-6-verify-and-switch-on.md`)
- **Zero-Caveat Gate:** Run:
  1. `./.factory/bin/bsf doctor --verify-remote` (verifies `factory.yaml`, `sandbox.json`, `guardrails.yaml`, AND GitHub `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY`, `FACTORY_HARNESS_AUTH`).
  2. `./.factory/bin/bsf check-local` (verifies checks + static + formal guardrails pass).
  3. Confirm `guardrails.yaml` has active guardrails (unless the user explicitly opted out).
- **Never** open the PR or claim "installed" if any of the above fails or timed out.
- Open the clean setup PR (summarizing what was set up, the active guardrails, compliance fixes, and verification results in plain English) and hand off `https://buildsoftwarefactory.com/?repo=<owner>/<name>`.

---

## 4. Improvements Beyond the Old Setup (Summary)

1. **2 Human Checkpoints Max (instead of 5–6 interruptions):** Silent prep + batched approval in Checkpoint 1; browser-click wait only when actually needed in Checkpoint 2.
2. **Repo-Agnostic Cloud-Runner Sandbox Proof:** Eliminates *"couldn't run the target environment locally, hope it passes in CI"* caveats across any OS, runtime, or service setup by proving on the target GitHub Actions runner whenever the local machine cannot run the declared environment.
3. **21+ Harness `memex` Past-Correction Mining:** Replaces old Claude-only transcript mining with universal `memex` session mining.
4. **Subscription-Aware Budget Step:** Skips irrelevant USD spend estimation when the user connects a flat-rate subscription (Claude Max/Pro, Codex Plus/Pro, Copilot, Antigravity self-hosted).
5. **Separated Compliance Commits + Large-Repo Safeguard:** Keeps factory installation diffs clean and reviewable separately from codebase compliance fixes.
6. **Pure-Markdown `skill/` + Zero-Dependency `cli/` Preserved:** Restores all setup depth (`skill/references/*.md`) AND all setup helpers (`cli/scripts/env-screen.mjs`, `env-blob.mjs`, `init-data-refs.mjs`, `verify-upgrade.mjs`) while keeping `skill/` 100% pure Markdown (`ci.yml` check stays green!).

---

## 5. Verification Plan

1. Restore & modernize `cli/scripts/{env-screen,env-blob,init-data-refs,verify-upgrade}.mjs` and wire them into `cli/bin/bsf-cli.mjs`.
2. Write `skill/SKILL.md` + `skill/references/{phase-1-assess,phase-2-sandbox,phase-3-guardrails,phase-4-comply,phase-5-connect,phase-6-verify-and-switch-on,repair,uninstalling}.md` (100% pure Markdown, zero `.mjs` in `skill/`).
3. Verify `npm test`, `npm run lint`, `npm run typecheck`, `npm run schema-check`, `cd cli && npm pack --dry-run`, and CI's `skill/` pure-Markdown check all pass.
4. Merge PR to `main` and run `npx --yes skills update -g`.
