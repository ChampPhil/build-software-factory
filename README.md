> **This repository has moved to [ChampPhil/build-my-software-factory](https://github.com/ChampPhil/build-my-software-factory).** Install from there: `npx skills add ChampPhil/build-my-software-factory -g`. This copy is kept only so factories already installed from it keep working.

# Build Software Factory

**Point it at any GitHub repository. Describe what you want in plain words. Wake up to a pull request that already ran, was tested by a second agent that never saw how it was built, and comes with screenshots and video as proof.**

It runs inside your own repository, on your own GitHub Actions, with the coding tool you already pay for. There is no server of ours in the middle and no new account. No agent ever holds your app's secrets, and none holds your GitHub write access (the one exception: GitHub Copilot on an organization repository uses the run's own GitHub token).

```bash
npx build-software-factory init
```

---

## What you get

You talk to a **Chief of Staff** in a chat. When the goal is clear, you press **Approve & Start**. Then the factory does the rest:

```mermaid
flowchart LR
  A[You chat<br/>with the Chief of Staff] --> B[Builder<br/>writes the change]
  B --> C[Guardrails<br/>static · formal · prose]
  C --> D[Blind Verifier<br/>uses the app, proves runtime rules]
  D -->|fails| B
  D -->|passes| E[PR Presenter<br/>plain words + proof]
  E --> F[Pull request<br/>Factory-Clear ✓]
```

- **One builder, or a tournament.** Run `1× Standard`, or `2× Tournament` where two builders race and the better result goes forward (the verifier judges when both pass the checks).
- **A verifier that can't be talked into it.** It restarts the app on the committed change, works in a clean checkout of it, has never seen the builder's reasoning, and passes or fails with evidence.
- **Proof, not promises.** The pull request carries screenshots and video of the change working, in plain English a non-engineer can read.
- **Keeps trying.** On a failure the builder gets the reasons and goes again (3 attempts by default), then stops and tells you in one sentence what is wrong and what to do.
- **Watch it think.** The dashboard shows every step live: the sandbox starting, each tool the agent runs, and, with Claude Code, short summaries of what it is thinking. Afterwards, *What the agents did* opens any agent's full trail, try by try.

## It works on any repository

The factory assumes nothing about your repo: not the language, the framework, the folder layout, the test command or whether it even has a UI. A web app, a mobile app, a CLI, a library, a compiler, a formal spec, a monorepo. It finds out by reading the repo, and asks you when it can't tell.

The one file that makes this true is the **sandbox recipe**, `.factory/sandbox/sandbox.json` (`sandbox/2`):

| Part | What it is |
|---|---|
| `runs_on` | The machine to use (`ubuntu-latest`, a self-hosted GPU runner, anything) |
| `setup` | Commands that install what the repo needs |
| `services` | `0..N` helpers, such as a database, started in Docker (or as a command) and checked for readiness |
| `daemons` | `0..N` long-running processes of the app itself |
| `checks` | The commands that prove the repo is healthy |
| `env` | Settings, as literal test values or named secrets |
| `cache_inputs`, `caches` | What to keep between runs, and the files that key it |

A setup agent writes the recipe by reading your repo, then **proves it for real** by installing, booting and running every check before it opens the setup PR. If the sandbox ever stops starting, the factory repairs its own recipe and shows the repair live.

## Bring the coding tool you already run

`bsf connect` detects and wires up your tool. Each one runs behind the same runner, the same sandbox and the same checks.

| Tool | Signs in with |
|---|---|
| **Claude Code** | Pro/Max subscription, or an API key |
| **OpenAI Codex** | A ChatGPT subscription, or an API key |
| **GitHub Copilot** | The built-in `GITHUB_TOKEN` in an organization that pays for Copilot (the agent jobs grant `copilot-requests: write`), a fine-grained token with the "Copilot Requests" permission, or your own OpenAI-style provider key |
| **Google Antigravity** | Google AI Pro (self-hosted), or `GEMINI_API_KEY` |
| **12 more providers** via OpenCode | OpenRouter, xAI, DeepSeek, Mistral, Groq, Together, Fireworks, Cerebras, Bedrock, Vertex, Azure, any OpenAI-compatible endpoint |

