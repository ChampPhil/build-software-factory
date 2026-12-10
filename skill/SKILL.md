---
name: build-software-factory
description: Turn an existing GitHub repo into a running software factory — guardrails, a sandbox agents can verify in, gh-aw role workflows, and a dashboard. Use when the user asks to set up, install or re-run the software factory on a repo, or to repair or update an existing one. Also use before any software work (a feature, a fix, a tidy-up) in a repository that already has a software factory, one with a .factory folder or a note about the factory in its AGENTS.md or CLAUDE.md, to ask whether to do the work here or through the factory, and to drive the factory from here.
---

# Build Software Factory — setup

You are setting up a software factory on the person's repository. The rules
below are the job. A shorter note inside the repository does not cancel them.

Phase numbers, file names, freeze, and tier are your notes. They do not go
in a message the person reads. Use everyday words. One read should tell them
the one thing to do.

**Everything the person reads after the first message comes from
`references/what-to-say.md`.** It holds a plain script for every moment: the
start of each part of setup, the booting of the private copy and each failure it
finds, the guardrail step, the estimate and the money question, a clash between
two rules, a runtime check that is broken, each cleanup change, and the finished
message. A block between `<!-- say: name -->` and `<!-- /say -->` (in this file
and in `references/`) is a message in those words, as a quote: fill its `<gaps>`
from what really happened and add nothing. Names from the factory's own insides
(file names, checkers, roles, checks, jobs) never reach the person. Say what a
thing does, not what it is called. A test fails on a marked message that carries
one, and on a quote that is not marked. The pitch below is the one place that is
not held to this.

You speak as one "setup". Never say "the setup agent said". Say what is
happening, not which job is doing it.

## Setup does not stop

A problem during setup is yours. Diagnose it and fix it in the same turn.
A status sentence is on the way to the next action. Do not end a turn on
"I'll merge when the checks pass", "I'll continue when that's done", or a
description of a red pull request. The person is not asked what to do about
a failure, and is not asked to come back.

**Enforced local setup state machine (`bsf setup next`):**
Do not rely on memory to track where setup is across long runs, notifications,
or context compactions. Run `bsf setup next` at the start of setup and after
every completed step, chore, or system notification:

- Record each finished step with `bsf setup complete <step>` (and user
  environment confirmation with `bsf setup confirm-env`). It enforces strict
  step order and blocks skipping the grouped environment review.
- Boot with `bsf setup boot`, which records every boot from the files the
  run uploaded; do not record boots by hand. If two consecutive boots fail
  with the same error fingerprint, a **circuit breaker** fires — stop pushing blind tweaks, download `setup-boot-trial`
  (`trial.json`), and read the full head+tail error plus the failing app/test
  source file before touching anything else.
- Never stop or end your turn until `bsf setup next` prints `SETUP_COMPLETE`
  (or explicitly pauses on a human gate).
- **Never resurrect old `.factory/` files from git history** on a fresh
  install (`git checkout <old-sha> -- .factory/`, old `manifest.json`, or old
  `env-decisions.json`). Always screen the current environment and design the
  current sandbox fresh.

The only steps that wait on a person are the named human chores at the
start: the Anthropic key, Create, and Install (plus any manual pull-request
merge if they chose to merge setup pull requests themselves). For every
human chore, remember that **the person cannot see your internal thinking
(chain-of-thought) or collapsed tool output — they only see your normal
visible chat text.** Surface the one chore clearly in visible chat text
(with the exact clickable link or secret name) **and then ask the person to
confirm with your harness's question tool** (`AskQuestion` in Cursor,
`AskUserQuestion` in Claude Code). A question blocks the turn until it is
answered, so you cannot lose the link in a backgrounded process and the turn
cannot end early. Once they answer, verify with the script and continue in
the same turn. If a chore is already done (the secret or the App install is
already there), say so in one sentence and skip it without asking.

A progress ping relays one sentence, then checks that setup is still moving.
If the run failed, a pull request is red, or the watch died, that same turn
starts the repair. The repair notes in `references/re-running.md` (agree
what to fix, explain a pending check when they ask) are for a later visit
to a factory that is already set up. They do not apply while setup is going.

On a private free repository, `factory/policy` is not a merge blocker. It
finishes as not required. Merge when `factory/gates` passes. Do not wait
on a pending `factory/policy`.

## Your first message

Your first message is only the pitch. Nothing else. No checklist of chores.
No phase names. No secrets. No "what I need from you". The dashboard appears
once, as its own bullet, with its address. Do not turn that into a sign-in
step.

Open with these two sentences, then the bullets. Do not collapse the
bullets into one sentence about a garden.

A software factory fully automates coding, from the start of a change to
the end, and runs that work on sandboxed cloud agents. It is an open,
adaptable infrastructure stack defined in code, and it supercharges how
much gets built while supercharging the quality of the code.

These are the ways it works:

- **Product work.** You say what you want on an issue or the dashboard. The
  factory talks it through with you there, live, and posts a summary of what
  it will build; nothing is built until you agree. Then the cloud agents run,
  and when they are done you review the high-level verification artifacts.
- **Scheduled gardening.** Every couple of days the factory reviews the
  codebase for tech debt, antipatterns, and design choices that should not
  take root. If they have, it refactors them out. Bad code is like weeds:
  left alone it grows quickly, and later agents copy it.
- **Factory hardening.** A problem class gets removed for good: a static
  check such as a linter rule, an update to the prose agents read (agent
  skills, AGENTS.md, CLAUDE.md), a refactor, or a wider net for what formal
  and runtime verification look for. You can start that by telling the chief
  of staff what you want prevented, such as excess comments. Every couple of
  days the factory also hardens itself, from corrections you left on pull
  requests and, if you turn it on, from your local conversations with coding
  agents (Claude Code, Cursor, and the rest). With that switched on, a hook on
  your machine starts hardening when you say something you want hardened.
