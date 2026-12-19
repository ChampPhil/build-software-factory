# Setup

Setup turns an existing GitHub repository into a running factory. A person asks for it once, answers a few questions in the first couple of minutes, and then the rest runs on its own. The whole thing takes about 30 to 60 minutes. It ends with one setup pull request.

Two parts do the work:

- **The CLI** (`npx build-software-factory`, folder `cli/`) holds every command that does something: it unpacks the factory's files, creates the GitHub App, uploads secrets and creates the hidden data branches. It has no dependencies.
- **The skill** (`skill/SKILL.md` and `skill/references/`) is plain Markdown. It tells the person's own coding agent what to ask and which CLI commands to run, and in what order.

## Installing

Run the CLI in your repository:

```bash
npx build-software-factory init
```

Or add the skill, so your coding agent drives setup for you:

```bash
npx skills add ChampPhil/build-software-factory -g
```

By default, `init` never writes to the default branch (`--no-branch` turns that off). When you are on the default branch it makes the branch `factory/install` (or `factory/update` if a factory is already there) and puts the factory's files on it: the runner in `.factory/bin/`, the five prompts in `.factory/prompts/`, starter definition files in `.factory/definition/` and `.factory/guardrails/`, and the four workflows in `.github/workflows/` (`factory-chat.yml`, `factory-check.yml`, `factory-schedule.yml`, `factory-work.yml`). The workflows keep almost no logic of their own. Their steps start `./.factory/bin/bsf`. The one other command posts the notice on pull requests from forks.

## What you need

- A git repository hosted on GitHub, with the `gh` command signed in and admin rights on the repository.
- Node.js 22 or newer.
- A coding tool. `bsf connect` detects Claude Code, OpenAI Codex, GitHub Copilot or Google Antigravity, using your subscription or an API key. Any of 16 or more API providers also work through OpenCode.

The factory assumes nothing about your repository. It reads the repository to find the language, build, test and run commands. It never resurrects old `.factory/` files from history on a fresh install.

If `.factory/definition/factory.yaml` already exists, the skill sees a factory is installed. For software work it sorts the work itself (see below). For anything else it offers upgrade, repair or uninstall.

## Local agents and the factory

Thinking happens where you are, and changes to the product's code happen in the factory. A local agent with the skill loaded (and the note setup adds to `AGENTS.md` and the other agent files) follows this without being asked:

- **Here, with no question:** brainstorming, planning, comparing options, explaining or reviewing code, and visual prototypes or mockups kept outside the product's code.
- **The factory, recommended:** anything that changes the product's code. Once the idea is clear, the agent writes a short plan (goal, what changes, how we will know), shows it, and asks once: *Want me to have your cloud factory build this?* You answer **Yes, send it**, **Yes, have two builders race**, or **No, do it here**. On a no, the agent does the work locally and still follows the guardrails.
- **How a yes is sent:** `bsf send-to-factory --title TEXT --spec-file FILE [--context-file FILE] [--race]`. It does what Approve & Start does: it saves a chat on the dashboard (your notes first, then the plan), writes the `approve` message into the inbox, and starts the chat workflow. It uses your own `gh` sign-in, so it can do nothing the dashboard could not. It refuses a plan that holds a key or token, and a title that is already open is not queued twice. It prints the dashboard link for the chat.

## What you do, and what setup does

| You | Setup |
| --- | --- |
| Say yes to the pitch and answer one round of questions | Does everything else |
| Click **Create** and then **Install** on GitHub's App pages | Creates the factory's GitHub App and stores its ID (as a repository variable) and its key (as a repository secret) |
| Sign in to your coding tool (once) | Stores that login as the secret `FACTORY_HARNESS_AUTH` |
| Approve which test keys from `.env` files may be uploaded (optional) | Uploads only those, with no value ever printed, to `FACTORY_SANDBOX_ENV` |
| Merge the setup pull request | Switches the factory on |

All the questions come first, in one message, so you can walk away afterwards. They are:

1. Which coding tool to use.
2. Whether to turn on the local learning hook (see [Self-Improvement](Self-Improvement.md)).
3. Which test-only secrets to upload, if there are `.env` files. Only the names are shown.
4. Whether to create the GitHub App now, if it is missing.
5. A monthly budget, but only for API-key plans. Subscriptions skip it.
6. Whether to run straight through, and whether to land large cleanups as small separate pull requests that merge themselves when they are green (the default).

