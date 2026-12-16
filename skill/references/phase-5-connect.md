# Phase 5 — Connect and Instrument

Wire up the repository's hidden data store, coding harness, GitHub App, safe test-only secrets, budget (API plans only), and local learning hook.

---

## 1. Initialize Hidden Data & Media Refs

Create `refs/factory/data` (with an initial valid `state/1` `state.json`) and `refs/factory/media` so the Dashboard loads cleanly immediately on first visit:

```bash
npx --yes build-software-factory init-data-refs --repo <owner>/<name>
```

*(Idempotent: if the refs already exist, it leaves existing records untouched.)*

---

## 2. Connect the User's Coding Harness

Always pass **explicit non-interactive flags** so commands never hang waiting for interactive TTY prompts:

- **Claude Code (subscription):**
  ```bash
  ./.factory/bin/bsf connect --driver claude-code --auth subscription
  ```
- **OpenAI Codex (subscription):**
  ```bash
  ./.factory/bin/bsf connect --driver codex --auth subscription
  ```
- **GitHub Copilot (zero secrets):**
  ```bash
  ./.factory/bin/bsf connect --driver copilot --auth github_token
  ```
- **Antigravity (`agy`):**
  - Self-hosted runner (Google AI Pro subscription, \$0 extra):
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth self_hosted
    ```
  - GitHub Cloud with `GEMINI_API_KEY`:
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth api_key --api-key "<KEY>"
    ```
- **Any of the 16+ API-key providers** (`anthropic`, `openai`, `gemini`, `openrouter`, `xai`, `deepseek`, `mistral`, `groq`, `together`, `fireworks`, `cerebras`, `bedrock`, `vertex`, `azure`, `custom`, etc.):
  ```bash
  ./.factory/bin/bsf connect --provider <id> --auth api_key --api-key "<KEY>"
  ```

### Human Checkpoint 2 (Only If Browser Sign-In Is Needed)

If the command requires the user to click **Authorize** in a browser window (such as Claude Code subscription sign-in) or click **Create GitHub App**:
1. Tell the user clearly in plain English **before** or **when** the browser prompt opens what to click.
2. **Wait until it completes and succeeds.** If it times out or exits non-zero, **do NOT move on or open the setup PR** — tell the user the exact one step needed and wait to re-run until `FACTORY_HARNESS_AUTH` is confirmed on GitHub.

---

## 3. 1-Click GitHub App (Only If Missing)

Check whether `FACTORY_APP_ID` (repo variable) and `FACTORY_APP_PRIVATE_KEY` (repo secret) are already set.
- If **both already exist**, skip this step.
- If **either is missing**, run:
  ```bash
  npx --yes build-software-factory setup-app --repo <owner>/<name>
  ```
  Wait until the user finishes clicking **Create GitHub App** and installing it on the repo, and both credentials are uploaded.

---

## 4. Safe Test-Only Sandbox Secrets (Only If Needed)

If Phase 1/2 confirmed real test-mode third-party credentials are needed (and the user confirmed none of the listed key names are production keys):

```bash
npx --yes build-software-factory env-screen --upload --repo <owner>/<name> [--exclude KEY1,KEY2]
```

This strips comments/blank lines, blocks obvious live/production key patterns, and uploads only the approved test-only settings to `FACTORY_SANDBOX_ENV` without ever printing a secret value.

---

## 5. Monthly Budget (API-Key Plans Only)

- **Flat-rate subscriptions** (`claude-code` OAuth, `codex` ChatGPT subscription, `copilot` credits, `antigravity` self-hosted): **skip** USD budget configuration.
- **API-key plans:** update `budget.monthly_usd` in `.factory/definition/factory.yaml` to the cap the user approved in Checkpoint 1.

---

## 6. Universal Local Learning Hook (If Approved)

If the user approved the local learning hook in Checkpoint 1, install it:

```bash
./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]
```

*(Works silently across 21+ local coding harnesses via `memex`, feeding recurring corrections back to the Cloud Factory.)*

Commit any `factory.yaml` updates cleanly to `factory/install`, then proceed to `references/phase-6-verify-and-switch-on.md`.