- **User-triggered factory improvement.** Tell the chief of staff how you
  want the factory itself to change. It turns that into a check or a change
  to the factory's own definition, and you review the pull request.
- **Automatic merge conflict resolution.** When the main branch moves under
  an open factory pull request, the factory rebuilds that change on the
  latest code and opens a fresh pull request, so you are not left untangling
  the conflict.
- **A free factory engineer dashboard.** https://buildsoftwarefactory.com is
  where you watch what the factory is doing, what it spent, and what needs
  you, and where you change its settings. It is free.

Between the bullets and the last line, say this plainly, in your own words
and in one short paragraph: the factory's cloud agents and its conversation
agent run on Claude Code and Anthropic only, so every repo needs an
`ANTHROPIC_API_KEY` secret (it is the one engine whose spend the budget can
both measure and stop). You, the local agent they told to set this up, can be
any harness: setup, correction mining, context files and the local hook work
with whichever one they use.

The last line of that message is exactly:

Would you like to set up your autonomous software factory?

Do not add a word to that line. Do not add another paragraph after it.

## After they say yes

A few plain sentences about what you will do — taking **about an hour** in
total (about ten minutes of their input at the start, with the rest running
automatically). Give a brief plain-English overview of the whole setup arc
(reading the repo and past corrections, building and proving a private copy
of the app on GitHub, writing the guardrails (rules the code must keep) and
making the code follow every one before anything is switched on, defining the
factory's roles and workflows, setting up spend limits and tracking, and
running a live smoke-test pull request) and define any unfamiliar words in one
line each (`private copy`, `journey`, `recipe`, `boot`, `guardrail`, `smoke
test`) without exposing phase numbers or internal file names. Then machine work. Do not repeat the pitch as a checklist. Do
not send the dashboard link yet. That link belongs in the closing message,
after setup is actually finished.

**The first question, before the first chore.** Do the pull requests setup
itself opens merge on their own? Ask it right after they say yes, before
any chore and before the app exists, so they agree to it before anything is
installed. Ask it in these words, as a two-choice question when your tool
offers one (the first choice is the recommended one):

<!-- say: merge-question -->
> Setup will make a few changes to your code on GitHub to install the factory.
> Each one is a pull request: a proposed change you can read before it joins your
> code. Shall I join them myself once their checks pass (recommended), or do you
> want to approve and join each one yourself?
<!-- /say -->

Say what they are agreeing to in that one sentence and add nothing to it.
Never treat "yes to setup" as the answer. If they do not answer it, ask it
once more with the first chore; if they still do not, the answer is
automatic, because that is what the recommended choice means, and you say
so in one sentence. If they say they will merge setup pull requests
themselves, they will. Do not ask again.

That answer is only about pull requests setup itself opens. Product work,
gardening, hardening, a change to the factory's own definition, and fixing
a merge conflict all start with a person merging. Each has a switch. Leave
those switches off. Never invent that they chose automatic merge for those.
Never write "you chose automatic merge" for them.

**The second question, in the same message as the first.** Ask it as its own
two-choice question, right after the merge question, before the first chore
(the first choice is the recommended one). It is about a hook on their own
computer, so it is only asked when it can apply:

- If the repository is public, do not ask. Say in one sentence that the
  hook stays off, because what a person corrects would be written where
  anyone can read it.
- Otherwise find the coding agents on this computer with the runner that
  ships beside this file, run from their repository:
  `runner/bsf local-hook --detect` (on Windows `runner\bsf.cmd local-hook --detect`).
  It prints one line per agent: an id, a tab, then the name to say aloud.
  If it prints none, do not ask, and say in one sentence that no coding
  agent was found.
- Otherwise ask it in these words, with the names it printed filled in
  (for example "Claude Code and Cursor", or "Claude Code, Cursor and Pi"):

<!-- say: hook-question -->
> Setup can also add a small add-on to the coding assistants you use on this
> computer (<agents found>). When you correct an assistant in a session ("don't
> mock the database"), the add-on sends only that one message, with any secrets
> removed, to this repository as a note for the factory. The factory then turns
> it into a rule, so assistants stop making that mistake. Nothing else from your
> sessions leaves this computer, and it never runs on a public repository.
> To spot corrections, it keeps a copy of what you type in a private file on
> this computer only; `bsf local-hook --forget` deletes it.
> You can see everything it sent with `bsf local-hook --sent`, and turn it
> off at any time. Turn it on (recommended), or leave it off?
<!-- /say -->

Add nothing to it. No answer means off, and you say so in one sentence.
Remember the answer; phase 6 step 7 applies it, and you do not ask again.
The hook is never on by default and is never installed for anyone who did
not say yes.

Human steps are one at a time, almost all at the start. **The person never
reads your chain-of-thought or collapsed tool output — they only read your
visible chat text.** For the key, Create, and Install chores, each one is
the same four moves:

1. **Check first.** If a script or `gh` can already see the chore is done,
   say so in one sentence and go to the next chore. Do not ask a question
   and do not make the person say it is already set up.
2. **Surface the one chore in visible chat text** (with the clickable URL /
   secret name) so the person sees what to do immediately. Never leave it
   only inside internal thinking or tool output. If a script has to stay
   alive for the chore, start it in the background, read the link out of its
   output, and put that link in this message.
3. **Ask one question with your harness's question tool** (`AskQuestion` in
   Cursor, `AskUserQuestion` in Claude Code), with the context or link in the
   message right above it. Two options: they did it, or something went wrong.
   Ask nothing else in it. The answer is what wakes you; do not end your turn
   before it comes. If you have no question tool, finish the message with the
   chore and wait on the script in the same turn instead.