On an API key, every one of these tools runs behind the same spending cap, and a model the factory has no price for is refused rather than run uncapped. The price list refreshes itself every day from a public catalog, and the dashboard says when it is out of date. On a subscription the dashboard says **Included** instead of showing dollars: a subscription login cannot carry a per-request dollar cap, so each run is stopped by its time limit and your plan's own limits apply. `bsf connect` and the dashboard say this plainly.

## Guardrails that compound

Rules live in `.factory/guardrails/guardrails.yaml` (`guardrails/2`), in four kinds:

- **Static**: any rule a command can check the same way every time by reading the code: a linter, a type check, an import boundary, a ban on a dangerous call, two files that must agree. Setup brings the code to zero violations before the factory switches on, so from then on any failure is new.
- **Formal**: rules that run a specification or a stronger checker.
- **Runtime**: rules the verifier proves by using the running app.
- **Prose**: written rules a model judges against the changed files.

A rule the code already breaks can record its old violations per file, and the gate then fails only on new ones; the record can only go down, and a rule that reaches zero becomes strict.

`GUARDRAILS.md` is generated from the same list, and `./.factory/bin/bsf check-local` runs them before you push, so your local agents and the cloud factory share one rulebook.

Setup can also read your past chats with coding agents (across 21+ tools, if you say yes) and turn the times you corrected one into guardrails before any work starts. After that, every second day, **hardening** reads the corrections people made (reviews that request changes on factory pull requests, and, if you turn on the local hook, corrections said to a local coding tool from then on) and the latest failed runs and turns the lessons that generalize into new guardrails. It is meant to add or tighten rules, and you review its pull request. The aim: each mistake is made once.

## Secure by construction

- **Agents never hold your secrets.** No GitHub token and no app credential. On an API key, not even the model key: the agent talks to a small local server that holds it. The runner runs each agent in a scratch copy with a cleaned environment, and pushes and opens pull requests only after the work is checked. Command output shown to an agent has secret values replaced with `[redacted]`.
- **A hard spending stop, not an estimate.** On an API key, with any of the coding tools, every request is priced from the usage the model company reports and refused once the allowance is spent. A model with no listed price does not run. A monthly budget and a per-item budget are settings you can change on the dashboard. On a subscription nothing is billed per request, so the dashboard says **Included**.
- **The factory can't rewrite its own rules.** A `policy` check, always loaded from the default branch, refuses any change to protected files by an agent pipeline. Only the definition pipeline may touch the factory's settings, and a person merges it unless you switch on auto-merge for that pipeline.
- **Outsiders get nothing.** Only owners, members and collaborators can start work. A pull request from a fork is never run next to your secrets.

## Built for real life

- **Usage limits don't kill your work.** When a plan runs out, the request pauses with its branch, draft pull request and session intact, and the dashboard says *"Paused, continues around 3 pm"* with a **Continue now** button. An hourly job resumes it after the reset. No red check, no raw error.
- **Stacked work just works.** Ask for something that builds on an unmerged pull request and the new pull request opens against that branch, says so in its text, and moves to the default branch when the first one merges.
- **Merge conflicts fix themselves.** When the default branch moves and a factory pull request now conflicts, a conflict run merges it back in, keeping the intent of both sides, and clears it again, on the same pull request.
- **Failures are plain English.** A blocked request says the real cause and the one next step. Commands, stack traces and passwords never appear.
- **It upgrades itself.** A daily job checks for a newer factory and opens an upgrade pull request that passes the policy check because every file in it is exactly what the release ships. Your settings, guardrails and times are kept.

## Four small workflows

The whole factory is four files in `.github/workflows/`. They only decide *when* to run and call the runner (`./.factory/bin/bsf`), so almost every upgrade never touches a workflow.

