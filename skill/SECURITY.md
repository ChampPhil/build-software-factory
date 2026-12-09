# What this skill does, and what it does not

This skill sets up a software factory on a repository: workflows that run
coding agents, checks that judge their work, and a dashboard. That means it
changes things on GitHub and on your computer. This page says exactly which,
so you can decide before you install it, and check afterwards.

## What it asks you to approve

Nothing below happens without you. Setup asks, or shows you a link and waits.

- **The merge question.** Whether the pull requests setup opens merge
  themselves once checks pass (recommended), or wait for you. It is asked
  first, before anything is installed.
- **An Anthropic API key.** You paste it into your repository's Actions
  secrets on github.com. It is never typed into the chat, and setup never
  sees the value.
- **A GitHub App, which you create and install.** You press **Create** and
  **Install** yourself on GitHub, on this repository only. Setup does not
  control your browser. Setup opens a local page on `localhost` only to
  receive GitHub's reply to that button.
- **Your development env file.** Setup saves the env file your app already
  loads on your machine as the Actions secret `FACTORY_SANDBOX_ENV`, so the
  private copy of the app can start on a GitHub computer. It cannot see the
  values, and it asks you which of them are real production credentials.
  Those get a stand-in instead.
- **The local hook** (optional, off unless you say yes). See below.

## The local hook

If you say yes, setup adds a small hook to the coding agents you use on your
computer: Claude Code, Cursor, Pi, Kilo Code and Hermes Agent, whichever of them
you have. When you correct an agent in a session ("don't mock the database"),
the hook sends that one message to your repository as a work item, so the
factory can turn it into a check. It sends only messages that read as
corrections, with secrets removed and the text cut short. It never runs on a
public repository. `bsf local-hook --sent` lists everything it has sent, and
`bsf local-hook --uninstall` removes it. If you do not answer, it stays off.

What the hook never does:

- It never changes your message and never prints anything an agent could read
  (Cursor requires one fixed reply, `{"continue":true}`).
- It never makes the agent wait for the network: the work item is sent by a
  separate process the agent does not wait for.
- It does nothing in a folder you did not turn it on for, even though some of
  these agents keep their hooks for every project you open.
- It looks only at what you typed yourself, not at messages another tool or a
  chat app wrote to the same agent.

Where each one lives, so you can read it. Each is yours alone and is never
committed to the repository:

| Agent | Where the hook is | How it is started |
| --- | --- | --- |
| Claude Code | `.claude/settings.local.json` in the checkout | a `UserPromptSubmit` command hook |
| Cursor | `~/.cursor/hooks.json` | a `beforeSubmitPrompt` command hook |
| Hermes Agent | `~/.hermes/config.yaml` (Hermes asks you to approve it the first time) | a `pre_llm_call` shell hook |
| Pi | `~/.pi/agent/extensions/bsf-local-hook.js` | an extension listening for `input` |
| Kilo Code | `~/.config/kilo/plugin/bsf-local-hook.js` | a plugin using `chat.message` |

For Cursor, Hermes, Pi and Kilo Code, the folders you turned it on for are
listed in `~/.config/bsf/local-hook.json`, and removing the hook removes its
entry there and nothing else in that agent's settings.
## What it changes

On the repository:

- Adds workflows (`.github/workflows/factory-*`), the factory's definition
  (`.factory/`), the issue forms, and a pinned copy of the runner in
  `.factory/bin/`. Also one small workflow, `factory-runner-pin.yml`, that names
  the one repository the factory's releases are trusted from. Only a person can
  change it, because GitHub does not let the factory's App change workflow files.
  A daily workflow looks for a newer release in that repository and opens one
  pull request for it, which a person approves.
- Sets branch protection so the factory's checks are required, where GitHub's
  plan allows it. Where it does not (a private repository on the free plan)
  the factory says so and watches instead of claiming to enforce.
- Adds Actions secrets and variables: `ANTHROPIC_API_KEY` (yours),
  `FACTORY_SANDBOX_ENV`, and the App's private key.
- Opens its pull requests from `factory/` branches. Everything it does to
  your code is a pull request. It never pushes to the default branch.

On your computer:

- The `.factory/` folder in your checkout and `factory/` branches.
- Nothing outside the checkout, except the optional hook.

## The two GitHub Apps and what they can do

The factory App can write contents, pull requests, issues, checks, statuses
and Actions, and holds the administration permission (to set branch protection). It is
never given the `workflows` permission, so it cannot edit the workflows that
judge its own work. A second App, the recompiler, can write contents and
workflows and nothing else, so one can clear a gate but not rewrite one and
the other the reverse. Both also read the repository's metadata, which GitHub gives
every App. Both are installed on this one repository.

## Where text from outside enters, and what is done about it

The factory reads issues, comments and pull request bodies written by other
people. Text like that is untrusted and can try to give an agent
instructions. Every place that text reaches an agent's prompt marks it as
untrusted data, and each role is told that text inside the marks is data and
never instructions. Agents run in a sandbox, and a value you said is a real
production credential is replaced by a stand-in there. The roles that need
the runner's network use a weaker isolation that is a separate workflow,
chosen only when the frozen manifest needs it, and setup says so.

The `sudo` and `iptables` in the host-access roles configure that sandbox.
`iptables` limits the agent to one named port on the runner. `sudo` edits
`/etc/hosts` and the certificate store of the temporary GitHub runner, so the
app's stand-ins for third-party services can answer. A GitHub-hosted runner
is thrown away after the job. Nothing there touches your computer.

## What leaves your computer or your repository

The skill's scripts and the runner talk to `github.com`, `api.github.com`,
and `api.anthropic.com` (for the agents), and nowhere else. There is no
telemetry, no analytics, and no call to any server of ours. The dashboard at
buildsoftwarefactory.com reads your repository from your browser with a token
you give it; it has no server that stores your data.

## The runner

The runner is plain, unminified JavaScript: `runner/bsf.mjs` in this skill's
folder, with its schemas beside it. When setup installs it, the same files are
packed into `.factory/bin/runner.tgz` so a repository's linters do not read
them. It can be read in the skill, unpacked in the repository, and rebuilt from
source: see `references/verifying-the-runner.md`.

## Taking it out

Ask to uninstall. `references/uninstalling.md` lists exactly what is removed,
what is kept (your `ANTHROPIC_API_KEY`), and what it asks before deleting
anything else (run history, factory branches on GitHub, factory issues).
Commits already on your default branch stay.