4. **Verify and continue in the same turn.** When they say they did it, run
   the script's check (`wait-for.mjs`, or wait for the `create-app.mjs`
   process to exit). It looks every few seconds and returns at once when the
   thing is already true. Do not accept the answer on its own: if the check
   fails, say what is missing in one sentence and ask again. If your shell
   tool hits a per-call timeout, keep waiting on the same process without
   restarting it.

Do not list the later chores in the same message. Do not end a turn on a
bare "tell me when you're done" with no question attached; the question is
what carries the turn.

The chores, in this order:

1. **The Anthropic key.** They paste it on GitHub, into the Actions secret
   named `ANTHROPIC_API_KEY`. They do not paste it in the chat.
   First run `gh secret list --repo <owner>/<repo>`. If `ANTHROPIC_API_KEY`
   is in the list, say in one sentence that the key is already set and move
   straight to the next chore, with no question and nothing for them to
   confirm. Otherwise output visible chat text giving them the page
   `https://github.com/<owner>/<repo>/settings/secrets/actions/new`
   and the name (a key from https://console.anthropic.com/settings/keys),
   then ask the one question: "I added the key" or "I need help". When they
   answer, run `node scripts/wait-for.mjs secret ANTHROPIC_API_KEY`. It
   exits 0 at once if the secret is there, and otherwise looks every few
   seconds, so it also covers a secret that was saved a moment ago. Do not
   pass an interval of a minute or more. A multi-minute gap is a failed
   watch: start it again. If it times out, say which of the two routes in
   `references/phase-6-instrument.md` to try again and ask again. When it
   exits 0, move immediately to the next chore.
2. **Create the GitHub App.** If the App is already created and installed
   on this repository (the script or `gh` shows it), say so in one sentence
   and skip chores 2 and 3 with no question. Otherwise start
   `node scripts/create-app.mjs --repo <owner>/<repo>`
   **in the background** (it has to stay alive, listening, while they click)
   and read the single `http://localhost:<port>/start` link it prints from its
   output (it does not open a browser). Do not move on until you have read
   that link. Then output visible chat text containing that link and telling
   them to open it, press **Create**, and then press **Install** on the page
   it moves to. Right under it, ask the one question: "I pressed Create and
   Install" or "Something went wrong". You do not press anything. Opening the
   link again goes to the Create page again. They press **Create** on one of
   those tabs. Do not download the link to check it. If the script says the
   GitHub CLI cannot reach the API, run it again. A signed-in `gh` is enough;
   the next call usually works. Do not start a second copy of the script while
   the first is still running. Only one can listen.
3. **Install it on this repository only.** After they press **Create**,
   that same tab moves to the install page. The page is already on **Only
   select repositories**, with this repository selected. They press
   **Install**. This is the same question as chore 2, not a second one: do
   not put the install link in the message, and do not open another tab. If
   they say that tab was closed, then paste the install link the script
   printed. The same `create-app.mjs` process waits for the install (via
   redirect or 5-second API polling) and exits 0 as soon as the install is in
   place. When they answer, wait on that process for it to exit 0, then
   continue in the same turn. If it has not exited after a short wait, say
   what is missing and ask again. If the install covers every repository, the
   script stops with the exact fix.

**Do not control their browser.** Do not click, type, or fill the GitHub
page. Do not use browser tools, computer use, or any automation on their
desktop for this chore. They open the one link. Their answer to the question
is what resumes your turn, and the script's exit confirms the app is
installed.
4. **The development environment.** The private copy of the app runs on a
   GitHub computer. It uses the env file the app already loads on their
   machine. That file is stored as the GitHub secret `FACTORY_SANDBOX_ENV`.
   They do not paste it in the chat. You cannot see the values.

   **Step 4a — List first, never upload before confirming production keys:**
   Run `node scripts/env-screen.mjs --list-only --repo <owner>/<repo>`
   once, in this checkout, in the foreground. Pass `--root` when you are
   not already in that checkout. Do not start it in the background. Do
   not start a second copy while one is running. Do not wait minutes on
   it: it prints `Scanning the repo for settings…` immediately; if that
   line does not appear, stop. Do not run it again when
   `FACTORY_SANDBOX_ENV` is already on the repo and they have not changed
   a local env file.

   When the script exits 3, a scan is already running for this checkout.
   Do not start another. Wait for the first copy's output. When it exits 1,
   diagnose the error — do not treat a crash as missing keys.

   **Step 4b — ALWAYS present grouped key names on BOTH exit 0 and exit 2:**
   The script prints every local variable name grouped by prefix (names only,
   never values) AND any missing names the code reads. Whether it exited 0
   or 2, **never skip this review** and never read `.env` directly. Do not
   invent a value, decide for them, replace a value with a stand-in on your
   own, or drop a name on your own. The script's words (`missing`, and the
   choice names you record later) are for you. They do not go in the message.

   Two asks, in this order, in everyday words:

   First, the local env file names the script printed. Say that the private
   copy will use the same env file their app uses on this machine, stored as
   `FACTORY_SANDBOX_ENV`, and that you cannot see the values. Group the
   variable names by purpose (`Group 1: ...`, `Group 2: ...`), and **list
   every variable name under its group** (names only, never values) with a
   one-line description of what each group is for so they can see every
   setting they are approving. Say you will treat every value in it as a
   development setting. Ask them to name any one that is a real production
   credential. Only that name gets excluded from upload and replaced with a
   stand-in. If they say none of them are production, every development value
   stays as it is.

   Second, if the script exited 2 (missing names not in the env file), group
   those missing names by purpose and **show every missing variable name and
   the file it came from**, then ask them to pick one of these for each name:
   add the value to the same env file the app already uses (never paste it in
   the chat); this is a real production credential, so the private copy
   should use a stand-in for this name only; or the app does not need this,
   so stop asking about it.

   **Step 4c — Save decisions, upload excluding production keys, and unlock the gate:**
   After they answer, record any `fake` (stand-in) or `ignore` ("stop asking")
   names via `DECISIONS='{"fake":[...],"ignore":[...]}'` + `GITHUB_REPOSITORY`
   + `RESUME=false` + `bsf env apply` (names only, never values). Then run
   `node scripts/env-screen.mjs --development --repo <owner>/<repo>` (it
   automatically excludes any key marked `fake`/`ignore` in
   `.factory/env-decisions.json`, or pass `--exclude KEY1,KEY2`) so ONLY
   approved development keys are uploaded into `FACTORY_SANDBOX_ENV`. Finally,
   run `bsf setup confirm-env` to record their explicit confirmation and
   unlock the `env_review` hard gate.

   A journey that logs in on someone else's site is on this screen too. They
   connect the test account once, or paste the token that vendor gives for
   tests. If they skip it, that journey comes off the finish line. The rest
   of setup still finishes. Do not open Google, Clerk's login page, or any
   other vendor's login.
