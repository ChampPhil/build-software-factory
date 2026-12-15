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

4. **Configure GitHub App & Secrets:**
   - Ensure the repository has `FACTORY_APP_ID` (repo variable), `FACTORY_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, and test-only `FACTORY_SANDBOX_ENV` (repo secrets).
   - Open the install/upgrade PR, merge it, and hand the user their Dashboard link: `https://buildsoftwarefactory.com/?repo=<owner>/<name>`.