Any step that needs a click in a browser is started in the background. The skill gives you the link, asks you to confirm when you are done, and then checks on GitHub that it worked.

## The steps

The skill keeps its own phase files in `skill/references/`: `phase-1-assess`, `phase-2-sandbox`, `phase-3-guardrails`, `phase-4-comply`, `phase-5-connect` and `phase-6-verify-and-switch-on`. Setup used to have seven phases. Connecting the coding tool now happens first, while you are at the keyboard, so it is step 1 below though its file is `phase-5-connect`. The old "define the factory" and "instrument" phases are no longer separate: `init` installs the starter definition, and the local learning hook is set up during connect.

### 1. Connect (while you are at the keyboard)

- `bsf connect` finds your coding tool, sets `harness` in `factory.yaml`, stores the login as `FACTORY_HARNESS_AUTH` and runs a small test against the tool. If the tool is installed on your computer and the test fails, it stops with exit code 1.
- For a Claude Code subscription, you run `claude setup-token` yourself and save the result with `gh secret set FACTORY_HARNESS_AUTH`. The factory never copies your laptop's own login, because that login would be revoked the next time your laptop refreshes it.
- `bsf setup-app --repo OWNER/NAME` prints one localhost link. You open it, click **Create GitHub App**, then **Install**. The app asks for no `workflows` permission on purpose, so it can never edit your gates. If the app's ID is already stored on the repository, `setup-app` creates no second app unless you pass `--force`.
- `init-data-refs` creates the two hidden branches (`refs/factory/data` and `refs/factory/media`). It leaves existing records alone.
- `env-screen --list-only` shows variable names from `.env` files and flags keys that look live. `env-screen --upload` uploads the ones you approved.

When all of this is checked on GitHub, the skill tells you that you can walk away.

### 2. Assess

The skill reads the repository: languages, frameworks, package managers, build, test, lint and type commands, existing CI (which it leaves alone), the folder layout, and the patterns most of the code already follows. It reads rule files such as `AGENTS.md` and `CONTRIBUTING.md`. It also looks for past corrections, which become guardrails. Setup asks two separate questions at the start: whether to learn from your past coding sessions (once, now), and whether to keep learning from them (the local hook, below).

- If you said yes to **Learn from past coding sessions**, it runs `bsf learn-from-past`. That downloads a pinned memex release (checked by its hash, kept in `~/.config/bsf/memex/`), reads up to 400 of your past coding-agent sessions for this folder across 21+ coding tools, keeps the messages where you corrected an agent, removes secrets, records them in `hooks/said.json` and prints them for the skill. Nothing keeps running afterwards. It refuses a public repository unless you agree to `--allow-public`, because the record lives in the repository.
- It reads recent revert and fix history.

A correction that is specific and repeated becomes an active guardrail. An uncertain one becomes a `proposed` entry that waits for you on the dashboard.

### 3. Build and prove the sandbox

The sandbox is the recipe for running your repository: `.factory/sandbox/sandbox.json` (schema `sandbox/2`) and a short guide, `.factory/sandbox/how-to-verify.md`, that tells the verifier how to prove a change in this repository. What the sandbox is is described in [The Sandbox](<The Sandbox.md>).