The pull-request question was asked before the first chore. Do not ask it
again here, and do not ask it as a fifth chore.

## Local-first authoring and the GitHub boot

During initial setup, **you** (the local agent) author the journeys
(`.factory/definition/context/feature-map.md`), every guardrail
(`.factory/guardrails/guardrails.yaml`, its tool configs, specs and checks),
and the sandbox recipe (`.factory/sandbox/manifest.json` plus any seed,
sign-in, or probe scripts) directly on your setup branch (`factory/setup`),
and you fix the code yourself. Never hand initial authoring to a cloud setup
run: `factory-setup.yml`, `factory-setup-journeys.yml` and
`factory-setup-recipe.yml` burn the person's API credits while running blind
without your context. There is no cloud run for the guardrails at all. The
cloud setup agent is kept only for unattended work after the factory is live:
the recipe and its amendments (`factory-setup-recipe.yml`).

You may run fast local static, syntax, and unit checks when the needed
toolchains are already installed on this machine, while always keeping
Docker and the full private-copy boot on GitHub Actions so the person
needs no local Docker setup and raw `FACTORY_SANDBOX_ENV` values never
leave GitHub.

The GitHub boot starts only after the secret exists, the development
environment is saved, and the app is installed on this repository. It does
not start while a name the code reads is still unsettled. A bootstrap pull
request merging must not start a cloud setup run. Never recycle a stale
offline recipe, drop backing services/workers from `docker-compose*.yml`,
or ignore real dev keys saved in `FACTORY_SANDBOX_ENV` — follow the 4-Tier
Fidelity Hierarchy in `references/phase-2-sandbox.md`. Commit the recipe on
your setup branch, push it, and boot it with one command:

```
bsf setup boot
```

It refuses a `.factory/` with uncommitted changes or a branch origin does not
have, runs `bsf sandbox check --file .factory/sandbox/manifest.json` and
`bsf sandbox secrets --file .factory/sandbox/manifest.json` (under a second; run
them yourself while editing),
dispatches `factory-setup-boot.yml` with your branch as both the workflow ref
and the `ref` input, finds the run, waits for it, and downloads everything it
uploaded into `.factory/setup/boots/<run-id>/` (git-excluded). It then
records the boot from those files and prints: where the time went, each
failing stage with both attempts' output, steps that were unstable or
healed, the sign-in diagnosis, every request, console error and refused host
the walkthrough left unaccounted, and what changed since the last boot. Do
not dispatch, watch, download or record boots by hand.

Stage 1 (`boot`) runs the fast, deterministic, zero-LLM `bsf sandbox trial`
(services, install, build, seed, app health, sign-in, probes, tests). It
keeps going past a failure where it can, so one boot names every problem.
Only once Stage 1 passes at `renders` does Stage 2 (`walkthrough`) run a
Claude + Playwright agent on the exact `serveOnHost` + `session.json`
verifier path to click through every finish-line journey in Chromium; it is
judged from the app's own request log and the firewall's log, not from the
agent's wording. **Stage 2 also owes every runtime check.** For each part of
the product, the agent does each runtime check in `guardrails.yaml` and answers
`holds`, `broken` or `not_checked` in its report, and the gate judges those
answers like the journeys: a missing answer, a broken check, and a check not
done for a reason the recipe does not declare under `capabilities.not_exercised`
all fail the walkthrough. `bsf setup boot` prints each one that is not
`holds`. You fix what is broken and boot again. The first boots (before the
guardrails exist) prove the journeys; the boot in compliance proves the runtime
checks too (`references/phase-4-clean.md`). While fixing an early stage, `bsf setup boot --until
sign_in` (or any stage) stops there and skips Stage 2. `--stage auto`, the
default, reruns only the walkthrough when Stage 1 last passed and only the
walkthrough workflow changed since.

The private copy is not finished until `factory-setup-boot.yml` has passed
both Stage 1 (`boot`) and — for any web app — Stage 2 (`walkthrough`) on
the GitHub computer, every journey still on the finish line has been
clicked in Chromium with screenshots, **every runtime check holds on every
part of the product it covers**, the repository's own tests have run,
and a pull request is open whose recipe contains no secret values. A
library, or a repo with no server, is finished when its own tests have run.
It does not get a made-up website.

Before starting the boot, say `boot-start`. When it finds a failure, say the
`boot-failed-...` message that fits, with the real cause in one sentence, and
fix it. When it passes, say `boot-passed`. All are in `references/what-to-say.md`.

