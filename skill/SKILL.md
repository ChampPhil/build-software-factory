---
name: build-software-factory
description: Turn any GitHub repository into a repo-agnostic autonomous software factory — universal sandbox/2, 4-kind guardrails, Chief of Staff chat UI, 4 GitHub Actions workflows, and any coding harness.
---

# Build Software Factory

Use this lightweight skill to install, upgrade, repair, or drive the Software Factory on **any** GitHub repository (web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo).

All executable machinery lives in the standalone npm CLI package (`npx build-software-factory`); this skill contains pure instructions only.

## Communication Style (Always Follow)

- Talk to the user in **short, plain, everyday English** — easy to read on a phone screen in one glance.
- Never use internal jargon or schema names (`sandbox/2`, `guardrails/2`, `factory/3`, `refs/factory/data`, `memex`) when talking to the user. Say what each thing *does* instead (e.g., "the test environment", "the code rules", "learning from your local coding sessions").
- **Batch your questions into ONE single message.** Do all silent inspection first, then ask the user everything you need in one concise numbered list so they only have to reply once.

## 1. Detect Whether a Factory Is Installed

Check **only** for `.factory/definition/factory.yaml` in the repository root. Never guess from `AGENTS.md` or `CLAUDE.md`.

- **If `.factory/definition/factory.yaml` already exists:** Ask the user whether they want to handle their request locally, through the Cloud Factory Dashboard (`https://buildsoftwarefactory.com`), or upgrade/repair the factory (`npx --yes build-software-factory upgrade`).
- **If it does not exist:** Follow the Setup flow below.

## 2. Fast Setup Flow (One User Reply)

### Step A — Silent Prep & Discovery (Do not stop to ask yet)
1. **Install the factory files on a fresh branch:**
   ```bash
   npx --yes build-software-factory init
   ```
   *(This automatically runs a quick preflight check, creates `factory/install` off the default branch, and copies the 4 workflows, 4 prompts, templates, and runner into `.factory/bin/`.)*
2. **Inspect the repository** to determine:
   - How it builds, runs (`0..N` services/daemons — empty `[]` for CLIs/libraries/formal repos), checks (`[{ name, command }]`), and proves itself.
   - Whether any test-only environment variables are required for the test environment (never use production keys; prefer local stubs/fake test keys whenever possible).
   - Which coding harness the user is currently running (`./.factory/bin/bsf connect --detect`).
   - Whether `FACTORY_APP_ID` and `FACTORY_APP_PRIVATE_KEY` are already configured (`gh variable list` / `gh secret list`).

### Step B — Ask ONE Combined Question
Present a short, plain-English summary of what you found and ask **all needed decisions in a single message**:
1. **Coding harness:**
   - If the detected harness is one of the 4 native harnesses (`claude-code`, `codex`, `copilot`, or `antigravity`), ask: *"I see you're running `<Harness>` — want me to connect it to run your Cloud Factory?"*
   - For **Antigravity (`agy`)**, include the choice: *(a) run on your own machine/server using your Google AI Pro subscription (\$0 extra)* or *(b) run in GitHub Cloud using a `GEMINI_API_KEY` (free tier available)*.
   - If the user is on another editor/IDE (Cursor, Windsurf, Cline, Zed, Aider, etc.) or declines subscription auth, offer the 16+ supported API-key providers (Anthropic/Claude Code, OpenAI/Codex, Google Gemini, GitHub Copilot, OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras, AWS Bedrock, Google Vertex, Azure OpenAI, or Custom OpenAI-Compatible).
2. **Local learning hook:** Ask whether they want a silent local git hook that learns from their local coding corrections and feeds them into the Cloud Factory's rules.
3. **Only if needed:** Ask for any missing test-only env values (for `FACTORY_SANDBOX_ENV`) or let them know you will open the 1-click GitHub App creator if `FACTORY_APP_ID` / `FACTORY_APP_PRIVATE_KEY` are not yet set.

### Step C — Apply Everything, Prove It, and Open the Setup PR
1. **Write `.factory/sandbox/sandbox.json` (`schema: "sandbox/2"`) and `.factory/sandbox/how-to-verify.md`**, then prove them locally with `./.factory/bin/bsf doctor` and `./.factory/bin/bsf sandbox checks`.
2. **Sync guardrails:** Review `.factory/guardrails/guardrails.yaml` (`schema: "guardrails/2"`) and run `./.factory/bin/bsf guardrails sync`.
3. **Connect the chosen harness non-interactively** (always pass explicit flags so commands never hang in a non-TTY subshell):
   - Claude Code subscription: `./.factory/bin/bsf connect --driver claude-code --auth subscription`
   - OpenAI Codex subscription: `./.factory/bin/bsf connect --driver codex --auth subscription`
   - GitHub Copilot (zero secrets): `./.factory/bin/bsf connect --driver copilot --auth github_token`
   - Antigravity self-hosted / Gemini Cloud: `./.factory/bin/bsf connect --driver antigravity --auth self_hosted` or `--auth api_key --api-key "<KEY>"`
   - Any of the 16+ API-key providers: `./.factory/bin/bsf connect --provider <id> --auth api_key --api-key "<KEY>"`
4. **Optional local hook & GitHub App:**
   - If approved: `./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]`.
   - Only if `FACTORY_APP_ID` or `FACTORY_APP_PRIVATE_KEY` is missing: `npx --yes build-software-factory setup-app --repo <owner>/<name>`.
   - Only if test-only sandbox secrets were needed: upload them to `FACTORY_SANDBOX_ENV` via `gh secret set`.
5. **Hard Readiness Gate (No Caveats Allowed):**
   - Run `./.factory/bin/bsf doctor --verify-remote`.
   - **NEVER open the setup PR or tell the user the factory is installed if `bsf doctor --verify-remote` fails or if a browser sign-in (such as Claude Code authorization or GitHub App creation) has not completed.** Stop, tell the user the exact one thing they need to click or run, and wait until `bsf doctor --verify-remote` passes with exit code `0`.
6. **Open the install PR** and hand the user the PR link plus their Dashboard link: `https://buildsoftwarefactory.com/?repo=<owner>/<name>`.
