# Uninstall the Software Factory

Use this playbook to cleanly and completely remove the Software Factory from a repository — both local files and GitHub state.

---

## 1. Remove Local Factory Files and Hooks

Run from the repository root:

```bash
npx --yes build-software-factory uninstall
```

If any factory file it would delete has changes that are not committed, it removes nothing, prints those files, and exits with code 2. Then you check in with the person before anything is lost:

1. Look at each listed file: `git diff -- <file>` for edited ones, open the new ones.
2. Show the person the list in plain words: each file, what changed in one line, and your recommendation (keep it by committing or copying it out, or let it go because it is the factory's own output).
3. Wait for their answer. Commit or copy what they want kept.
4. Only then run `npx --yes build-software-factory uninstall --discard-changes`.

Never pass `--discard-changes` on your own.

This removes:
- `.factory/` (runner, definition, sandbox, guardrails, prompts)
- `.github/workflows/factory-*.yml`
- Legacy `.github/bsf/` and `.github/aw/` directories if present
- Factory marker blocks inside `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, `.github/copilot-instructions.md`, `CONVENTIONS.md`, and `.gitattributes`
- Local `post-commit` and `pre-push` factory git hooks

Commit and push the removal to the default branch (or via a PR if the default branch is protected).

---

## 2. Clean Up GitHub Refs, Branches, and Secrets

1. **Close any open factory PRs** (`gh pr list --state open`) that are no longer wanted.
2. **Delete remote factory branches and hidden data/media refs:**
   - `refs/factory/data`
   - `refs/factory/media`
   - Any `refs/heads/factory/*` or `refs/heads/factory-settings/*` branches
   ```bash
   gh api -X DELETE repos/<owner>/<name>/git/refs/factory/data
   gh api -X DELETE repos/<owner>/<name>/git/refs/factory/media
   ```
3. **Delete factory secrets/variables (confirm with the user first if they want to keep their GitHub App credentials for a future reinstall):**
   - `FACTORY_HARNESS_AUTH` (secret)
   - `FACTORY_SANDBOX_ENV` (secret)
   - Legacy `ANTHROPIC_API_KEY` (secret, if added only for the factory)
   - Optional (only if the user is NOT reinstalling): `FACTORY_APP_ID`, `FACTORY_APP_CLIENT_ID`, `FACTORY_RUNS_ON` (variables) and `FACTORY_APP_PRIVATE_KEY` (secret).

Verify with `git status`, `gh pr list`, `gh secret list`, and `gh api repos/<owner>/<name>/git/refs/factory` that nothing unwanted remains.
