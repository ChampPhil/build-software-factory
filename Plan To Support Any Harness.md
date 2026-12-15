# Plan To Support Any Harness

> **Goal:** Remove the `ANTHROPIC_API_KEY` lock-in across the entire Software Factory. Shift onboarding from *"sign up for Anthropic API billing"* to **"we detect the coding harness you're already running, ask permission to connect it, and continue setup — or let you pick an API key from 15+ providers if your harness isn't directly supported."**

---

## 1. Core Design Principles

1. **Zero `ANTHROPIC_API_KEY` lock-in:** No workflow, CLI command, prompt, or dashboard screen assumes Anthropic is the only provider. Existing repos with `ANTHROPIC_API_KEY` continue to work with zero breaking changes.
2. **4 Native Subscription Drivers + 1 Universal API-Key Driver (`opencode`):** Instead of maintaining 15+ brittle CLI wrappers, we maintain **5 clean drivers** behind one `HarnessDriver` interface:
   - `claude-code` — Claude Pro/Max (`CLAUDE_CODE_OAUTH_TOKEN`) or `ANTHROPIC_API_KEY` (also supports Bedrock/Vertex/Foundry)
   - `codex` — ChatGPT Plus/Pro (`CODEX_AUTH_B64`) or `OPENAI_API_KEY`
   - `copilot` — GitHub Copilot Pro/Enterprise via native `GITHUB_TOKEN` (`copilot-requests: write`, **zero secrets**)
   - `antigravity` — Google AI Pro/Ultra via local `self-hosted` runner **or** `GEMINI_API_KEY` in GitHub Cloud (works on Google AI Studio free tier)
   - `opencode` — Universal headless CLI (`opencode run --format json`) supporting **16+ first-class API-key provider presets** (and 75+ via Models.dev) with one uniform JSON event stream
3. **Host-only secrets (`AGENTS.md` security invariant):** Agent sandboxes never see raw API keys or personal OAuth tokens. All secrets are either kept on the host proxy or strictly isolated/redacted and scanned before any log, comment, or PR write.
4. **Defined in code:** Active harness, auth mode, provider, and role models live in `.factory/definition/factory.yaml` (`harness:` block). Switching harnesses is a normal reviewed config change + secret update.
5. **Honest ToS & repo-visibility guardrails:** Never silently upload a personal single-user consumer OAuth token to a public repository or attempt an impossible browser OAuth flow on a headless cloud runner.

---

## 2. The New Onboarding Flow (`bsf connect` + `skill/SKILL.md`)

During setup (Step 4 of `skill/SKILL.md`), the installer runs `./.factory/bin/bsf connect` (or the agent asks the exact same ordinary setup question):

```mermaid
flowchart TD
    A["Setup reaches Step 4: Connect Harness"] --> B["Auto-detect active harness<br/>(env vars + installed CLI + local auth)"]
    B --> C{"Active harness is one of<br/>Claude Code / Codex /<br/>Copilot / Antigravity?"}
    C -- Yes --> D["Ask permission:<br/>'I see you're running X.<br/>Use X to run your Cloud Factory?'"]
    D -- Yes --> E{"Which harness?"}
    E -- "Claude Code" --> E1["Check repo visibility.<br/>Private: claude setup-token → FACTORY_HARNESS_AUTH<br/>Public: warn + offer API key or Copilot"]
    E -- "Codex" --> E2["Check repo visibility.<br/>Private: base64 ~/.codex/auth.json → FACTORY_HARNESS_AUTH<br/>Public: warn + offer OPENAI_API_KEY or Copilot"]
    E -- "Copilot" --> E3["Zero secrets needed.<br/>Enable copilot-requests: write in workflows."]
    E -- "Antigravity (agy)" --> E4["Ask: Own machine/server (Google AI Pro, $0 extra)<br/>OR GitHub Cloud (GEMINI_API_KEY, free tier ok)?"]
    D -- No --> F
    C -- "No (Cursor, Windsurf, Cline, Zed, etc.)" --> F["Ask user to pick from 16+ API-key providers<br/>(including Anthropic / Claude Code, OpenAI, Gemini,<br/>OpenRouter, xAI, DeepSeek, Bedrock, Vertex, etc.)"]
    F --> G["Upload key to FACTORY_HARNESS_AUTH<br/>via gh secret set"]
    E1 --> H["Write harness: block in factory.yaml"]
    E2 --> H
    E3 --> H
    E4 --> H
    G --> H
    H --> I["Run 1-turn live smoke test (bsf harness test)"]
    I --> J["Continue normal factory setup & open PR"]
```

### Supported API-Key Provider Catalog (16 First-Class Presets, Minimum 15 Met)

