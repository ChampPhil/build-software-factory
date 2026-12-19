# Self-Improvement

The factory writes down what it does and what people correct. Every second day it reads the new corrections and failures and turns the ones that repeat into guardrails. It never rewrites its own settings by itself. A person approves that.

There are two parts: recording, which is always on, and hardening, which runs on a schedule.

## Part 1: What gets recorded

| What | Where it is kept |
| --- | --- |
| Every run: its steps, checks, cost and result | `runs/<run-id>.json` on the data ref (`refs/factory/data`) |
| What the agents did, step by step (including thinking summaries) | The run's trajectory files on the media ref (`refs/factory/media`) |
| Proof the agents saved (screenshots, transcripts, recordings) | The media ref |
| Review feedback on a factory pull request | `hooks/said.json`, and `feedback/<work-item>.json` for the rebuild |
| Corrections said to a coding agent on a developer's own computer | `hooks/said.json`, redacted, only if that developer said yes to learning from past sessions at setup or turned the local hook on |

Thinking summaries are asked for from Claude Code with its own `--thinking-display summarized` option, and the factory's local model server also asks for them when a request does not. On a public repository they are left out of the record unless `data.sessions` is `always`. The same setting decides whether the builder's session is saved at all (`never` saves nothing) and whether a public repository's saved session is encrypted (`auto`).

### Corrections from review

When a trusted person (owner, member or collaborator) requests changes on a factory pull request, the factory:

1. Saves their words in `hooks/said.json` for the next hardening pass.
2. Starts a rebuild of that pull request in the same session, with the feedback.

A request has at most `limits.max_revisions` rebuilds (default 3). After that, a person takes over.

### Corrections from local sessions

There are two separate choices, both asked at the start of setup.

**Past sessions, once.** `bsf learn-from-past` reads up to 400 of the developer's past agent sessions for this checkout with memex (a pinned release, checked by its hash, downloaded by the command itself), keeps only the messages that read as a correction, redacts them, adds them to `hooks/said.json` in one commit, and prints them. Setup turns the ones that generalize into guardrails before any work starts. It refuses a public repository unless you pass `--allow-public`.

**From now on.** `bsf local-hook --install` adds a git `post-commit` hook on the developer's computer. After each commit it runs `bsf local-hook --sync` in the background. That reads only what was said since the hook was turned on (never the sessions before it, which are the other choice), keeps the corrections, redacts them and adds them to `hooks/said.json` in one commit.

- It is opt-in, per repository and per person. The choice is kept in `~/.config/bsf/local-hook.json`.
- It refuses a public repository unless you pass `--allow-public`.
- `--with-checks` also adds a `pre-push` hook that runs `bsf check-local`.
- Every message is also saved as typed in a private file on that computer (`~/.cache/bsf/said/`). That file is never sent anywhere. `bsf local-hook --forget --repo OWNER/NAME` deletes it. `bsf local-hook --sent` lists what has been sent.
- `bsf local-hook --uninstall` removes the hooks and the consent.
- Nothing a hook records starts a run or a pull request by itself.

## Part 2: Hardening

Hardening is the scheduled job `harden` in `factory-schedule.yml` (`bsf schedule --job harden`). It runs every second day. Each time it:

1. Skips if a hardening run is already queued or running.
2. Collects the corrections in `hooks/said.json` that no earlier pass has used, and up to 5 failed or blocked runs since the last pass.
3. Skips if there is nothing new.
4. Otherwise opens one hardening work item, "Scheduled hardening guardrail pass", with up to the last 15 corrections and the failed runs in its text.
5. Marks those corrections as used, so the next pass does not read them again.

The hardening agent turns the lessons that generalize into guardrails in `.factory/guardrails/guardrails.yaml`, as a pull request. A person reviews and merges it, unless you turned on auto-merge for hardening.

You can also ask for hardening yourself: tell the Chief of Staff what you want prevented, or label an issue `factory:harden`.

## Changing the factory itself

Changes to the factory's settings and policy come from a person. They use the dashboard's settings, or they ask the Chief of Staff. The Chief of Staff proposes the edit, and the edit opens a pull request in the `definition` pipeline. It can also propose edits to the prompts, the sandbox recipe and the guardrails. That pipeline's auto-merge starts off.

Only three scheduled jobs write to the factory's own files. Hardening changes guardrails. The daily sandbox check starts a repair run that fixes the sandbox recipe when it will not start. The daily upgrade replaces the factory's own files with exactly what a release ships.

## What is not there

Earlier versions graded every run with scoring rubrics, wrote review reports and ran a `/practice` comment. None of that is in the code now. Settings from those versions (`hardening_review_hours`, `human_prs`, `triggers`) are still accepted in `factory.yaml` so old files load, and nothing reads them.
