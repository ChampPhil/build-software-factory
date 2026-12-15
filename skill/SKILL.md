---
name: build-software-factory
description: Turn any GitHub repository into a streamlined, repo-agnostic autonomous software factory — universal sandbox/2, 4-kind guardrails, Chief of Staff chat UI, and 4 GitHub Actions workflows.
---

# Build Software Factory

Use this skill to install, upgrade, repair, or drive the Software Factory on **any** GitHub repository (web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo).

## 1. Detect Whether a Factory Is Installed

Check **only** for `.factory/definition/factory.yaml` in the repository root. Never guess from `AGENTS.md` or `CLAUDE.md`.

- **If `.factory/definition/factory.yaml` already exists:** Ask the user whether they want to handle their request locally or through the Cloud Factory (via the Dashboard Chief of Staff at `https://buildsoftwarefactory.com`), or whether they want to upgrade/repair the factory.
- **If it does not exist:** Follow the Setup flow below.

## 2. Install or Upgrade the Factory

1. **Copy the 4 workflows, 3 freehand prompts, templates, and runner (`bsf` + `bsf.cmd`):**
   ```bash
   node <skill-dir>/scripts/install-factory.mjs --into .
   ```
   *(On an upgrade, this automatically removes any retired `factory-*` workflows, `.github/aw`, `.github/bsf`, and old triage templates while keeping your `.factory/definition/` and `.factory/guardrails/` intact.)*

2. **Discover and prove the universal sandbox (`.factory/sandbox/sandbox.json` + `.factory/sandbox/how-to-verify.md`):**
   - Inspect the repository to determine its exact OS runner (`runs_on`: `"ubuntu-latest"`, `"macos-latest"`, `"windows-latest"`, or custom), `setup` commands, `services` (`0..N`), `daemons` (`0..N`, empty `[]` for CLIs/libraries/formal repos), `checks` (`[{ name, command }]`), `env` (non-secret values + test-only secret names from `FACTORY_SANDBOX_ENV`), and `cache_inputs` globs (files `setup` reads).
   - Write `.factory/sandbox/sandbox.json` (`schema: "sandbox/2"`) and `.factory/sandbox/how-to-verify.md` (short plaintext guide explaining how a real consumer exercises the built artifact and captures proof into `/out/media/`).
   - Prove the sandbox locally with `./.factory/bin/bsf doctor` and `./.factory/bin/bsf sandbox checks`.

3. **Initialize guardrails & local sync:**
   - Review `.factory/guardrails/guardrails.yaml` (`schema: "guardrails/2"`) and run `./.factory/bin/bsf guardrails sync` to generate `.factory/guardrails/GUARDRAILS.md`.
   - Ask the user whether they want to enable the universal `memex` local-hook (`./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]`), which captures local coding corrections across all 21+ harnesses via a silent background git hook.

4. **Connect the Harness You're Already Running & Configure GitHub App:**
   - First detect the user's current harness with `./.factory/bin/bsf connect --detect`.
   - **If the detected harness is one of the 4 native harnesses (`claude-code`, `codex`, `copilot`, or `antigravity`):** ask the user as an ordinary setup question whether they want to use that harness to power their Cloud Factory.
     - If **yes**, run `./.factory/bin/bsf connect` (which wires `harness:` in `.factory/definition/factory.yaml`, sets `FACTORY_HARNESS_AUTH` or zero-secret `copilot-requests: write` / `self-hosted` runner mode, warns if the repo is public before uploading consumer subscription tokens, and runs a 1-turn live smoke test via `bsf harness test`).
     - For **Antigravity (`agy`)**, explicitly ask whether they want to run on their own machine/server (uses their Google AI Pro subscription at \$0 extra) or in GitHub Cloud (uses `GEMINI_API_KEY`, free tier available).
   - **If the user is on another harness (Cursor, Windsurf, Cline, Zed, Aider, etc.) or declines subscription auth:** ask them to pick from the 16+ supported API-key providers (Anthropic/Claude Code, OpenAI/Codex, Google Gemini, GitHub Copilot, OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras, AWS Bedrock, Google Vertex, Azure OpenAI, or Custom OpenAI-Compatible) and run `./.factory/bin/bsf connect --provider <id>` to upload `FACTORY_HARNESS_AUTH`.
   - **GitHub App (`FACTORY_APP_ID` + `FACTORY_APP_PRIVATE_KEY`):** If the repository does not already have `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY`, run the built-in 1-click GitHub App Manifest creator:
     ```bash
     node <skill-dir>/scripts/create-app.mjs --repo <owner>/<name>
     ```
     This opens one pre-filled GitHub page, receives the App credentials via localhost callback, uploads `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` automatically, and redirects to install the App on the repository.
   - Ensure test-only sandbox secrets (if any) are stored in `FACTORY_SANDBOX_ENV`.
   - Open the install/upgrade PR, merge it, and hand the user their Dashboard link: `https://buildsoftwarefactory.com/?repo=<owner>/<name>`.