When the user's current harness isn't one of the 4 native ones (or they decline subscription auth / are on a public repo), `bsf connect` presents this catalog — **zero workflow YAML changes needed per provider**:

| # | Provider | Engine Used | Env Var Mapped on Host | Example Default Model |
| :---: | :--- | :--- | :--- | :--- |
| 1 | **Anthropic (Claude Code)** | `claude-code` | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5` / `claude-opus-4-5` |
| 2 | **OpenAI (Codex)** | `codex` | `OPENAI_API_KEY` | `gpt-5.3-codex` |
| 3 | **Google Gemini (AI Studio)** | `antigravity` / `opencode` | `GEMINI_API_KEY` | `gemini-2.5-pro` |
| 4 | **GitHub Copilot / Models** | `copilot` | `GITHUB_TOKEN` (no secret) | `claude-sonnet-4.5` |
| 5 | **OpenRouter** *(200+ models)* | `opencode` | `OPENROUTER_API_KEY` | `anthropic/claude-sonnet-4.5` |
| 6 | **xAI (Grok)** | `opencode` | `XAI_API_KEY` | `xai/grok-4` |
| 7 | **DeepSeek** | `opencode` | `DEEPSEEK_API_KEY` | `deepseek/deepseek-reasoner` |
| 8 | **Mistral** | `opencode` | `MISTRAL_API_KEY` | `mistral/devstral-medium` |
| 9 | **Groq** | `opencode` | `GROQ_API_KEY` | `groq/llama-3.3-70b-versatile` |
| 10 | **Together AI** | `opencode` | `TOGETHER_API_KEY` | `togetherai/Qwen/Qwen3-Coder-480B` |
| 11 | **Fireworks AI** | `opencode` | `FIREWORKS_API_KEY` | `fireworks/accounts/fireworks/models/qwen3-coder` |
| 12 | **Cerebras** | `opencode` | `CEREBRAS_API_KEY` | `cerebras/qwen-3-coder-480b` |
| 13 | **AWS Bedrock** | `claude-code` / `opencode` | `AWS_BEARER_TOKEN_BEDROCK` / IAM | `anthropic.claude-sonnet-4-5` |
| 14 | **Google Vertex AI** | `claude-code` / `opencode` | `GOOGLE_APPLICATION_CREDENTIALS` | `claude-sonnet-4-5` |
| 15 | **Azure OpenAI / Foundry** | `opencode` / `claude-code` | `AZURE_OPENAI_API_KEY` | `azure/gpt-5` |
| 16 | **Custom OpenAI-Compatible** *(Ollama, vLLM, LiteLLM, corporate proxy)* | `opencode` | `OPENAI_API_KEY` + `base_url` | user-specified |

---

## 3. Schema & Config Changes (`factory/3`)

Add an optional, backwards-compatible `harness` block to `FactoryConfig` in `shared/src/types.ts` and `schema/factory.json` (if omitted, defaults to `driver: "claude-code"`, `auth: "api_key"`, `provider: "anthropic"` so every existing repo keeps working untouched):

```yaml
harness:
  driver: claude-code          # claude-code | codex | copilot | antigravity | opencode
  auth: subscription           # subscription | api_key | github_token | self_hosted
  provider: anthropic          # provider preset id from catalog (e.g. openai, openrouter, xai, deepseek, ...)
  base_url: ""                 # optional, only for custom OpenAI-compatible / Azure / LiteLLM endpoints
  max_ai_credits: 50           # optional, Copilot CLI per-run credit cap
