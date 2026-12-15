# Build Software Factory

Turn **any** GitHub repository—web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo—into a self-contained, autonomous software factory.

## Install

```bash
npx skills add ChampPhil/build-software-factory -g
```

Then ask your coding agent to install the software factory in your repository, or run:

```bash
node ~/.agents/skills/build-software-factory/scripts/install-factory.mjs --into .
```

## How It Works

1. **Chief of Staff Chat (`https://buildsoftwarefactory.com`):** Talk directly to your factory in a Claude-style chat interface. Ask questions about your codebase or recent runs, scope a plaintext `spec.md`, click **Approve & Start** (`1× Standard` or `2× Tournament`), or steer a running Builder mid-flight.
2. **4 Clean Workflows (`.github/workflows/`):**
   - `factory-chat.yml` — Warm Chief of Staff daemon + fast `<2s` deterministic approvals and issue comments.
   - `factory-work.yml` — 1-VM supervisor running `Builder` (`claude --resume`) → deterministic `static` / `formal` / `prose` gates → structurally isolated `Blind Verifier`, pushing directly with zero patch-size limit.
   - `factory-check.yml` — Protected-path policy check, `Factory-Clear` fast-path, PR review session resume, and universal `check_suite` CI failure detection.
   - `factory-schedule.yml` — Nightly tidy, 48-hour hardening (learning from PR reviews and local `memex` corrections across 21+ coding harnesses), and release upgrade checks.
3. **Universal Sandbox & Guardrails (`.factory/`):**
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
