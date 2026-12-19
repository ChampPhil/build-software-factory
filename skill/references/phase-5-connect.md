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

Always pass **explicit non-interactive flags** so commands never hang waiting for interactive TTY prompts.

**A key or token never passes through you.** Never put one in a command you run, never ask for one in chat, and never read one from a file. Whenever a harness needs a key, PAT or token, the person saves it to GitHub themselves, in their own terminal:

```bash
gh secret set FACTORY_HARNESS_AUTH --repo <owner>/<name>
```

`gh` asks them to paste it there, out of your sight. (For Vertex, whose key is a file: `gh secret set FACTORY_HARNESS_AUTH --repo <owner>/<name> < path/to/service-account.json`.) Ask with a blocking question: *"Done — I saved the key to GitHub"* / *"Didn't work"*. Once they confirm, check that `FACTORY_HARNESS_AUTH` is in `gh secret list`, then run `bsf connect` **without** `--api-key`: it sees the secret is already on GitHub and only records which harness and provider to use. The setup check on GitHub tests the key on the real runner.

- **Claude Code (subscription — independent 1-year token via `claude setup-token`):**
  Never copy `~/.claude/.credentials.json` to GitHub Secrets (its refresh token is shared with the user's laptop and gets revoked as soon as the laptop refreshes). Never run `claude setup-token` inside a non-TTY background pipe either.
  Instead, if `FACTORY_HARNESS_AUTH` is not already set, surface a **blocking question** telling the user the exact 2 commands to run in their own terminal:
  1. `claude setup-token` (opens browser, prints a 1-year `sk-ant-oat01-...` cloud token)
  2. `gh secret set FACTORY_HARNESS_AUTH --repo <owner>/<name>` (paste the token, never paste it into chat)
  Ask: *"Done — I saved the 1-year token to GitHub"* / *"Use an Anthropic API key instead"*.
  Once they confirm **Done**, verify `FACTORY_HARNESS_AUTH` exists in `gh secret list` and configure `factory.yaml` with `harness: { driver: claude-code, auth: subscription, provider: anthropic }`.
- **OpenAI Codex (subscription — isolated login + automatic rotation write-back):**
  - Prefer a dedicated login (`CODEX_HOME=/tmp/bsf-codex codex login --device-auth`) so the user's laptop never collides with GitHub Actions; rotated refresh tokens are automatically written back to `FACTORY_HARNESS_AUTH` by the Factory App (`secrets: write`).
  - If `~/.codex/auth.json` (or `$CODEX_HOME/auth.json`) already exists, run `./.factory/bin/bsf connect --driver codex --auth subscription`.
- **GitHub Copilot:**
  - **Org repo with org-billed Copilot CLI enabled:** `./.factory/bin/bsf connect --driver copilot --auth github_token` (zero secrets: it uses `GITHUB_TOKEN`, and the factory's workflows already grant `copilot-requests: write` to the jobs that run an agent). Needs a recent Copilot CLI (the runner installs the latest and re-installs one older than its minimum).
  - **Personal (non-org) repo:** Copilot CLI requires a fine-grained PAT with the **`Copilot Requests`** permission. The person saves it with `gh secret set FACTORY_HARNESS_AUTH` (above), then run `./.factory/bin/bsf connect --driver copilot --auth github_token`.
- **Antigravity (`agy`):**
  - **Self-hosted runner (Google AI Pro subscription, \$0 extra):**
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth self_hosted
    ```
    If no self-hosted runner is registered/online on the repository yet, surface the blocking question with the repo's Settings → Actions → Runners link and registration instructions, asking *"Done — my runner is online"* vs *"Switch to Gemini API key in GitHub Cloud instead"*.
  - **GitHub Cloud with `GEMINI_API_KEY` (no browser needed):** the person saves the key with `gh secret set FACTORY_HARNESS_AUTH` (above), then:
    ```bash
    ./.factory/bin/bsf connect --driver antigravity --auth api_key
    ```
- **Azure (via OpenCode):** after the person saves the key, `./.factory/bin/bsf connect --provider azure --auth api_key --base-url "https://<resource>.openai.azure.com"`. The runner gives OpenCode `AZURE_API_KEY` and takes `AZURE_RESOURCE_NAME` from the address.
- **Vertex AI (via OpenCode):** signs in with a Google service account file, not an API key. The person saves the file's contents with `gh secret set FACTORY_HARNESS_AUTH --repo <owner>/<name> < path/to/service-account.json`, then run `./.factory/bin/bsf connect --provider vertex --auth api_key`. The runner gives OpenCode a private copy as `GOOGLE_APPLICATION_CREDENTIALS` and sets `GOOGLE_CLOUD_PROJECT` from the file.
- **Any of the 16 supported providers** (`anthropic`, `openai`, `gemini`, `openrouter`, `xai`, `deepseek`, `mistral`, `groq`, `together`, `fireworks`, `cerebras`, `bedrock`, `vertex`, `azure`, `custom`, etc. — no browser needed): after the person saves the key,
  ```bash
  ./.factory/bin/bsf connect --provider <id> --auth api_key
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

Pass in `--exclude` every key you put in the production/live group or the not-needed group during Stage B, plus every key the person asked to block:

```bash
npx --yes build-software-factory env-screen --upload --repo <owner>/<name> --exclude KEY1,KEY2
```

This strips comments and blank lines, and refuses to upload at all while any key that looks live or production is still in the set. What goes up is only the safe test settings the person saw by name, as the encrypted secret `FACTORY_SANDBOX_ENV`. No secret value is ever printed, logged, or shown to an agent.

---

## 4. Initialize Hidden Data & Media Refs, Budget & Local Hook

These require no further human input:

1. **Initialize hidden data & media refs (`state/1`):**
   ```bash
   npx --yes build-software-factory init-data-refs --repo <owner>/<name>
   ```
   *(Idempotent: leaves existing records untouched if already created.)*
2. **Monthly budget (API-key plans only):**
   - Tell the user plainly (`bsf connect` prints it): a subscription login cannot have a per-request dollar cap, so each run is stopped by its time limit and the plan's own limits apply.
   - Skip completely for flat-rate subscriptions (`claude-code` OAuth, `codex` ChatGPT subscription, `copilot` credits, `antigravity` self-hosted).
   - For API-key plans, set `budget.monthly_usd` in `.factory/definition/factory.yaml` to the cap the user approved.
3. **Keep-learning hook (only if the person said yes to "Keep learning from your coding sessions"):** it reads only what is said from now on; the past is the separate "Learn from past coding sessions" answer, used in the deep assessment.
   ```bash
   ./.factory/bin/bsf local-hook --install [--with-checks] [--allow-public]
   ```

Once all credentials are verified on GitHub, tell the user plainly:
> *"Everything that needs you is done — you can walk away now. I'll message you once the setup PR is open and green."*

Then proceed straight into **Part 2 (Deep Assessment)** of `references/phase-1-assess.md` and run Phases 2, 3, 4, and 6 autonomously.
