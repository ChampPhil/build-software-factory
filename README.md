# Build Software Factory

Turn **any** GitHub repository—web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo—into a self-contained, autonomous software factory powered by **whichever coding harness you already run**.

## Install

### Option 1 — Run the `npx` CLI directly (works everywhere)

```bash
npx build-software-factory init
```

Then connect the coding harness you already run (Claude Code, OpenAI Codex, GitHub Copilot, Google Antigravity, or 16+ API-key providers) and set up the repo's GitHub App in 1 click:

```bash
npx build-software-factory connect
npx build-software-factory setup-app --repo owner/name
```

### Option 2 — Add the thin agent skill (pure Markdown, zero bundled code)

```bash
npx skills add ChampPhil/build-software-factory -g
```

Then open your repo in your coding agent (Claude Code, Codex, Antigravity, Cursor, Copilot, etc.) and say:

> **Set up the software factory on this repo.**

Your agent runs `npx build-software-factory init`, inspects your codebase to write `.factory/sandbox/sandbox.json` + `how-to-verify.md`, connects your active harness, and opens the setup PR.

## How It Works

1. **Chief of Staff Chat (`https://buildsoftwarefactory.com`):** Talk directly to your factory in a sleek chat interface. Ask questions about your codebase or recent runs, scope a plaintext `spec.md`, click **Approve & Start** (`1× Standard` or `2× Tournament`), or steer a running Builder mid-flight.
2. **Any Coding Harness (`bsf connect`):** Auto-detects Claude Code (Pro/Max OAuth or API key), OpenAI Codex (ChatGPT Plus/Pro or API key), GitHub Copilot (`GITHUB_TOKEN` with no secret to store in an organization that pays for Copilot; a personal repository needs a fine-grained token in `FACTORY_HARNESS_AUTH`), Google Antigravity (`self-hosted` Google AI Pro or `GEMINI_API_KEY`), or 16+ API-key providers via OpenCode (OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras, Bedrock, Vertex, Azure, Custom OpenAI-compatible).
3. **4 Clean Workflows (`.github/workflows/`):**
   - `factory-chat.yml` — Warm Chief of Staff daemon + fast deterministic approvals, direct factory edits, and issue comments.
   - `factory-work.yml` — 1-VM supervisor running Builder (`1×` or parallel `2× Tournament`) → deterministic `static` / `formal` / `prose` gates → structurally isolated Blind Verifier → PR Presenter + optional `auto_merge` and automatic mainline merge-conflict dispatch.
   - `factory-check.yml` — Protected-path policy check, `Factory-Clear` fast-path, PR review session resume, and universal `check_suite` CI failure detection.
   - `factory-schedule.yml` — Four times, each running its own job: a daily tidy, hardening every second day (learning from PR reviews and local `memex` corrections across 21+ harnesses), a daily check for a newer factory release that upgrades the factory by itself, and a daily start of the test machine. Moving a time on the dashboard never changes which job it runs, and an upgrade keeps your times.
4. **Universal Sandbox & Guardrails (`.factory/`):**
   - `.factory/sandbox/sandbox.json` (`sandbox/2`) + `how-to-verify.md` define how any repository builds, runs (`0..N` services/daemons), checks, and proves itself.
   - `.factory/guardrails/guardrails.yaml` (`guardrails/2`) + automatically synced `GUARDRAILS.md` + `./.factory/bin/bsf check-local` keep local agents and the cloud factory in one compounding loop.

## Local Development

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm -w @bsf/dashboard run build
```
