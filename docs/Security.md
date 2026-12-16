# Security

This page says what the factory does to keep your code, your secrets and your repository safe, and where the limits are. Everything here is how the factory works today. Each claim names the file that does it.

## What the factory protects

- **Your secrets.** An agent never sees one. Not the model key, not the GitHub key, not the secrets your app needs to start.
- **Your repository.** An agent cannot write to it. It writes files in a scratch copy, and the factory's own code decides what gets pushed.
- **The rules the factory runs under.** An agent cannot change the settings, the guardrails, or the workflows that decide what it may do.

## The three kinds of key

1. **The model key** (`FACTORY_HARNESS_AUTH`, or `ANTHROPIC_API_KEY`). It lives in a repository secret. The factory's runner holds it and talks to the model company for the agent. The agent is given a one-time stand-in address and token that only point at the runner's own small local server (`runner/src/proxy/anthropic-proxy.ts`). That server adds the real key, counts the money, and stops the agent when its allowance is used up.
2. **The factory app's key** (`FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY`). The runner turns it into a short GitHub token for the one job that needs it (`runner/src/lib/app-token.ts`). The app may change code, pull requests, issues and checks. GitHub does not give it permission to edit `.github/workflows/`, on purpose, so it cannot rewrite the rules it runs under.
3. **Your app's own secrets** (`FACTORY_SANDBOX_ENV`). One repository secret holds them. The test machine reads them to start your app. Every line the runner shows an agent has these values replaced with `[redacted]` first (`runner/src/lib/redact.ts`).

## What an agent can and cannot do

The agent runs in a scratch folder, in its own process (in a container where Docker is there). Before it starts, the runner builds its environment from scratch and removes anything that looks like a key: names starting `GITHUB_`, `ACTIONS_`, `RUNNER_`, `FACTORY_`, `ANTHROPIC_`, `AWS_`, `AZURE_`, `GOOGLE_`, `OPENAI_`, `STRIPE_`, and tools that load code at start. Then it checks the result again and stops the run if one slipped through, or if any known secret value appears in it (`runner/src/isolate/agent-runner.ts`).

- The agent has **no GitHub token**. It cannot push, open a pull request, or comment. The runner does those things after the work is checked.
- The agent **can** run commands and reach the internet from the test machine. The factory does not keep or enforce a list of allowed sites (see [The Sandbox](<The Sandbox.md>)). The protection is that it holds nothing worth stealing.
- The **verifier** is a second agent that has not seen the builder's reasoning. It gets a fresh copy of the finished change and the written goal, and gives a pass or fail.

## What stops a bad change

- **The protected-files check** (`factory/policy`, `runner/src/commands/check-pr.ts`). A pull request from a factory branch may not change `.github/**` or `.factory/definition/**`. Changes to the settings come from two places only, and a person decides both: the separate definition pipeline, whose pull request a person merges, or an edit you approve in the chat. Only the factory's own upgrade is exempt, and only for files that are byte for byte what the factory's official release ships (`runner/src/commands/official-files.ts`). The place upgrades come from is named once, in `factory-schedule.yml`, which only a person can change.
- **The gates.** The guardrails run on every change, then the verifier (`runner/src/guardrails/engine.ts`). A change that fails them is not pushed as ready.
- **A secret scan.** The diff is searched for secret-looking values before a push.
- **Forks.** A pull request from a copy of the repository is never run next to the factory's secrets. The check says a maintainer must look first (`factory-check.yml`, job `clear-fork`).
- **Who may ask.** Only owners, members and collaborators with write access can start work (`policy.yaml`, `trust`).

## Where your data lives

The factory keeps its records (work items, runs, chat, state) in a hidden branch of your own repository, `refs/factory/data`. It sends nothing to a server of ours. The dashboard is a static website that reads your repository with your own GitHub sign-in. It does not store your token on a server.

## Spending

A monthly dollar limit and a per-item limit are set in the settings. The proxy stops the agent when the money it was given runs out (`docs/Budget.md`).

## What this does not do

- It does not limit what the test machine can reach on the internet.
- It does not stop a person with write access from changing the repository directly. GitHub's branch protection does that, and the factory's setup turns it on where the plan allows.
- On a private repository on GitHub Free, GitHub cannot require checks. The factory still runs them and says so, but cannot make GitHub refuse a merge.