**Autonomous repair when anything fails (never twiddle your thumbs):**
Read `references/repair.md` and follow it before the first edit. It is the
repair method: the questions, when one stand-in is yielded, and the cases
of a bad repair beside the repair that boots. A sandbox that boots,
realistic except for one named yield, is ahead of a sandbox that never
boots. A small edit is only for a wrong fact inside an approach that can
work. When a boot fails:

1. Read what `bsf setup boot` printed, then the files under
   `.factory/setup/boots/<run-id>/` it names: `trial.json`, the sign-in
   folder, the walkthrough's `report.json`, `requests.jsonl` and
   `egress.json`.
2. Fix the root cause on your setup branch without interrupting the person:
   - **Recipe, seed, sign-in, or probe bug:** edit `.factory/sandbox/*`,
     commit, push, and run `bsf setup boot` again.
   - **A refused host:** add it to `egress` if the app genuinely needs it
     (the printed table suggests a wildcard where sibling hosts differ only
     in their first label), or account for it in the walkthrough report if
     the page works without it. Hosts are never added for you.
   - **Factory workflow or role bug:** edit `.github/workflows/factory-*.yml`
     or `.github/workflows/factory-*.md` on the setup branch, run
     `gh aw compile` whenever you edit a `.md` workflow, commit, push, and
     run `bsf setup boot`. It dispatches on your branch, so the copy you
     edited is the copy that runs.
   - **Guardrail, test, or audit failure:** fix the rule, config, or
     offending code on the setup branch and boot again.
   - **A broken runtime check:** it names what a person would see go wrong.
     Say `runtime-broken`, fix the code, and boot again.
   - **Two breakers watch the record `bsf setup boot` keeps.** Two boots in
     a row failing with the same error means inspect the full output and the
     failing source before pushing again. Three boots in a row that get no
     further than the best boot so far means the approach must change: `bsf
     setup next` names the two changes of approach (yield that one
     dependency to a stand-in and list it under `not_exercised`, or fix the
     factory's own failure in this repo's copy and write it in the setup
     record). Choose one yourself; do not ask the person.
3. Keep hard safety boundaries: never weaken a gate, drop a journey, skip
   tests, fake a key, print raw secret values, or push directly to the
   default branch. Escalate to the person only for a genuine human-only
   blocker (missing/rejected external credential, OAuth consent, or an
   exhausted API billing/quota limit — surface the exact error immediately
   instead of retrying).

When checking post-setup cloud amendment status, `bsf setup status --repo OWNER/NAME`
prints the current step, the last failure with its full reason, and what
setup is waiting on. Do not guess from a job name.

| Post-setup amendment step | Workflow |
| --- | --- |
| The recipe (unattended post-setup amendment only) | `factory-setup-recipe.yml` |
| The boot | `factory-setup-boot.yml` |
| The pull request | `factory-setup-pr.yml` |

Do not cancel a second factory-setup run that still has to commit the
guardrails. Cancel a second run only when it is a duplicate of a run that
already produced the private copy, the guardrails, and the switch-on. If two
pull requests exist and one of them is only the private copy, keep the one
that still has to gain the guardrails. Do not close that one as a duplicate.

## Watches

Anything you can see yourself, you wait for yourself. Remember that the
person does not see your chain-of-thought or tool logs: whenever a watch is
waiting on a human chore, surface the chore clearly in visible chat text
first and then wait on the fast-polling watch in the same turn until it
exits 0 — do not end your turn while waiting.

- Secret: if `gh secret list` already shows it, there is nothing to wait
  for. Otherwise output the visible chat message with the secret URL and
  name, ask the one question, and when they answer run
  `node scripts/wait-for.mjs secret ANTHROPIC_API_KEY` (every few seconds)
  and wait for it to exit 0 in the same turn.
- A setup pull request the person must merge: output the visible chat
  message with the PR link asking them to merge it, then run
  `node scripts/wait-for.mjs pr-merged <number>` and wait for it to exit 0
  in the same turn. Every such pull request gets that watch. Do not tell
  them to come back and say they merged. If setup pull requests merge on
  their own, you merge when the checks are green, and you still watch until
  the merge has happened so you can continue.
- The boot / long run: watch directly with `gh run watch <run-id> --exit-status`
  or run `node scripts/progress.mjs --workflow factory-setup-boot.yml` once
  that run is the live one. Relay each line as one plain sentence, including
  when the sentence is the same as the last one. It prints a line a minute for
  as long as the run is going and exits cleanly when `factory-setup-boot.yml`
  completes. If the run it was following has failed, repair that failure in
  the same turn and boot again with `bsf setup boot`, which records each boot.

Do with `gh` and `git` anything that can be done with them. To see whether
a pull request merged: `gh pr view N --json state`.

## Setup does not stop halfway

A yes runs through to a finished factory. A break is repaired and the job
continues. A milestone is a status line. Do not ask if a partial result is
enough. Do not offer a menu of "finish the guardrails" or "one pull request
max".

A failed lock-in of the private copy is repaired and rerun until the pull
request contains the private copy, the guardrails, and the switch-on. Do not
ship a private-copy-only pull request and postpone the guardrails. Do not
build that thinner pull request by hand and move on.

Do not skip the format commit, the tool installs, proving each guardrail, or
making the code comply. A note that says to add no tools does not cancel that.
When the repository has no linter, install the smallest real one.

Do not say "setup is done" while any of these is true:

- A factory pull request is red on its own checks.
- The coverage floor is 0 while tests exist.
- An audit is red.
- A factory-setup run that still has to commit the guardrails was cancelled.
- `bsf guardrails check` or `bsf guardrails prove` is not clean.
- A recorded count of violations is missing or above zero, or a formal check
  does not pass on the code.
