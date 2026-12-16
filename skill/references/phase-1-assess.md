# Phase 1 — Assess the Repository

Build a complete, honest picture of the repository before writing any sandbox recipe or code rules. You are looking for **what is already good and worth preserving**, not just what is missing.

Do this silently before Checkpoint 1 so you can speak from direct evidence.

---

## 1. Inventory What Exists

Inspect the repository directly (manifests, build files, CI workflows, source tree, docs):

- **Languages, frameworks, runtimes, and package managers** (and whether this is a single project or a monorepo with multiple apps/packages).
- **How it builds, tests, lints, formats, and typechecks:** read `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Makefile`, `Dockerfile`, devcontainers, and existing `.github/workflows/*.yml`.
- **Existing CI workflows and required checks:** note what already runs on pull requests. **Do not rewrite or break the team's existing CI workflows.**
- **Folder layout and boundaries:** notice how features, packages, or layers are organized, and which modules import which.
- **Dominant patterns worth enforcing:** for recurring concerns (HTTP/API calls, database access, error handling, logging, configuration loading, state management), look at what most of the codebase actually does — not just what aspirational docs say.
- **Existing engineering conventions:** read `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `.cursorrules`, `CONVENTIONS.md`, or similar files for explicit do/don't rules.

---

## 2. Spot Tooling Gaps & External Dependencies

- **Missing baseline tooling:** if the repository has no linter, formatter, or test runner at all, note it clearly. An empty check suite lets bad changes pass unchallenged. In Phase 3 you will propose adding the smallest standard toolchain for the repo's language (and note that transparently in Checkpoint 1).
- **External services and third-party integrations:**
  - Distinguish between **throwaway local services** that can run inside the test environment (e.g., an ephemeral local database or cache container with fake test credentials) and **real third-party services** that require a real test-mode credential (e.g., Stripe test mode, auth provider test tenant, transactional email sandbox).
  - **No fake-pass stubs:** a fake key that only lets a server boot without exercising real behavior does not count as verification.
  - Check local `.env*` files safely without ever printing secret values:
    ```bash
    npx --yes build-software-factory env-screen --list-only
    ```
    This prints grouped variable **names only** and flags any likely live/production keys.

---

## 3. Mine Past Local Corrections (21+ Harnesses)

Check if the user has past local coding sessions for this checkout (Claude Code, Codex, Antigravity/Gemini, Cursor, Windsurf, Copilot, OpenCode, Cline, Zed, Aider, etc.) via `memex` if installed locally, or check recent git history for revert/fixup patterns.

Look for repeated user corrections ("no, don't do X", "always use Y instead", "never touch Z"):
- A correction only becomes a proposed **active** code rule if it is:
  1. **Actionable** (tells an agent what to do or not do),
  2. **Specific** (a tool or reviewer can clearly tell pass from fail),
  3. **Scoped** (clear which files/paths it applies to), and
  4. **Repeated** (happened more than once) or confirmed by the user in Checkpoint 1.
- One-off or uncertain observations can be noted as `status: proposed` so the user can promote or dismiss them later on the Dashboard.

---

## 4. Detect Harness & Existing GitHub Setup

Run these quick read-only checks so Checkpoint 1 only asks what is genuinely undecided:

```bash
./.factory/bin/bsf connect --detect
gh variable list
gh secret list
```

Record:
- Which coding harness the user is currently running (`claude-code`, `codex`, `copilot`, `antigravity`, or none/other).
- Whether `FACTORY_APP_ID` (repo variable) and `FACTORY_APP_PRIVATE_KEY` (repo secret) already exist.
- Whether `FACTORY_HARNESS_AUTH` already exists.

When done, proceed silently to `references/phase-2-sandbox.md`.
