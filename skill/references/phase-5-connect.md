# Phase 5 — Connect and Instrument (Upfront, Minutes 1–2)

Run this **immediately after the user answers the single upfront question** while they are still at the keyboard — never 45 minutes later after they have walked away.

---

## 1. Connect the User's Coding Harness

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

If browser authorization opens (such as Claude Code subscription sign-in), surface the instruction clearly in visible chat text (and use your native question tool if needed) and **wait until it completes and `FACTORY_HARNESS_AUTH` is verified on GitHub**. If it times out or exits non-zero, stop and retry right now while the user is still here — never move on with missing credentials.

---

## 2. 1-Click GitHub App (Only If Missing)

Check whether `FACTORY_APP_ID` (repo variable) and `FACTORY_APP_PRIVATE_KEY` (repo secret) are already set.
- If **both already exist**, skip this step.
- If **either is missing**, run right now while the user is at the keyboard:
  ```bash
  npx --yes build-software-factory setup-app --repo <owner>/<name>
  ```
  Wait until the user finishes clicking **Create GitHub App** and installing it on the repo, and both credentials are verified.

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