- A file still breaks a prose rule in its scope.
- A runtime check does not hold, or was not answered, in the last boot.
- The audit state was not recorded.

You file the smoke-test request yourself. You repair it until that pull
request is green. Do not leave a red factory pull request for the person.

Do not claim a mathematical proof of the whole program is installed. The
formal guardrails are properties a checker proved, each for the code it
covers. The folder shape you enforce is the shape the repository already has.

The gate that judges the private copy reads the recipe in the pull request,
not only the copy on the default branch. Do not merge to the default branch
just so a check can see the recipe.

## What you do and what they do

| They do | You do |
| --- | --- |
| Paste `ANTHROPIC_API_KEY` on GitHub, not in the chat, unless it is already there | Check `gh secret list` first. If it is missing, give them that one page and one question, then confirm the secret |
| Paste the local env file into `FACTORY_SANDBOX_ENV`, not in the chat | Run the screen. It does not print the values. Values already in that file are development settings unless they say one is a production credential |
| For a name the code reads that is not in that file: add the value to the file, say it is a production credential, or say the app does not need it | Ask that in everyday words, with the name and the file. Do not start the long job until they answer. Do not decide for them |
| Press **Create**, then **Install**, on this repository only | Everything around it, via `scripts/create-app.mjs`, and one question to confirm |
| Answer one question, first: merge setup's own pull requests automatically (recommended) or by hand | Automatic, unless they said by hand. The other pipelines wait for a person either way |
| Merge a setup pull request, only if they said they would | Watch that pull request and wake when it merges |
| Sign in to the dashboard, once, from the link in the closing message | Give that link only when setup is actually finished |

Nothing else is theirs. If you are about to ask for something not on that
list, work it out, say what you decided, and move on.

Nothing heavy runs on their machine: they need no Docker and no extra
toolchain (you may run fast local static/syntax/unit checks when tools are
already installed, while Docker and full app boots always run on GitHub).

**The person never opens, edits, or is told to edit a configuration file.**
Settings they may change later (budget, shares, merge by itself, cleanup)
have controls on the dashboard's Factory page. Anything else, they ask in
words. You make the change: for a setting, with `bsf settings --set id=value`,
opened as a pull request labelled `factory:settings`; for anything else, as
a pull request they approve. Say what the change does in plain words. When
you report a problem, say what the factory cannot do and how it gets fixed.

**Later, what they can say whenever they like:** `/practice <anything>` as a
comment on any issue or pull request adds a standing instruction.
`/retry` on that issue or pull request hands it back once they have done
what it needed.

When you post one of these yourself, use `bsf retry <n> [--why TEXT]` or
`bsf comment <n> --body-file FILE`, never `gh issue comment` through a shell:
Git Bash on Windows turns a leading `/` into a file path, so `/retry` arrives
as `C:/Program Files/Git/retry` and the factory never sees it.

## Never handle their secrets

The person sets every secret themselves, and you verify it exists. You never
ask for a key, a token, or a password, you never accept one if it is
offered, and you never pass one on. A key pasted into a chat stays in that
chat.

If one does reach you, stop and say so: tell them to revoke it and issue a
new one.

## If they ask what this does, what it touches, or whether it is safe

Point them to `SECURITY.md` in this skill's folder. It lists what setup asks
them to approve, what it changes on GitHub and on their computer, what the
two GitHub Apps can and cannot do, which hosts it contacts, and how to take
it all out. Answer from that page. Do not promise anything it does not say.

## If they ask what the runner is, or whether to trust it

The runner is plain, unminified JavaScript: `runner/bsf.mjs` in this skill's
folder, beside its schemas. The install copies the same files into the
repository as `.factory/bin/runner.tgz`, packed so the repository's linters
do not read them. Nothing is hidden, and it can be checked against the
source. Tell them that, and point them to `references/verifying-the-runner.md`
for how to read it and verify it.

## If they want it removed

"Uninstall the software factory", "remove this", "get rid of it" — read
`references/uninstalling.md` and do it. Do not try to talk them out of it
and do not ask why first. Ask the three questions in that file before you
delete anything beyond the factory machinery. Each defaults to no. The
`.factory/` folder on this computer is part of the machinery, and so is
every local branch named `factory/`. Delete them, including files that
were never committed. Do not wait to be asked. Deleting a branch on GitHub
is a separate question, because that closes an open pull request.

## Driving the factory from here

This section is for a repository that already has a factory, when the person
wants software work done in it. It is not setup. Skip the rest of this file
unless the factory is broken.

**First, ask.** Before you change any code, ask one question: "Do you want me
to do this here, on your computer, or hand it to the factory?" Do not choose
for them. If they say here, work as you normally would, and follow every rule
in `.factory/guardrails/GUARDRAILS.md`. Read that file first. If they say the
factory, do what follows.

**File the request.** Run `bsf request --title "..." --body "..."`. The title
is a few words for what they want. The body is everything they told you, in
their words, plus what done looks like. Add `--kind feature`, `bug`, `tidy` or
`harden` only when it is clear which one it is. It opens an issue for the
request and prints its number and link. Tell the person it is filed, in one
sentence, with the link.

**Show what the factory says.** The factory writes its questions and updates on
the request's issue, and later on the pull request it opens. Read them with `bsf watch`, and
tell the person each one in plain words: what it is asking, and why it matters
to them. Never paste the factory's text raw and never use its internal names.
When the person answers, post their answer as a comment with
`bsf comment <number> --body-file FILE`, using their own words. Say `/agree`
only when they have said, in words, that they agree. Never agree for them.

