# Setup Flow Improvements Plan

> **Goal:** Upgrade the restored 6-phase setup (`skill/SKILL.md` + `skill/references/phase-*.md`) so that:
> 1. **All human interaction happens up front in the first ~2 minutes** (answers + any browser clicks), after which setup runs autonomously to completion with zero interruptions.
> 2. **Guardrails are genuinely abundant and deterministic** ("aim for the stars" — heavily weighted toward `static` scripts and `formal` invariant proofs, never a thin prose-heavy list).
> 3. **Runtime checks are 100% repo-agnostic behavioral contracts** (no "web app journeys" bias, no cosmetic filler).
> 4. **Large compliance cleanups use small, autonomously merged per-rule PRs** (≤ 20 files each, green CI required) so the final setup PR stays tiny and reviewable.
> 5. **Setup is fast** (fail-fast local service probing, no redundant test runs).

---

## 1. Front-Load ALL Human Interaction Into the First ~2 Minutes

Full setup (sandbox proof + writing abundant guardrails + bringing the codebase to zero violations) can take 30–60 minutes. Making the user wait 17+ minutes for Checkpoint 1 — and then wait *again* near the end for a browser click (`bsf connect` / `setup-app`) — is backwards and causes browser-auth timeouts when the user walks away.

### New Flow (`skill/SKILL.md` + `phase-1` / `phase-5`)
```mermaid
flowchart TD
    S1["1. Fast 30-Second Intake (Read-Only)<br/>init, quick stack peek, bsf connect --detect,<br/>check GitHub App creds, env-screen --list-only"] --> S2["2. ONE Upfront Human Interaction (Minutes 1-2)<br/>Ask all decisions once, then immediately run<br/>any browser clicks (connect / setup-app / env-screen)<br/>while the user is still at the keyboard"]
    S2 --> S3["3. Walk-Away Autonomous Execution<br/>init-data-refs → Deep Assess → Sandbox & Proof →<br/>Abundant 4-Kind Guardrails → Comply to Zero →<br/>Hard Gate (bsf doctor --verify-remote) → Open Setup PR"]
```

- **Upfront Intake Question (one concise message, asked within ~30 seconds of starting):**
  1. **Coding harness:** Connect detected native harness (`claude-code`, `codex`, `copilot`, `antigravity`) or pick from 16+ API-key providers.
  2. **Local learning hook:** Silent git hook for 21+ local harnesses (yes/no).
  3. **Test-only secrets (only if `.env*` found):** Grouped key names only (never values) — confirm which are safe test keys and which to exclude (e.g., paid/prod keys).
  4. **GitHub App (only if missing):** Let them know the 1-click creator will pop open right after they reply.
  5. **Monthly budget (API-key plans only):** Skipped entirely for flat-rate subscriptions.
  6. **Autonomous mode & cleanup PRs (defaults shown):**
     - **Default (Recommended):** Run straight through to a green setup PR without interrupting you; if bringing existing code to zero violations touches many files (> 20), open small per-rule cleanup PRs (≤ 20 files each) and auto-merge them once CI passes, leaving a clean final setup PR for you.
     - **Optional override:** Pause to review the guardrail list before cleanup, or keep all cleanup commits inside the single setup PR without auto-merging anything.
- **Immediate Credential Setup (Minutes 1–2):**
  - Run `bsf connect` (with explicit non-interactive flags), `setup-app` (if missing), and `env-screen --upload` (if approved) **immediately** while the user is still at the keyboard.
  - Verify `FACTORY_HARNESS_AUTH` and `FACTORY_APP_*` are live on GitHub right now.
  - Tell the user plainly: *"Everything that needs you is done — you can walk away now. I'll message you once the setup PR is open and green."*

---

## 2. "Aim for the Stars" Abundant Guardrails + Determinism Hierarchy

Update `skill/references/phase-3-guardrails.md`:

1. **Abundance Principle:**
   - With autonomous agents, the old human cost ceiling on guardrails is gone. Humans stop at 3–5 linters because writing and maintaining 20 architectural boundary scripts and 8 formal invariant proofs takes weeks of tedious labor. Agents can write, prove, and maintain them in minutes.
   - **Aim for the stars:** Build a genuinely comprehensive engineering immune system tailored to the repository — do not settle for a token handful of rules.
2. **Never Lazily Copy a Thin Historical List:**
   - If git history contains an earlier `guardrails.yaml`, treat it only as a floor. Always do a fresh, deep architectural pass over the current codebase to discover every boundary, pattern, and invariant worth protecting.
