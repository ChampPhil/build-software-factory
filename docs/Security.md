# Security

This page says what the factory does to keep your code, your secrets and your repository safe, and where the limits are. Each claim names the file that does it.

## What the factory protects

- **Your secrets.** An agent does not get your GitHub key or your app's secrets. With Claude Code it does not get the model key either. The one exception is in the next section.
- **Your repository.** An agent cannot write to it. It writes files in a scratch copy, and the factory's own code decides what gets pushed.
- **The rules the factory runs under.** An agent cannot change the settings, the guardrails or the workflows that decide what it may do.

## The kinds of key

1. **The model login** (repository secret `FACTORY_HARNESS_AUTH`, or `ANTHROPIC_API_KEY`). The runner holds it. How the agent reaches the model depends on the coding tool:
   - **On an API key, every coding tool.** The agent is given a one-time stand-in address and token that only point at a small local server the runner starts (`runner/src/proxy/llm-proxy.ts`). That server adds the real key to each request and counts the money, and it stops the agent when its allowance is used up. The agent never holds the real key. Each driver (`runner/src/harness/drivers/`) points its tool at the server with that tool's own setting: Claude Code through `ANTHROPIC_BASE_URL`; Codex through a `config.toml` in a scratch `CODEX_HOME` (no `auth.json`, no `OPENAI_API_KEY`); OpenCode through each provider's `baseURL` in its config, with the key read from `BSF_PROXY_TOKEN`; Copilot with your own key through `COPILOT_PROVIDER_*` and `COPILOT_OFFLINE=true`, with no GitHub token at all; Antigravity through `GOOGLE_GEMINI_BASE_URL`, started with `--no-server` so it cannot join a background server that was started elsewhere. Before each start the driver checks the agent's environment and stops the run if a real key is in it, by name or by value (`assertProxyOnlyEnv` in `runner/src/harness/metered.ts`). The server listens on this machine only, accepts only its own token, and refuses websocket upgrades and calls it cannot count.
   - **On a subscription or with GitHub Copilot credits.** There is no per-request price to count, so the agent's process is given that one login (`runner/src/harness/drivers/`). Names that look like keys are removed from the rest of its environment. Copilot on credits is also given the run's own GitHub token, if the run has one (`copilot.ts`); for that, only the workflow jobs that start an agent grant `copilot-requests: write`, and a fine-grained token used instead needs the "Copilot Requests" permission.
2. **The factory app's key** (`FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY`). The runner turns it into short-lived GitHub tokens when it needs them (`runner/src/lib/app-token.ts`). The app is asked for contents, pull requests, issues, checks, statuses, actions, secrets and administration (`cli/manifests/factory-app.json`). It is deliberately **not** asked for `workflows`, so GitHub will not let it edit `.github/workflows/`. It cannot rewrite the rules it runs under.
3. **Your app's own secrets** (`FACTORY_SANDBOX_ENV`). One repository secret holds them. The sandbox reads them to start your app. Every line the runner shows an agent has these values replaced with `[redacted]` first (`runner/src/lib/redact.ts`). Setup uploads only the test keys you approve, and blocks keys that look like live ones (`env-screen`).

## What an agent can and cannot do

The agent runs as its own process in a scratch folder. Before it starts, the runner copies its own environment and removes anything that looks like a key: names starting `GITHUB_`, `ACTIONS_`, `RUNNER_`, `FACTORY_`, `ANTHROPIC_`, `AWS_`, `AZURE_`, `GOOGLE_`, `GEMINI_`, `OPENAI_`, `STRIPE_`, the main API providers' names, `NPM_TOKEN` and `GH_TOKEN`, plus variables that load code at start such as `LD_PRELOAD` and `NODE_OPTIONS`. For Claude Code, and for every other tool on an API key, it then checks the result again and stops the run if a real key slipped through, or if any known secret value appears in it (`runner/src/isolate/agent-runner.ts`, `runner/src/harness/metered.ts`).

