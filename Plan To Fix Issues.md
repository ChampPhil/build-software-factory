# Plan To Fix Issues

> **Goal:** Permanently fix cloud authentication across all 4 workhorse harnesses (Claude Code, Codex, GitHub Copilot, Antigravity), dramatically cut Chief of Staff response latency (including 0ms sidebar appearance for new chats), add full-stack `bsf sandbox prove` to `setup-proof`, and upgrade the live `ChampPhil/vibecoding-for-marketing` factory to this release.

---

## Architecture Overview

```mermaid
flowchart TD
    T1["Track 1: Permanent Auth for All 4 Harnesses<br/>Claude 1-yr setup-token | Codex isolated + writeback |<br/>Copilot org + personal PAT | Antigravity headless flags"] --> T4
    T2["Track 2: Fast Chief of Staff & 0ms Sidebar<br/>Pre-warm on Dashboard open | chief_of_staff: sonnet |<br/>CLI npm/bin cache | optimisticChats in sidebar"] --> T4
    T3["Track 3: Full-Stack bsf sandbox prove<br/>Start services → seed → checks → daemons → teardown<br/>Wired into factory-check.yml setup-proof"] --> T4
    T4["Track 4: Build, Test, Merge & Upgrade<br/>Ship to build-software-factory main + update global skill +<br/>upgrade ChampPhil/vibecoding-for-marketing & verify live"]
```

---

## Track 1 — Permanent, Non-Revoking Auth Across All 4 Workhorse Harnesses

Based on our `/build-from-existing` survey (`anthropics/claude-code-action` `docs/setup.md`, `CodySwannGT/lisa` `7e0e412c`, `alexhawat/mergeCraft` `scripts/codex_auth_writeback.py` @ `5f3a79e4`, GitHub Copilot CLI Docs, `antigravity.google/docs/cli/headless.md`, `billythekidz/cli-agent-skills` `ff3d269c`):

### 1.1 Claude Code (`claude-code`, `auth: "subscription"`)
- **Root cause fixed:** Copying `~/.claude/.credentials.json` fails within hours because Anthropic uses single-use rotating refresh tokens shared with the user's laptop CLI.
- **Changes:**
  - `runner/src/commands/connect.ts`: **Stop** copying `~/.claude/.credentials.json` into `FACTORY_HARNESS_AUTH`. Require a real, independent 1-year `sk-ant-oat...` token (via `CLAUDE_CODE_OAUTH_TOKEN`, `--api-key`, or interactive terminal prompt) — never spawning `claude setup-token` inside a hanging non-TTY pipe.
  - `runner/src/proxy/anthropic-proxy.ts` + `runner/src/harness/claude-oauth.ts`: Keep plain `sk-ant-oat...` Bearer injection + `oauth-2025-04-20` beta header cleanly; classify `OAuth token revoked` / `401` errors into a crystal-clear plain-English recovery message in `runner/src/harness/common.ts` and `runner/src/chat/chief-of-staff.ts`.
  - `skill/references/phase-5-connect.md`: Use the **blocking external-action question pattern** — tell the user the 1 command to run in their own terminal (`claude setup-token` → `gh secret set FACTORY_HARNESS_AUTH --repo <owner>/<name>`), wait for *"Done"*, then verify on GitHub + run `bsf harness test` + `setup-proof`.

### 1.2 OpenAI Codex (`codex`, `auth: "subscription"`)
- **Root cause fixed:** OpenAI ChatGPT subscription `auth.json` rotates `refresh_token` on use; static GitHub Secrets fail with `refresh_token_reused` after the first rotation.
- **Changes (borrowing `alexhawat/mergeCraft` `codex_auth_writeback.py` @ `5f3a79e4`):**
  - `runner/src/commands/connect.ts`: For `codex --auth subscription`, recommend/support minting an **isolated** `CODEX_HOME` login (`CODEX_HOME=<temp> codex login --device-auth`) so the user's laptop `~/.codex/auth.json` never collides with CI.
  - `runner/src/harness/drivers/codex.ts`: In the host-side `finally` block (before deleting `codexHome`), compare the `refresh_token` in `codexHome/auth.json` against the original `FACTORY_HARNESS_AUTH`. If and only if it changed, encrypt and write the updated base64 `auth.json` back to `FACTORY_HARNESS_AUTH` via GitHub's Actions Secrets REST API (`PUT /repos/{owner}/{repo}/actions/secrets/FACTORY_HARNESS_AUTH` using NaCl sealed box / `gh secret set` via the Factory App token) — never printing any secret or stderr to logs.
  - `cli/manifests/factory-app.json`: Add `secrets: "write"` permission so the Factory GitHub App can persist rotated Codex tokens automatically.
  - `runner/test/harness.test.ts`: Add unit test verifying Codex `refresh_token` change detection and write-back trigger (and no-op when unchanged).

