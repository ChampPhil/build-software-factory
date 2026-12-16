# Phase 5 — Connect and Instrument (Upfront, Minutes 1–2)

Run this **immediately after the user answers the single upfront question** while they are still at the keyboard — never 45 minutes later after they have walked away.

---

## External-Action Pattern (Mandatory for All 4 External Human Steps)

Never leave the user staring at a collapsed shell spinner or an innocuous status line while waiting on a browser click or external setup. For **every** external human action below (`gh auth login`, subscription harness browser OAuth, 1-click GitHub App `setup-app`, or self-hosted runner registration):

1. **Run the listener/command in the background** (never blocking your turn in a foreground shell call) and wait ~2 seconds to read its initial output (including any `EXTERNAL_ACTION_URL=...` line).
2. **Immediately surface a blocking question** via your harness's native question tool (`AskUserQuestion` / `AskQuestion`, or a plain-text question if unavailable) that:
   - States **directly what the user should do** (including the clickable URL or one-time code), and
   - Offers clear choices:
     - **Done — I completed it**
     - **Didn't open / need the link or retry**
     - *(Where applicable)* **I'm away from my computer / switch to an API key instead**
3. **When the user clicks "Done", verify it actually landed** (check the background command status + `gh secret list` / `gh variable list` / `gh auth status`). If the callback is still wrapping up, wait a few seconds and re-check; if it failed or expired, state the real cause in plain English and re-open cleanly.

---

## 0. GitHub CLI Sign-In (Only If `gh auth status` Failed)

If `gh` is not signed in yet, start `gh auth login` in the background, read the device URL and one-time code, and surface the blocking question telling the user to sign in and confirm *"Done — I signed into GitHub"*. Verify `gh auth status` exits `0` before continuing.

---

## 1. Connect the User's Coding Harness

Always pass **explicit non-interactive flags** so commands never hang waiting for interactive TTY prompts:

- **Claude Code (subscription — instant, zero browser popups when already signed in):**
  Run `./.factory/bin/bsf connect --driver claude-code --auth subscription` directly. It reads your existing local `~/.claude/.credentials.json` (or `CLAUDE_CODE_OAUTH_TOKEN`) and uploads `FACTORY_HARNESS_AUTH` in under 2 seconds (the Cloud Factory host proxy automatically refreshes the access token using the refresh token). Only if Claude Code is not signed in on this machine at all will it ask you to sign in locally first.
- **OpenAI Codex (subscription):**
  - If `~/.codex/auth.json` already exists, run `./.factory/bin/bsf connect --driver codex --auth subscription` directly (no browser needed).
  - If `~/.codex/auth.json` does not exist yet, run `codex login` in the background, surface the blocking question with the sign-in instructions, verify `~/.codex/auth.json` exists, then run `./.factory/bin/bsf connect --driver codex --auth subscription`.
- **GitHub Copilot (zero secrets, no browser needed):**
  ```bash
  ./.factory/bin/bsf connect --driver copilot --auth github_token
  ```
- **Antigravity (`agy`):**
  - **Self-hosted runner (Google AI Pro subscription, \$0 extra):**
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth self_hosted
    ```
    If no self-hosted runner is registered/online on the repository yet, surface the blocking question with the repo's Settings → Actions → Runners link and registration instructions, asking *"Done — my runner is online"* vs *"Switch to Gemini API key in GitHub Cloud instead"*.
  - **GitHub Cloud with `GEMINI_API_KEY` (no browser needed):**
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth api_key --api-key "<KEY>"
    ```
- **Any of the 16+ API-key providers** (`anthropic`, `openai`, `gemini`, `openrouter`, `xai`, `deepseek`, `mistral`, `groq`, `together`, `fireworks`, `cerebras`, `bedrock`, `vertex`, `azure`, `custom`, etc. — no browser needed):
  ```bash
  ./.factory/bin/bsf connect --provider <id> --auth api_key --api-key "<KEY>"
  ```

### Recovering From a Failed Smoke Test
`bsf connect` hard-fails (exits `1`) if the local harness CLI is installed and the smoke test fails:
- **Invalid or unavailable model name:** update `models.*` in `.factory/definition/factory.yaml` to the harness's supported model names (e.g., `opus`/`sonnet` for Claude Code, or check available models for Codex/Copilot/Antigravity) and re-run `./.factory/bin/bsf harness test` until it passes.
- **Expired or rejected auth:** refresh/fix the credentials and re-run `./.factory/bin/bsf connect`.
- **CLI not installed locally:** `bsf connect` will note that local smoke testing was skipped — the `setup-proof` job on GitHub Actions will install and smoke-test the harness on the real target runner in Phase 6.

---

## 2. 1-Click GitHub App (Only If Missing — External Browser Action)

Check whether `FACTORY_APP_ID` (repo variable) and `FACTORY_APP_PRIVATE_KEY` (repo secret) are already set.
- If **both already exist**, skip this step.
- If **either is missing**, run `npx --yes build-software-factory setup-app --repo <owner>/<name>` **in the background**, read its `EXTERNAL_ACTION_URL=http://localhost:8787/start` line (~2 seconds), and immediately surface the blocking question:
  - What to do: *"Open `http://localhost:8787/start`, click **Create GitHub App**, and then click **Install** on this repository."*
  - Choices: *"Done — I created and installed the App"* / *"Didn't open — retry"*.
  - After they confirm **Done**, verify `FACTORY_APP_ID` (`gh variable list`) and `FACTORY_APP_PRIVATE_KEY` (`gh secret list`) are both present on GitHub.

---

## 3. Safe Test-Only Sandbox Secrets (Only If Approved)

If the user approved uploading specific test-only `.env` keys (excluding any production or paid keys):

```bash
npx --yes build-software-factory env-screen --upload --repo <owner>/<name> [--exclude KEY1,KEY2]
```

This strips comments/blank lines, blocks obvious live/production key patterns, and uploads only the approved test-only settings to `FACTORY_SANDBOX_ENV` without ever printing a secret value.

---

## 4. Initialize Hidden Data & Media Refs, Budget & Local Hook

These require no further human input:

1. **Initialize hidden data & media refs (`state/1`):**
   ```bash
   npx --yes build-software-factory init-data-refs --repo <owner>/<name>
   ```
   *(Idempotent: leaves existing records untouched if already created.)*
2. **Monthly budget (API-key plans only):**
   - Skip completely for flat-rate subscriptions (`claude-code` OAuth, `codex` ChatGPT subscription, `copilot` credits, `antigravity` self-hosted).
   - For API-key plans, set `budget.monthly_usd` in `.factory/definition/factory.yaml` to the cap the user approved.
3. **Universal local learning hook (if approved):**
   ```bash
   ./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]
   ```

Once all credentials are verified on GitHub, tell the user plainly:
> *"Everything that needs you is done — you can walk away now. I'll message you once the setup PR is open and green."*

Then proceed straight into **Part 2 (Deep Assessment)** of `references/phase-1-assess.md` and run Phases 2, 3, 4, and 6 autonomously.