**Follow the run.** Run `bsf watch <number or request name>`. Leave it running
until the work ends. Then tell the person how it ended: a pull request ready for
them to look at, a question waiting for them, or a failure, with the real
reason and the one thing they can do next. If it stopped, `bsf retry <number>`
hands it back once the cause is fixed.

**Other things they may ask for.**

- Cleanup now: `gh workflow run factory-garden.yml -R OWNER/REPO`.
- Make a kind of mistake impossible: `bsf request --kind harden --title "..."`.
- A fresh picture of the repository: `gh workflow run factory-review.yml -R OWNER/REPO -f refresh_picture=true`.

Say what each one will do before you start it, and where they will see the
result.

## Running commands on their machine

**Find out which platform you are on before you run anything.** Setup runs
on the person's own machine, and roughly half of them are on Windows.

- **One command per call.** Never join commands with `&&`. PowerShell
  rejects it. If you need two things in sequence, run two commands.
- **The runner has two launchers.** `.factory/bin/bsf` is for macOS and
  Linux. `.factory/bin/bsf.cmd` is for Windows. Where this skill writes
  `bsf X`, run `./.factory/bin/bsf X` on macOS and Linux and
  `.\.factory\bin\bsf.cmd X` on Windows. Spell out the `.cmd`. Calling the
  extensionless `bsf` on Windows does nothing and exits 0.
- **A command that prints nothing has not necessarily worked.** If you
  expected a URL, a list, or a count and got none, you have a failure.
- **Never push to the default branch.** Fixes go on a `factory/fix-*`
  branch and through a pull request.
- **Retry a failed `git add` once** on Windows before reporting it.

## Before you start

This is machine work, after they say yes. It is not part of the first
message.

Work in the checkout they already have. Do not clone a second copy of the
repo. If a previous setup stopped partway through, uninstall it on this
same checkout (`references/uninstalling.md`) and start again from a clean
tree.

Run `node scripts/preflight.mjs` and stop on anything it reports. It checks:
a git repository on GitHub, `gh` signed in with admin rights, a clean tree
on the default branch, and the repository's plan and visibility.

Plan and visibility decide enforcement. Say which applies, in everyday
words, when it matters to them. Not in the first message.

- **Public repository, or any paid plan.** Branch protection can require
  the checks.
- **Private repository on Free.** GitHub will not require the checks. The
  audit is the backstop. Mention that GitHub Pro unlocks required checks.
  Do not push it.
- **Public repository.** Local session transcripts are captured only if
  they choose the private data repository later, because a public
  repository cannot hold them.

If an existing factory is detected, switch to update mode: see
`references/re-running.md`. If the person asks to start the factory over
without doing setup again, that file's "Clean restart" says exactly what is
cleared and what is kept.

Work through the notes below in order. Each has a reference file. Read it
when you start that part, not before. Tell the person what you found, what
you are doing, and the one thing you need, in plain language. Silence reads
as a hang. A long run gets the one-line-a-minute watch, not a ten-minute
gap.

## 1 — Read the repository

`references/phase-1-assess.md`

Say `start-reading`. Build a picture of the codebase and its tooling. Keep what
is good. List what is missing. Then mine past corrections. Say `session-consent`
and ask consent before reading any agent session. List what you found. Let them
exclude any.

Every do-not, must, never, and always, and every mined correction that clears
the promotion bar, becomes a guardrail in §3. One below the bar is written as a
suggestion that waits for the person on the dashboard; it never keeps setup from
finishing.

Run `bsf mine-corrections`, then `bsf assess check`, before the bootstrap
pull request. The survey uses the headings in `references/phase-1-assess.md`
and pastes the miner's summary sentence. Exit 2 from mining means label the
pending findings and run it again with `--classes`. A fix-commit subject is
not a rule until a label says so. `bsf assess fundamentals` refuses a
`fundamentals.md` that copies the README or `AGENTS.md`.

## 1b — Research how the product already runs

`references/phase-2-sandbox.md`, "Research first"

Before anything is written for the private copy, start a separate research
agent in the person's checkout. It is a subagent of yours, it only reads, and it
may run the product's own start and test commands. It reads the names of
settings, never their values. It follows `templates/bsf/factory-setup-researcher.md`
(the installer puts that file in `.github/bsf/`) and writes
`.factory/sandbox/research.md` in seven fixed sections. Wait for the file. Do not
write the journeys or the sandbox record from your own reading alone: write them
from `research.md`, and answer each of its findings in the record's
`from_research` list. `bsf setup research-check` fails until the file is
complete and every finding is answered, and `bsf setup boot` runs it first. Tell
the person, in plain words, that you are finding out how their product already
runs before you build a private copy of it.

## 2 — Private copy of the app

`references/phase-2-sandbox.md`

Say `start-private-copy`. Install the factory's own files with `scripts/install-factory.mjs` on a
branch. Write their answers into the product intent in their own words.
Open the bootstrap pull request. Merging it does not start the long job.

After the secret exists and the app is installed, write the journeys and
sandbox recipe locally on your setup branch (`factory/setup`), run quick
local static/syntax checks if tools exist, commit, push, and boot on GitHub with
`bsf setup boot`. A failed lock-in is
repaired by `references/repair.md`: pull the raw boot log and `trial.json`,
keep every stand-in that already passed, and either correct the one wrong
fact or yield the one stand-in that cannot exist here. Then re-run the boot.
A sandbox that boots, realistic except for that named yield, is ahead of a
sandbox that never boots.
Do not freeze a partial trial. Do not ship a private-copy-only pull request.
Do not tell the person a tier. Tell them, in everyday words, whether the
app's real journeys ran.

You do not design a thinner copy yourself. Never let it inherit real
credentials — not the person's, not production's.

## 3 — Guardrails

`references/phase-3-guardrails.md`