### 1.3 GitHub Copilot (`copilot`)
- **Root cause fixed:** Built-in `GITHUB_TOKEN` (`copilot-requests: write`) only works on organization-owned repositories with org billing enabled; personal repositories require a fine-grained PAT (`COPILOT_GITHUB_TOKEN` with `Copilot Requests` scope).
- **Changes:**
  - `runner/src/harness/drivers/copilot.ts`: Pass `COPILOT_GITHUB_TOKEN` when `FACTORY_HARNESS_AUTH` is set (personal repo fine-grained PAT), falling back to `GITHUB_TOKEN` (org repo zero-secret mode).
  - `runner/src/commands/connect.ts` & `skill/references/phase-5-connect.md`: Auto-detect whether the target repo is an org repo vs personal user repo (`gh api repos/<owner>/<name> --jq .owner.type`) and guide the user cleanly to `GITHUB_TOKEN` (org) or fine-grained PAT (`Copilot Requests`, personal).

### 1.4 Google Antigravity (`agy`)
- **Changes (borrowing `billythekidz/cli-agent-skills` `ff3d269c` + `antigravity.google/docs/cli/headless.md`):**
  - `runner/src/harness/drivers/antigravity.ts`: Pass `--mode accept-edits --dangerously-skip-permissions --print-timeout <sec>` for write runs (and `--mode plan` for read-only runs) alongside `--output-format stream-json`. Keep both `self_hosted` (OS keyring, \$0 extra) and `GEMINI_API_KEY` (GitHub Cloud).

---

## Track 2 — Chief of Staff Latency Reduction & 0ms Sidebar Appearance

Measured cold-start breakdown on `vibecoding-for-marketing` (`49785308373`): 10s VM boot + 6s checkout + 2s Node + 7s `npm install -g` + ~20s `opus` reply = ~45–60s first reply; plus 30–60s before a new chat appears in the sidebar.

### 2.1 0ms Optimistic UI Across the Entire Dashboard (No Sacred Cows)
Every user action across the Dashboard must feel instant (0ms local render + `sessionStorage` persistence across tab switches/refreshes + automatic deduplication when `state.json` catches up + clean rollback on API error):
- **Chat sidebar (`dashboard/components/chat-workspace.tsx`):** Add `optimisticChats` (persisted in `sessionStorage` per repo). The instant the user sends the first message in a new chat, prepend `{ id, title: firstMessageSnippet, updated_at: now, spent_usd: 0 }` and merge with `state.recent_chats` in `groupByRecency(...)` — **0ms sidebar appearance**, automatically deduplicated once `state.recent_chats` includes `id`.
- **Approve & Start → Requests & Runs (`dashboard/components/chat-workspace.tsx`, `dashboard/components/shell.tsx`, `dashboard/app/requests/page.tsx`, `dashboard/app/runs/page.tsx`):** The instant the user clicks **Approve & Start** on a proposed spec card, immediately insert an optimistic `PendingRequest` AND an optimistic `"Queued"` run into shared Dashboard state so clicking **Requests** or **Runs** 1 second later shows the new work item and run immediately (never a stale count or missing row).
- **Cancel Run (`dashboard/app/runs/page.tsx`, `dashboard/app/factory/page.tsx`):** Immediately flip the cancelled run's pill to `"Cancelling…"` in 0ms instead of staying `"Running"` until the next GitHub poll.
- **Guardrails Accept / Reject / Remove (`dashboard/app/guardrails/page.tsx`, `dashboard/components/needs.tsx`):** Immediately update the card's status pill (`"Accepted — opening PR…"`, `"Dismissed"`, `"Removal requested…"`) and decrement pending counts in 0ms.
- **Settings & Env Save (`dashboard/components/settings.tsx`, `dashboard/app/env/page.tsx`):** Lock against double-clicks and show immediate optimistic saving/saved state with clean error rollback.
- Add unit tests in `dashboard/test/` covering optimistic chat sidebar insertion/deduplication, optimistic run/request creation on spec approval, and optimistic guardrail/cancel state transitions.