The recipe names the runner to use, the setup commands, any services (databases, caches) and app processes to start, the checks (the repository's own lint, build and test commands), the environment variables, and the folders to cache.

The skill then proves it for real with `bsf doctor` and `bsf sandbox prove`, which set up the sandbox, start the services, run every check and start the daemons. A fast liveness probe of about 5 seconds stops a stuck container engine from stalling setup. If the local computer cannot run the target runner (a different operating system, a missing engine), the skill pushes `factory/install` and the `setup-proof` job in `factory-check.yml` proves the recipe on the real GitHub runner. If two proofs in a row fail with the same error, the skill stops and reads the full log before it tries again.

After setup, the sandbox is started again every day, and on any push that changes its recipe, by `factory-schedule.yml`. If it does not start, a repair run fixes the recipe by itself. When a run starts the sandbox, each setup step shows up live, so a long step never looks frozen.

### 4. Write the guardrails

The skill writes a real set of rules, not a token one, into `.factory/guardrails/guardrails.yaml`. The four kinds, and how each is checked, are in [Guardrails](Guardrails.md). Static rules and formal proofs come first. Every formal rule must carry a seeded bug that it catches. Prose rules are the last resort. If the repository has no linter or formatter at all, setup adds the smallest standard ones and says so in the pull request.

`bsf guardrails sync` checks the file and writes `.factory/guardrails/GUARDRAILS.md`.

### 5. Bring the code to zero

The factory starts clean. The skill fixes every violation of every kind before switching on. The exception is a static rule the code already breaks in many places and that has a `count_command`: its old violations can be recorded per file with `bsf baseline`, so only new ones fail, and each cleanup pull request lowers the record (`bsf baseline --lower`) until the rule is clear and strict.

- **Small cleanup (20 files or fewer):** it all goes in the setup pull request, in separate commits: the factory files, a formatting commit (which can be listed in `.git-blame-ignore-revs`), and the fixes.
- **Large cleanup (more than 20 files):** by default the skill lands the cleanup first as small pull requests off the default branch. Formatting comes first, then one rule or area at a time with at most 20 files each. Each one merges only when your own CI and `bsf check-local` pass. Then `factory/install` is rebased, so the setup pull request holds only the factory's files.

### 6. Prove it and switch it on

Before it opens the setup pull request, the skill needs all of these to pass:

- `bsf doctor --verify-remote`: the definition, sandbox and guardrails files are valid, and GitHub has the app ID, the app key and the harness login.
- `bsf check-local`: the sandbox checks and guardrails pass.
- A real set of active guardrails, with a fresh `GUARDRAILS.md`.
- The `setup-proof` job on `factory/install` is green. It installs your coding tool on the real runner, makes a real model call, and runs `bsf doctor` and `bsf sandbox prove`.

If any of these fails, there is no setup pull request. The skill finds the real cause and fixes it, or tells you the one thing you need to do.

Then it opens the setup pull request with a plain description (what is set up, what was fixed, what ran and passed), and gives you the link and your dashboard link. Merging switches the factory on.

## What is on after you merge

`factory-schedule.yml` runs five jobs (see [Architecture](Architecture.md)). The runner finds each job by the position of its time in the file, so you can move a time without changing the job.

| Job | When (default) | What it does |
| --- | --- | --- |
| `garden` | Daily, 06:00 UTC | Opens a cleanup (gardening) item for new drift |
| `harden` | Every second day, 08:00 UTC | Turns new corrections and failures into guardrails |
| `upgrade` | Daily | Opens a pull request that upgrades the factory, and merges it once its checks pass |
| `sandbox` | Daily, 05:30 UTC | Starts the sandbox and repairs it if it will not start |
| `resume` | Hourly | Carries on any work that stopped for a usage limit |

Every auto-merge setting starts off. A person approves each draft pull request until they turn auto-merge on, per pipeline, from the dashboard.

## Later changes

You do not have to edit a definition file. Settings change from the dashboard's Factory page, or by asking the Chief of Staff, which proposes an edit that opens a pull request.

## Upgrade, repair, uninstall

- **Upgrade:** the daily `upgrade` job opens the pull request. `npx build-software-factory upgrade` does the upgrade by hand, on the branch `factory/update`. It replaces the runner, prompts and workflows, and keeps your definition, sandbox recipe and guardrails. A release that changes workflow files needs one click on the dashboard's Update button, because GitHub does not let the factory's app change workflows.
- **Repair:** run `bsf doctor --verify-remote` first. Then, as needed: `bsf connect --refresh` for an expired login, `setup-app` for a missing app, `init-data-refs` for missing branches, `bsf guardrails sync` for a stale `GUARDRAILS.md`, and `bsf local-hook --uninstall` then `--install` for a broken hook.
- **Uninstall:** `npx build-software-factory uninstall` removes `.factory/`, the `factory-*` workflows, the factory's block in `AGENTS.md` and similar files, and the local hooks. If any factory file it would delete has changes that are not committed, it removes nothing and lists them first. Setup shows you that list with a recommendation, and only deletes once you say so.

## When something fails during setup

| Failure | What happens |
| --- | --- |
| The sandbox will not build or start | Setup stops, shows the failing step, fixes the recipe, and tries again. It does not go on. |
| Code violates a rule it cannot fix cleanly | The skill fixes it in a separate commit or cleanup pull request. It does not hide a violation to leave for later. |
| App creation is abandoned | The create and install steps must finish within an hour. Run `setup-app` again. |
| A browser step was not finished | The skill re-checks GitHub and asks again. It never assumes it worked. |