```

And add optional metadata on `RunDoc` (`shared/src/types.ts` + `schema/run.json`):
- `harness_driver?: HarnessDriverId`
- `billing_mode?: "api" | "subscription" | "credits"` (so the Spend page and PR footer never show misleading `$0.00` on flat-rate plans).

---

## 4. Architecture: The `HarnessDriver` Abstraction

Create `runner/src/harness/`:

| File | Responsibility |
| :--- | :--- |
| `types.ts` | `HarnessDriverId`, `HarnessAuthMode`, `HarnessConfig`, `HarnessRunOptions`, `HarnessRunOutput`, `HarnessDriver` interface |
| `providers.ts` | Declarative 16+ provider preset catalog (id, label, default driver, env var name, default role models, docs/key URL) |
| `detect.ts` | Active-harness auto-detection (checks runtime env vars like `CLAUDE_CODE*`, `CODEX*`, `ANTIGRAVITY*`, `GITHUB_COPILOT*`, then installed CLIs & local auth files) |
| `drivers/claude-code.ts` | Wraps `claude -p --output-format stream-json` behind `anthropic-proxy.ts`. Detects `sk-ant-oat*` OAuth tokens and sends `Authorization: Bearer` instead of `x-api-key` on the host side — keeping the sandbox secret-free, with full X-Ray + live steering. |
| `drivers/codex.ts` | Wraps `codex exec --json`. Supports `OPENAI_API_KEY` and `CODEX_AUTH_B64` (restored into an isolated host/ephemeral `CODEX_HOME` with `0600` perms, scrubbed on exit, never written to repo or logs). Parses Codex JSONL events into normalized `TrajectoryEvent[]`. |
| `drivers/copilot.ts` | Wraps GitHub Copilot CLI (`copilot -p` / `gh copilot`) using short-lived `GITHUB_TOKEN` and `--max-ai-credits`. Parses JSON output into `TrajectoryEvent[]`. |
| `drivers/antigravity.ts` | Wraps `agy -p --output-format json`. Uses local OS keyring on `self-hosted` runners or `GEMINI_API_KEY` on GitHub-hosted runners. Parses JSON output into `TrajectoryEvent[]`. |
| `drivers/opencode.ts` | Wraps `opencode run --format json --model <provider>/<model>`. Generates an ephemeral `opencode.json` on the host for any of the 16+ providers (including custom `base_url`) and normalizes JSON events into `TrajectoryEvent[]`. |
| `index.ts` | Factory resolver: `resolveHarness(factoryConfig, env)` → picks driver, validates required auth secret, resolves `FACTORY_HARNESS_AUTH` with legacy `ANTHROPIC_API_KEY` fallback, and exports `ensureHarnessCli()` + `runOneShotText()` (for PR Presenter & Prose Guardrails). |

### Single Secret Slot + Auto-Install in Workflows

Update `templates/workflows/factory-work.yml`, `factory-chat.yml`, and `factory-check.yml`:
1. Replace the hardcoded `npm install -g @anthropic-ai/claude-code` step with:
   ```yaml
   - name: Ensure configured harness CLI is installed
     run: ./.factory/bin/bsf harness ensure
   ```
2. Pass the single unified secret plus legacy fallback:
   ```yaml
   env:
     FACTORY_HARNESS_AUTH: ${{ secrets.FACTORY_HARNESS_AUTH }}
     ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
     GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
   ```
3. Support `copilot-requests: write` in `permissions:` when `driver: copilot` is selected (written automatically by `bsf connect` / `install-factory.mjs`), and honor `vars.FACTORY_RUNS_ON` across **all** AI workflows (`factory-chat.yml`, `factory-work.yml`, `factory-check.yml`) — not just `factory-work.yml` — so `self-hosted` Antigravity runners work for Chief of Staff chat and PR checks too!

### Eliminate All Remaining Direct Anthropic Calls

1. **`runner/src/work/work-loop.ts`:** Dispatch builder and verifier via `resolveHarness(...)`. Surface harness-specific actionable errors (e.g., *"Your Codex session expired — run `./.factory/bin/bsf connect --refresh` locally"* or *"Claude subscription rate limit reached — will retry or switch to API key"*).
2. **`runner/src/chat/chief-of-staff.ts`:** Dispatch Chief of Staff turns via `resolveHarness(...)`. Keep the warm daemon working identically across drivers.
3. **`runner/src/work/pr-presenter.ts`:** Replace the raw `fetch("https://api.anthropic.com/v1/messages")` call with `runOneShotText(harness, { system, user, model })`. When using `CLAUDE_CODE_OAUTH_TOKEN`, this routes through unmodified `claude -p --max-turns 1` to stay strictly compliant with Anthropic's ToS.
4. **`runner/src/guardrails/engine.ts` + `runner/src/commands/check-local.ts`:** Route `runProseGuardrails` through `runOneShotText(harness, ...)` instead of requiring `ANTHROPIC_API_KEY`.

---

## 5. Additional High-Leverage Improvements Folded Into This Plan

1. **Single `FACTORY_HARNESS_AUTH` secret slot:** Avoids polluting workflow YAML with 20 separate secret lines and lets us support 16+ (or 75+) providers with **zero** workflow edits.
2. **Live 1-turn smoke test (`bsf harness test`) during `bsf connect`:** Proves the token/key works *before* opening the install PR, catching expired OAuth tokens, wrong keys, or missing permissions immediately instead of failing on the first real run.
3. **`bsf connect --refresh` for subscription tokens:** One-command token refresh whenever a Codex `auth.json` or Claude OAuth token expires, plus automatic expired-token detection with a plain-English next-step message in the Dashboard and PR comments.
4. **`vars.FACTORY_RUNS_ON` wired into ALL 3 AI workflows (`factory-chat.yml`, `factory-work.yml`, `factory-check.yml`):** Today `factory-chat.yml` hardcodes `runs-on: ubuntu-latest`. Wiring `FACTORY_RUNS_ON` everywhere makes `self-hosted` mode (for Antigravity `agy` + local subscriptions) work end-to-end across Chat, Work, and Checks.
5. **Subscription-aware Dashboard UX (Spend, Factory, Runs):**
   - When `billing_mode === "subscription"`, Spend shows `"Included in <Harness> subscription"` instead of `$0.00`, and budget hard-stops use turn/time/credit caps instead of fake USD estimates.
   - Factory settings page displays the connected harness + auth mode + a plain-English hint (`./.factory/bin/bsf connect`) to switch anytime.
6. **File-based Live Steering fallback for non-Claude drivers:** For drivers without an Anthropic HTTP proxy (`codex`, `copilot`, `antigravity`, `opencode`), write incoming owner steer notes to `/out/steer.md` and tell the agent in its prompt to check it between steps — keeping live steering useful everywhere.

---

## 6. Phased Implementation Plan

### Phase 1 — Shared Types, Schemas & Provider Catalog
- Update `shared/src/types.ts`, `schema/factory.json`, `schema/run.json`, and freeze schema surface (`bsf schema-surface --freeze`).
- Build `runner/src/harness/types.ts`, `providers.ts` (16+ presets), and `detect.ts` (active harness detection).
- Rebuild `@bsf/shared`.

### Phase 2 — Host-Proxied `claude-code` OAuth + 4 Additional Drivers
- Update `runner/src/proxy/anthropic-proxy.ts` to detect `sk-ant-oat*` OAuth tokens and send `Authorization: Bearer <token>` on the host side.
- Implement `drivers/claude-code.ts`, `drivers/codex.ts`, `drivers/copilot.ts`, `drivers/antigravity.ts`, `drivers/opencode.ts`, and `runner/src/harness/index.ts`.
- Add normalized JSON-stream → `TrajectoryEvent[]` parsers for every driver.
- Write unit tests for driver resolution, OAuth bearer header switching, provider preset mapping, secret redaction, and trajectory normalization.

### Phase 3 — Rewire All 4 Runner Call Sites & Workflows
- Rewire `work-loop.ts`, `chief-of-staff.ts`, `pr-presenter.ts`, `guardrails/engine.ts`, and `check-local.ts` to use `resolveHarness(...)` / `runOneShotText(...)`.
- Update `templates/workflows/factory-work.yml`, `factory-chat.yml`, `factory-check.yml` to use `bsf harness ensure`, `FACTORY_HARNESS_AUTH`, and `vars.FACTORY_RUNS_ON`.
- Add `bsf connect [--refresh] [--detect]`, `bsf harness ensure`, and `bsf harness test` to `runner/src/cli.ts`.
- Update `bsf doctor` to verify the configured harness & auth instead of hardcoding `ANTHROPIC_API_KEY`.

### Phase 4 — Skill Onboarding & Dashboard Polish
- Update `skill/SKILL.md` Step 4 to run the auto-detect + permission question flow (`bsf connect`) with public-repo & Antigravity guardrails.
- Update Dashboard (`dashboard/app/spend/page.tsx`, `dashboard/app/factory/page.tsx`, `dashboard/app/runs/page.tsx`) to display harness info and `"Included in subscription"` cleanly for subscription runs.
- Rebuild `@bsf/runner`, rebundle `skill/assets`, and run full test suite (`npm test` + `npm run build` + `npm run lint`).

### Phase 5 — Verification & Live Proof
- Unit & integration tests covering all 5 drivers + 16 provider presets + backwards compatibility with legacy `ANTHROPIC_API_KEY` configs.
- Live `bsf connect --detect` + `bsf harness test` verification on this machine (testing detected local harness).
- Sync `ChampPhil/vibecoding-for-marketing` and verify `bsf doctor` + a live run using a non-API subscription harness (e.g., Codex or Claude Code OAuth).

---

## 7. Pre-Release Ship Line (Definition of Done)

- [ ] Zero `ANTHROPIC_API_KEY` hard requirement anywhere in `runner/`, `templates/`, `skill/`, or `dashboard/`.
- [ ] `bsf connect` auto-detects Claude Code, Codex, Copilot, and Antigravity, asks permission, warns on public repos for consumer OAuth, and falls back cleanly to 16+ API-key providers.
- [ ] `bsf harness test` passes during setup before opening the install PR.
- [ ] Chat, Work (Builder + Verifier), PR Presenter, Prose Guardrails, and X-Ray all work across `claude-code`, `codex`, `copilot`, `antigravity`, and `opencode`.
- [ ] All unit tests, lint, typecheck, and dashboard builds pass with zero regressions.