### 2.2 Pre-Warm Cloud Runner on Chat Page Open (`dashboard/components/chat-workspace.tsx`)
- On Chat page mount (when signed in with write access and `!isWarm`), silently dispatch `factory-chat.yml` (`mode: "warm"`) in the background (throttled via `sessionStorage` with a 60-second cooldown so refreshes never double-dispatch).
- Hides the ~25-second GitHub Actions VM boot + checkout + CLI setup behind the time the user spends reading the page and typing their first message.

### 2.3 Faster Default Chat Model & Cached Harness CLI
- `templates/definition/factory.yaml` & `runner/src/harness/providers.ts`: Default `models.chief_of_staff` to `sonnet` (for Claude Code; fast tier for chat, ~4–6s replies instead of ~20s) while keeping `models.builder: opus` for heavy coding work.
- `templates/workflows/factory-chat.yml`: Add `actions/cache@v4` for the global npm/user-local harness CLI directory (`~/.npm-global` / `~/.local/bin`) keyed by `runner/VERSION` + OS, cutting the 7-second `npm install -g` step down to ~1–2 seconds on cold starts.
- `runner/src/chat/chief-of-staff.ts`: Tighten `warm-daemon` inbox polling interval (e.g., 1s instead of 3s) so warm replies start immediately after the inbox commit lands.

---

## Track 3 — Full-Stack `bsf sandbox prove`

- `runner/src/cli.ts` (`case "sandbox"`): Add `bsf sandbox prove`:
  1. Loads `sandbox/2` recipe and `FACTORY_SANDBOX_ENV` secrets.
  2. Runs `sup.runSetup()`.
  3. Starts all declared `services[]` (e.g. Postgres, Redis) and waits for readiness.
  4. Runs optional `seed` command.
  5. Runs all declared `checks[]` against the live services.
  6. Starts all declared `daemons[]` and waits until every daemon's `ready` check passes.
  7. Tears down daemons and services cleanly in `finally` and exits non-zero if any step failed.
- `templates/workflows/factory-check.yml`: Update `setup-proof` to call `./.factory/bin/bsf doctor && ./.factory/bin/bsf sandbox prove` (replaces separate `setup` + `checks` without services/daemons).
- `skill/references/phase-2-sandbox.md` & `phase-6-verify-and-switch-on.md`: Update references to `bsf sandbox prove`.
- Add test in `runner/test/corpus-and-guardrails.test.ts` verifying `bsf sandbox prove` boots daemons/checks and tears down cleanly.

---

## Track 4 — Ship & Upgrade `ChampPhil/vibecoding-for-marketing`

1. Rebuild `@bsf/shared`, `@bsf/runner`, bundle `cli/runner` + `cli/assets`, run full `npm run lint`, `npm run typecheck`, `npm run schema-check`, `npm test` (runner + dashboard), and `npm -w @bsf/dashboard run build`.
2. Open PR on `ChampPhil/build-software-factory`, pass all 8/8 GitHub Actions CI checks + Cloudflare Pages deploy, merge to `main`, and run `npx --yes skills update -g`.
3. Upgrade `ChampPhil/vibecoding-for-marketing` in place (`node cli/bin/bsf-cli.mjs upgrade --into C:\Users\pgv20\Documents\vibecoding_for_marketing --no-branch --force`, update `models.chief_of_staff: sonnet`, push to `main` or open clean upgrade PR).
4. **One 10-second user step for permanent Claude auth on `vibecoding-for-marketing`:** User runs `claude setup-token` in their terminal and saves the 1-year `sk-ant-oat01-...` token via `gh secret set FACTORY_HARNESS_AUTH --repo ChampPhil/vibecoding-for-marketing` (then we verify a live Chief of Staff reply succeeds end-to-end!).