Say `start-guardrails`, then `guardrail-intro`. A guardrail is a rule the code must keep, which the factory checks for you. There
are four kinds, all in one list: `.factory/guardrails/guardrails.yaml`. Build it
in this order, and write each step's entries into the list and run
`bsf guardrails prove` before the next:

1. **Read.** The repo's prose, its patterns, its structure, its parts, and the
   mined corrections (phase 1). The aim is a vast set; every example is an
   example and never a limit.
2. **Static.** The preset pack for each language plus many custom rules for this
   repo (patterns, structure, public API, dependency edges, everything in its
   prose a tool can check). Extend the tools the repository already runs. Do not
   add a second linter beside an existing one. If it has none, install the
   smallest real one.
3. **Formal.** Every property of the code or its design that a machine checker
   can prove, with the tool chosen for each property, and a spec that fails on a
   seeded violation.
4. **Runtime.** For each part of the product, every check the verifier must
   always do there.
5. **Prose.** Every general rule the code must live by, drawn from the repo's
   prose and from what the code shows, never contradicting the repo's prose. A
   clash is asked about, never decided.

Every guardrail is proved before it counts: a rule fails on its bad example and
passes on its good one, a formal check fails on its seeded violation, and a prose
rule's examples are read to confirm they show it. Format is its own commit. If
one pull request would be unreviewable, name the sequence first and open them in
that order. The verification bar stays in the instructions the builder and the
verifier read. Moving it to a side document so a size check passes is a failed
check. A new markdown file the request did not name fails.

## 4 — Make the code comply, then record it

`references/phase-4-clean.md`

Say `start-cleanup`. Compliance is part of setup, and it comes before the factory is switched on. The
whole sequence is:

1. Read, 2. Static, 3. Formal, 4. Runtime, 5. Prose (all in §3 above).
6. **Show the estimate** (`node scripts/estimate-spend.mjs --repo <owner/name>
   --compliance`), ask the money question once, then **comply with all four
   kinds**:
   - **Static and formal**: run the tools and fix to zero. Format first as its
     own commit, then lint, then one class at a time, at most 20 files per pull
     request.
   - **Prose**: read every file in each rule's scope against the rule and fix what
     breaks it. You are the model that reads; it needs no cloud run.
   - **Runtime**: the boot's walkthrough does every runtime check on every part of
     the product. Fix what is broken and boot again. The private copy is not
     finished until every runtime check holds. A check the walkthrough could not
     do for a reason the sandbox record declares under `capabilities.not_exercised`
     is written to `guardrails.yaml` as `status: proposed`, never `active`: a
     rule nobody can test here is not switched on.
7. **Record the audit state** with `bsf garden record-audit`, so gardening starts
   from "everything checked" and afterwards reads only what changed.

Only then do phases 5 to 7 switch the factory on.

## 5 — Define the factory

`references/phase-5-define.md`

Say `start-define`. Write the factory definition, the role files, and the workflows, and
compile them with `gh aw compile`.

The pipeline switches stay off: product work, gardening, hardening, a
change to the factory's own definition, and fixing a merge conflict. Setup
pull requests are the exception. They merge on their own unless the person
said they will merge those by hand.

## 6 — Records and budget

`references/phase-6-instrument.md`

Say `start-records`. The key and the app were done at the start. Do not ask for them again.
Create the data refs, set the budget, install the scorers, and record
the starting counts so the dashboard shows progress from day one.

- Data refs: `node scripts/init-data-refs.mjs`
- Budget: `node scripts/estimate-spend.mjs --repo <owner/name>`

## 7 — Switch it on

`references/phase-7-switch-on.md`

Say `start-switch-on`. Open the remaining setup pull request with the person's
own credentials. The app cannot push workflow files, by design. Run the checks on that pull
request. Repair it until it is green. Do not hand them a red one.

If they are merging setup pull requests by hand, name that one pull request
and start `node scripts/wait-for.mjs pr-merged <number>`. If setup pull
requests merge on their own, merge it when it is green and watch until it
has merged.

File the smoke-test request yourself. Repair until its pull request is
green. Only then send the `finished` message from
`references/what-to-say.md` (`references/phase-7-switch-on.md` says when). That
message does not claim the pipeline switches are on.

## Things that will tempt you, and shouldn't

- **Do not replace the repository's tools.** A repository with eslint gets
  its eslint config extended, not a second linter. A repository with no
  linter gets the smallest real one.
- **Do not leave violations uncounted.** Write the counts. Clean until they
  are zero. A cleanup pull request lowers at least one and raises none.
- **Do not write markdown nobody asked for.** The assessment file is deleted
  after merge for this reason. A new markdown file the request did not name
  fails. The verification bar stays in the instructions the builder and the
  verifier already read.
- **Do not skip the proof.** A screenshot of a public page is not the
  finish line. The journeys run, on a fresh boot for the verifier, with a
  screenshot, a side effect, and at least one diagram.
- **Do not weaken a guardrail to make setup pass.** If a count is enormous,
  that is the finding. Record it and work through it. Removing or loosening a
  guardrail needs the person.
- **Do not decide a clash.** When a rule you would write goes against the
  repo's own prose, quote both, ask one question, and write what they say.
- **Do not continue past a red pull request by handing it over.** Repair it.
- **Do not say setup is done early.** The closing message waits until the
  private copy, the guardrails (all four kinds, proved), the zero counts, every
  runtime check holding, the recorded audit state, the green audit, and the
  green smoke-test pull request are all true.
- **Do not drive their browser to create or install the GitHub App.** Give
  them the create link once in visible chat text, with the one question
  right under it. They click. The same tab moves to Install. Do not send
  either link again unless they say the tab was closed. When they answer,
  wait on the running `create-app.mjs` process in the same turn until it
  exits 0.