| Workflow | Does |
|---|---|
| `factory-chat.yml` | The Chief of Staff: answers chat and issues, approves specs, makes direct factory edits |
| `factory-work.yml` | One supervisor per request: sandbox → builder → guardrails → blind verifier → pull request, with optional `auto_merge` |
| `factory-check.yml` | The policy check, `Factory-Clear`, review replies that resume the builder, CI-failure repair |
| `factory-schedule.yml` | A daily tidy, hardening every second day, an upgrade check, the daily sandbox start, and the hourly resume of paused work |

State lives in your repository as hidden refs (`refs/factory/data` for records, `refs/factory/media` for proof, `refs/factory/live/*` for what is happening right now). Nothing is stored anywhere else.

## The dashboard

[**buildsoftwarefactory.com**](https://buildsoftwarefactory.com) is a static site. Your browser talks to GitHub directly, with your own sign-in, so it works for private repositories on free plans and stores nothing on a server.

- **Chat**: talk to the Chief of Staff, review the proposed spec, approve it, or steer a running builder mid-flight.
- **Requests**: every request, where it is, what needs you. One request has its conversation, its pull request (the PR's own text, live checks, diff, merge bar), its runs and its activity.
- **Runs**: what ran, how long it took and what it cost, with the agents' full trails.
- **Guardrails**, **Spend**, **Factory**: the rules in force (turn one on or remove one through the Chief of Staff), the budget, and every setting, workflow and person. Settings are editable in place.

It works on a phone: every page is checked at 360, 390 and 412 pixels, in light and dark, on every change.

## Install

**Option 1: the CLI (works everywhere)**

```bash
npx build-software-factory init
npx build-software-factory connect
npx build-software-factory setup-app --repo owner/name
```

`init` copies the factory into your repo (when you are on your default branch it first makes a new branch, so it never writes there), `connect` links the coding tool you run, and `setup-app` creates the repository's GitHub App in one click.

**Option 2: the setup skill (pure Markdown, no bundled code)**

```bash
npx skills add ChampPhil/build-software-factory -g
```

Open your repo in your coding agent (Claude Code, Codex, Antigravity, Cursor, Copilot…) and say:

> **Set up the software factory on this repo.**

The agent runs `init`, inspects your codebase, writes and proves `sandbox.json` and `how-to-verify.md`, connects your harness and opens the setup pull request. Merge it, and the factory is live.

## Documentation

| Read | To learn |
|---|---|
| [Principles](docs/Principles.md) | What the factory believes and why |
| [Architecture](docs/Architecture.md) | The pieces, and one change from start to finish |
| [Setup](docs/Setup.md) | What setup does, step by step |
| [Pipelines](docs/Pipelines.md) | Product work, gardening, hardening, definition, conflict |
| [Verification](docs/Verification.md) | The clear loop, gates and the blind verifier |
| [The Sandbox](docs/The%20Sandbox.md) | The recipe and how a run uses it |
| [Triggers](docs/Triggers.md) | What starts work, the clock, usage limits |
| [Guardrails](docs/Guardrails.md) | The four kinds and how they grow |
| [Security](docs/Security.md) | What agents can and cannot reach |
| [Budget](docs/Budget.md) | How spending is stopped |
| [The Dashboard](docs/The%20Dashboard.md) | Every page and what it does |
| [Schemas](docs/Schemas.md) | The shape of every stored record |

## Develop

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm -w @bsf/dashboard run build
```

After changing the runner or the templates, rebuild the installed copy with `npm -w @bsf/runner run bundle` and `npm run bundle:cli`; CI fails if it is stale. See [CONTRIBUTING](CONTRIBUTING.md) for adding harness adapters and guardrails, and [AGENTS.md](AGENTS.md) for the three properties every change must keep: **defined in code, integrable with any repository, and secure**.

## Credits

Two people shaped this factory.

- **Zach Lloyd**, founder of Warp, for the idea itself: cloud agents doing the work, the factory defined in code so it can be read and changed like any other code, and a codebase kept clean on purpose because agents copy the code they see.
- **Lauren Tan**, for how a person trusts the result. Her pstack work has an agent boot the repository's own app, walk the change and keep the proof. The factory's verifier does that in a sandbox, so you review screenshots and a recording instead of reading every line.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