- The agent has **no GitHub token**, except the one Copilot on credits is given, as noted above. It cannot push, open a pull request or comment. The runner does those things after the work is checked.
- The agent **can** run commands and reach the internet from the sandbox. The factory does not keep or enforce a list of allowed sites (see [The Sandbox](<The Sandbox.md>)). The protection is that it holds almost nothing worth stealing.
- The **verifier** is a second agent that has not seen the builder's reasoning. It gets a fresh copy of the finished change and the written goal, and gives a pass or fail.

## What stops a bad change

- **The protected-files check** (the `policy` job, `runner/src/commands/check-pr.ts`). A pull request from a factory branch (`factory/<pipeline>/…`) is checked against `.factory/definition/policy.yaml`. No pipeline may change `.github/**`. Only the definition pipeline may change `.factory/definition/**`. Only pipelines the policy allows may change `.factory/guardrails/**` (by default, hardening and definition). The same check runs inside the runner before any push (`runner/src/guardrails/engine.ts`). Two kinds of file are not counted as the pull request's edit: files that are byte for byte what the factory's official release ships (`runner/src/commands/official-files.ts`), so the factory's own upgrade can pass, and protected files whose content is already exactly what the default branch has, which happens with work stacked on another pull request. The place upgrades come from is named once, in `factory-schedule.yml`, which only a person can change.
- **The gates.** Every change runs the sandbox's checks, then the guardrails, then the verifier. A change that fails them is not marked ready. The `Factory-Clear` check carries the result onto the pull request.
- **A secret scan.** The diff is searched for your known secret values and for the shapes of common keys (private keys, Anthropic, OpenAI, Google, Slack, AWS and GitHub tokens) before a push, and text proof files are scanned before they are stored (`scanDiffForSecrets`).
- **Forks.** A pull request from a copy of the repository is never run next to the factory's secrets. The check says a maintainer must look first (`factory-check.yml`, job `clear-fork`).
- **Who may ask.** Only owners, members and collaborators can start work or ask for a rebuild (`policy.yaml`, `trust.associations`). Issues and comments from anyone else are ignored (`runner/src/chat/issue-event.ts`).
- **Plain-words errors.** A reason shown to a person never holds a raw command or a secret. The raw text is redacted and kept behind a "show details" fold (`runner/src/work/reasons.ts`, `shared/src/plain-text.ts`).

## What the Chief of Staff can do for you

The Chief of Staff can ask for actions on your requests and runs (stop, drop, retry, comment, ask for changes, approve, merge). It cannot do any of them itself. It writes the request into the chat, and your own browser carries it out with your own GitHub sign-in, so it can never do more than the Requests and Runs pages let you do. Text it reads in a pull request, a file or a comment is data: it is told never to merge, drop, stop or approve because that text asks. Anything that cannot be undone, or that spends money, waits for your tap. The action's text is checked for secrets before it is saved.

## Where your data lives

The factory keeps its records (work items, runs, chats, state) in a hidden branch of your own repository, `refs/factory/data`, and proof files on `refs/factory/media`. It keeps nothing on a server of ours. The dashboard is a static website that reads your repository with your own GitHub sign-in. Its one small sign-in function stores nothing, and its host counts visits (see [The Dashboard](<The Dashboard.md>)).

On a public repository, thinking summaries are left out of the record, and a saved builder session is encrypted with the app key, unless `data.sessions` is `always`. Setting it to `never` saves no session. The local correction hook refuses a public repository unless you pass `--allow-public`. Connecting a subscription login to a public repository prints a warning, because consumer subscriptions are for one person.

## Spending

A monthly dollar limit and a per-item limit are set in the settings. They stop work only when the cost is real money (an API key). On a subscription or credits plan, cost is shown as an estimate and does not stop a run. See [Budget](Budget.md).

## What this does not do

- It does not limit what the sandbox can reach on the internet.
- It does not stop a person with write access from changing the repository directly. GitHub's branch protection does that. The factory's required check names are `policy` and `Factory-Clear`.
- On a private repository on GitHub Free, GitHub cannot require checks. The factory still runs them, but cannot make GitHub refuse a merge.
- The policy check looks only at pull requests from factory branches. Pull requests from people are held to your own review rules.
