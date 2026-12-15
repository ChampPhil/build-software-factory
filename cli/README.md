# `build-software-factory`

Turn **any** GitHub repository—web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo—into a self-contained, autonomous software factory.

## Quick Start

```bash
# 1. Install the factory workflows, prompts, and runner into your repo
npx build-software-factory init

# 2. Connect the coding harness you already run (Claude Code, Codex, Copilot, Antigravity, or 16+ API providers)
npx build-software-factory connect

# 3. (One-time) Create and install the repo's GitHub App in 1 click
npx build-software-factory setup-app --repo owner/name
```

Or add the lightweight pure-Markdown agent skill so your coding agent (Claude Code, Codex, Antigravity, Cursor, Copilot) handles sandbox discovery and setup automatically:

```bash
npx skills add ChampPhil/build-software-factory -g
```

Then tell your agent: **"Set up the software factory on this repo."**

Dashboard & docs: [https://buildsoftwarefactory.com](https://buildsoftwarefactory.com)