3. **Determinism Hierarchy (`static` > `formal` > `runtime` > `prose`):**
   - Push every rule as far left as possible:
     - **Static (`kind: "static"`) — Make these abundant:** Write fast, focused check scripts under `.factory/guardrails/checks/` for every module/layer/vendor boundary (e.g., SDKs isolated to adapter packages), dominant pattern (config, HTTP/LLM/DB clients, logging, error envelopes), safety/hygiene rule (zero blanket suppressions, no raw SQL, no legacy paths, schema/doc completeness, export boundaries).
     - **Formal (`kind: "formal"`) — Prove every critical invariant:** Write multiple executable invariant proofs (state-machine legality, auth/tenant isolation, ID/key determinism, billing/quota/limit math, idempotency, parser/serializer round-trips, concurrency/locking) — **every single one proven with a real `seeded_violation_command` via `bsf guardrails run-formal`**.
     - **Prose (`kind: "prose"`) — Last resort only:** Before writing any prose rule, ask *"Can a 20-line static script or formal invariant test check this?"* If yes, promote it to `static` or `formal`.

---

## 3. Repo-Agnostic Runtime Behavioral Contracts

Update `skill/references/phase-2-sandbox.md` and `skill/references/phase-3-guardrails.md`:

- **Eliminate "App journeys / user journeys" framing** (which implicitly biases the factory toward web apps, violating `AGENTS.md` Principle #2: *Integrable*).
- Replace with **Runtime Behavioral Contracts** matched to whatever the repository actually is:
  - **CLI / compiler / tool:** real commands, flags, exit codes, stdout/stderr, generated outputs.
  - **Library / SDK:** real consumer invocations, edge inputs, error contracts, invariants.
  - **Backend / API / worker:** real HTTP/RPC calls, auth rejection vs acceptance, background job execution, persistence across queries/restarts, webhook/queue handling.
  - **Interactive UI (web/mobile/desktop):** real end-to-end flows crossing UI → backend/state → persistence → observable result.
- **Ban trivial/cosmetic filler:** Never waste runtime guardrails on shallow checks like *"page opens"* or *"loading screens match loaded pages"* when real end-to-end behavioral contracts exist.

---

## 4. Smart Compliance PR Strategy (Autonomous Per-Rule Cleanup PRs)

Update `skill/references/phase-4-comply.md`:

- **Why it's worth doing for large cleanups:**
  - When bringing an existing codebase to zero violations touches **≤ 20 files**, keeping clean separated commits (`style: format...`, `chore: comply...`) inside the single setup PR is fast and atomic.
  - When compliance touches **> 20 files** or spans multiple distinct rules/refactors (e.g., isolating a vendor SDK across 6+ files, fixing 14 READMEs, formatting 100 files), stuffing everything into one giant setup PR makes it unreviewable and conflict-prone.
- **How it works cleanly (with upfront consent from Step 2):**
  1. **Formatting first:** its own dedicated PR (`style: format codebase for factory guardrails`), exempt from the 20-file cap and listed in `.git-blame-ignore-revs`.
  2. **Per-rule / per-area cleanup PRs:** ≤ 20 files per PR, one rule or module at a time, biggest violation counts first.
  3. **Autonomous merge only when green:** Each cleanup PR must pass the repo's own CI checks and `bsf check-local` before merging to the default branch. Never merge a red PR.
  4. **Final setup PR stays tiny & clean:** Once the default branch is at zero violations, rebase `factory/install` onto the clean default branch so the final setup PR contains **only** the factory installation (`.factory/`, `.github/workflows/factory-*.yml`, `AGENTS.md`/`CLAUDE.md` pointer) — crystal-clear to review and merge.
- **Codebase-as-Context rule preserved:** Compliance-to-zero remains the default and recommended path (good code produces good code; bad code produces bad code).

---

## 5. Faster Discovery & Fail-Fast Service Probing

Update `skill/references/phase-1-assess.md` and `skill/references/phase-2-sandbox.md`:

- **Fail fast on unresponsive local services:** Probe local container/service engines (e.g., Docker) with a ~5-second timeout instead of letting a hung daemon stall setup for minutes; immediately switch to the repo-agnostic cloud-runner proof when the local machine cannot run the declared environment.
- **No duplicate test runs:** Do not run the full test suite during lightweight intake — run it once for real during Phase 2 sandbox proof and once during final verification.
- **Repeated-failure circuit breaker:** If two consecutive sandbox proofs fail with the same error fingerprint, stop pushing blind tweaks — inspect the full error output and failing source file to fix the root cause before retrying.

---

## 6. Restore the Meticulous First-Message Pitch (Updated for Multi-Harness)

Restore the verbatim first-message pitch in `skill/SKILL.md` (with the old Claude-only `ANTHROPIC_API_KEY` paragraph updated to reflect today's multi-harness + Chief of Staff product):

> A software factory fully automates coding, from the start of a change to the end, and runs that work on sandboxed cloud agents. It is an open, adaptable infrastructure stack defined in code, and it supercharges how much gets built while supercharging the quality of the code.
>
> These are the ways it works:
>
> - **Product work.** You talk through what you want with your Chief of Staff on the dashboard (or on an issue). It drafts a clear plan and nothing is built until you approve. Then the cloud agents run, and when they are done you review the high-level verification artifacts.
> - **Scheduled gardening.** Every couple of days the factory reviews the codebase for tech debt, antipatterns, and design choices that should not take root. If they have, it refactors them out. Bad code is like weeds: left alone it grows quickly, and later agents copy it.
> - **Factory hardening.** A problem class gets removed for good: an automatic code check, a formal proof, an end-to-end runtime contract, or a concise engineering practice. You can start that by telling your Chief of Staff what you want prevented. Every couple of days the factory also hardens itself from corrections you left on pull requests and, if you turn it on, from your local coding sessions across 21+ tools (Claude Code, Codex, Antigravity, Cursor, and more).
> - **User-triggered factory improvement.** Tell your Chief of Staff how you want the factory itself to change. Simple definition tweaks happen right away, and deeper changes open a pull request for you to review.
> - **Automatic merge conflict resolution.** When the main branch moves under an open factory pull request, the factory rebuilds that change on the latest code and opens a fresh pull request, so you are not left untangling the conflict.
> - **A free factory engineer dashboard.** https://buildsoftwarefactory.com is where you chat with your Chief of Staff, watch what the factory is doing, check spend, and change its settings. It is free.
>
> The factory connects directly to the coding harness you already use (Claude Code, Codex, GitHub Copilot, or Antigravity) using your existing subscription — or any of 16+ API-key providers — with zero lock-in.
>
> Would you like to set up your autonomous software factory?

Once they say yes, immediately run the 30-second lightweight intake and the **single upfront interaction block** (Section 1), then run autonomously with zero further interruptions.

---

## 7. Additional High-Leverage Guardrails for Setup Itself

1. **Never resurrect old `.factory/` files from git history** on a fresh install — always inspect the current codebase fresh (directly prevents the bug where Claude copied a thin old guardrail list from git history).
2. **Use the harness's native question tool** (`AskUserQuestion` / `AskQuestion` when available) for the upfront intake so the turn blocks cleanly and clickable auth links are never lost in collapsed tool output.
3. **Plain-English closing handoff** (restored from the original `finished` message) — gives the PR link + Dashboard link, explains what runs automatically on schedule, confirms all auto-merge switches start off so nothing joins `main` without approval, and confirms nothing else is waiting on the user.

---

## Files to Update (Once Approved)

1. `skill/SKILL.md` — switch to the 3-stage Front-Loaded Intake → Immediate Connect → Walk-Away Autonomous Execution flow.
2. `skill/references/phase-1-assess.md` — split lightweight 30-second intake from deep post-intake assessment; add fail-fast service probing.
3. `skill/references/phase-2-sandbox.md` — replace "user journeys" with repo-agnostic **Runtime Behavioral Contracts**; add fail-fast local probe before cloud-runner proof.
4. `skill/references/phase-3-guardrails.md` — add the Abundance ("aim for the stars") philosophy, Determinism Hierarchy (`static` > `formal` > `runtime` > `prose`), no lazy git-history copying, and ban trivial cosmetic runtime checks.
5. `skill/references/phase-4-comply.md` — add the Smart Compliance PR strategy (single setup PR for ≤ 20 files; autonomously merged green per-rule cleanup PRs for > 20 files, leaving the final setup PR tiny and clean).
6. `skill/references/phase-5-connect.md` — move interactive harness/app/env connection to the upfront window right after user approval (with `init-data-refs` and `local-hook` running cleanly without extra waits).
7. `skill/references/phase-6-verify-and-switch-on.md` — align final gate and PR summary with the front-loaded + clean-setup-PR flow.
