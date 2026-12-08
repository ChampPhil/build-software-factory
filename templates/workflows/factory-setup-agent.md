---
# Setup agent. Compiled by `gh aw compile` into factory-setup-agent.lock.yml.
#
# One design round of phase 2, called by factory-setup. It reads the repo and
# writes what setup produces — the context files and a complete candidate
# sandbox manifest — into its output directory. Nothing it writes reaches the
# repo directly: a separate job runs the candidate on the runner and measures
# the tier it reaches, and only the best measured round is frozen into the
# setup PR. The agent designs; the runner observes.
on:
  # Who may start this: decided upstream, not here. This workflow's only
  # trigger is workflow_call, so only this repo's own workflows can start it, and
  # the run that calls it starts only from someone with write access or from the
  # factory's App after intake has checked the request's author is trusted.
  # gh-aw's default role check would test the App itself — whose name differs in
  # every repo and cannot be a compile-time literal — and skip every run.
  roles: all
  workflow_call:
    inputs:
      model:
        description: The model, from factory.yaml (the builder's), read by the caller with `bsf models`
        required: true
        type: string
      budget_key:
        description: Where this step's budget hold is kept; the caller settles it with the same key
        required: false
        default: ''
        type: string
      round:
        description: Which design round this is, 1..3
        required: true
        type: number
      amend:
        description: For an amendment, the inadequacy report that asked for it, as JSON
        required: false
        default: ''
        type: string
    secrets:
      ANTHROPIC_API_KEY:
        required: true
      FACTORY_APP_PRIVATE_KEY:
        required: true

# One setup run calls this workflow once per computer. gh-aw's default group
# is only the parent run id, so those calls share one queue and Computer A's
# activation waits until Computer B's activation leaves it. budget_key is
# already different for each computer. The group covers the whole call,
# activation included. job-discriminator is appended to the agent and
# conclusion groups, which gh-aw writes without the caller. It is a compiler
# field and is not copied into the lock.
concurrency:
  group: gh-aw-factory-setup-agent-${{ github.run_id }}-${{ inputs.budget_key }}
  queue: max
  job-discriminator: ${{ inputs.budget_key }}

github-app:
  client-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
  private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}

engine:
  id: claude
  args: ["--settings", "/tmp/gh-aw/agent/bsf/claude-settings.json"]
  model: ${{ inputs.model }}
  env:
    # Fails closed: without a reserved allowance the agent gets one credit.
    GH_AW_MAX_AI_CREDITS: ${{ env.BSF_ALLOWANCE_CREDITS || '1' }}
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
    # Bounds on any one request, so a step can pass its cap by at most one
    # modest request: the 200k window instead of 1M, and the output cap.
    CLAUDE_CODE_DISABLE_1M_CONTEXT: "1"
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000"

permissions:
  contents: read

# It installs and builds the app while forming its hypothesis, and reads the
# documentation of what the app uses, so it reaches every common ecosystem
# and the general references the spec role does.
network:
  allowed:
    - api.anthropic.com
    - defaults
    - node
    - python
    - go
    - rust
    - ruby
    - java
    - dotnet
    - github
    - playwright
    - developer.mozilla.org
    - stackoverflow.com
    - en.wikipedia.org
    - pkg.go.dev
    - docs.rs
    - docs.python.org
    - nodejs.org
    - learn.microsoft.com

# The setup agent reads a repo it has never seen, and roles: all lets anyone
# who can start factory-setup reach it. Threat detection inspects what the
# agent produced before anything downstream acts on it: the trial and the
# setup PR wait for this whole workflow, detection included, to succeed.
safe-outputs:
  # gh-aw opens no repository issue about a run: the factory reports a failed or
  # unfinished step on the request itself, from the agent's own outputs. Each
  # signal still reaches the factory and still fails the run as before.
  # gh-aw v1.3.1 reference/safe-outputs, "Failure Issue Reporting".
  report-failure-as-issue: false
  report-failed-jobs: false
  report-incomplete:
    create-issue: false
  report-missing-tool:
    create-issue: false
  report-missing-data:
    create-issue: false
  # The writer ends every run with one noop (see the prompt). gh-aw would
  # also post each one as a comment on a shared "No-Op Runs" issue; the
  # finish job already says what the step saved, so that issue is only noise.
  noop:
    report-as-issue: false
  threat-detection:
    report-as-issue: false
    enabled: true
    engine:
      id: claude
      model: claude-haiku-5-5
      max-turns: 3
      env:
        CLAUDE_CODE_DISABLE_1M_CONTEXT: "1"
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000"
    max-ai-credits: 50

sandbox:
  agent:
    id: awf
    mounts:
      - ${{ github.workspace }}:/workspace:rw

timeout-minutes: 60
# The step's cap is the allowance the budget hands it just before the agent
# starts (engine.env below); gh-aw's proxy enforces it. A frontmatter
# `max-ai-credits` expression is dropped by the compiler, so it is not used.
# gh-aw's default daily cap is 5000 credits. A computer that is skipped, or
# whose usage was never recorded, is counted at this workflow's per-run
# maximum until a usage artifact shows up. A few of those estimates, with a
# recorded spend of zero, fill 5000 and the next computer is skipped before
# it starts. Setup is several of those computers in one day. The factory's
# monthly budget is the ceiling that stops a step. This daily number is only
# high enough that zero-spend estimates do not block the rest of setup.
max-daily-ai-credits: 50000

# bsf-needs: none
# What this role's job gives the agent, checked against the steps below
# (runner/src/lib/role-runtime.ts capabilityGaps): add one only with the
# step that provides it.
tools:
  # No prompt uses a GitHub MCP tool: the factory reads GitHub through bsf
  # and writes through safe outputs, so the server gh-aw adds by default is
  # an image pull and a startup for nothing.
  github: false
  bash: [":*"]
  edit:
  web-fetch:
  web-search:

pre-agent-steps:
  # The runner that judges a change must not come from the change, so it is
  # taken from the default branch and parked outside the workspace.
  - name: Fetch the factory runner from the default branch
    uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
    with:
      ref: ${{ github.event.repository.default_branch }}
      path: .factory-trusted
      sparse-checkout: |
        .factory/bin
        .factory/definition
      sparse-checkout-cone-mode: false
      persist-credentials: false
  - name: Put the trusted runner on PATH
    shell: bash
    run: |
      mkdir -p "$RUNNER_TEMP/bsf"
      cp -R .factory-trusted/.factory/bin/. "$RUNNER_TEMP/bsf/"
      mkdir -p "$RUNNER_TEMP/bsf-trusted/.factory"
      if [ -d .factory-trusted/.factory/definition ]; then cp -R .factory-trusted/.factory/definition "$RUNNER_TEMP/bsf-trusted/.factory/"; fi
      echo "BSF_TRUSTED_ROOT=$RUNNER_TEMP/bsf-trusted" >> "$GITHUB_ENV"
      rm -rf .factory-trusted
      echo "$RUNNER_TEMP/bsf" >> "$GITHUB_PATH"
      chmod +x "$RUNNER_TEMP/bsf/"*
      "$RUNNER_TEMP/bsf/bsf" --version
  # The agent's container sees /tmp/gh-aw, not $RUNNER_TEMP or the runner's
  # PATH, so the trusted runner is copied to the one path every prompt uses.
  - name: Give the agent the trusted runner
    shell: bash
    run: |
      mkdir -p /tmp/gh-aw/agent/bsf/bin
      cp -R "$RUNNER_TEMP/bsf/." /tmp/gh-aw/agent/bsf/bin/
      # The agent's last step is a check of every file it wrote: a Stop hook
      # runs `bsf check`, and a wrong file sends the agent back to fix it.
      printf '%s\n' '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/tmp/gh-aw/agent/bsf/bin/bsf check --role setup --hook"}]}]}}' > /tmp/gh-aw/agent/bsf/claude-settings.json
      chmod +x /tmp/gh-aw/agent/bsf/bin/*
      /tmp/gh-aw/agent/bsf/bin/bsf --version
  - name: Stop if the credentials this job needs are missing
    env:
      HAS_MODEL: ${{ secrets.ANTHROPIC_API_KEY != '' }}
      HAS_APP_ID: ${{ vars.FACTORY_APP_CLIENT_ID != '' }}
      HAS_APP_KEY: ${{ secrets.FACTORY_APP_PRIVATE_KEY != '' }}
    run: bsf credentials check --need app,model
  # The conventions this repository already writes down for agents. The setup
  # agent reads them so that fundamentals.md does not become a paraphrase of
  # AGENTS.md: the owners maintain theirs, nobody maintains a copy, and the
  # copy is what goes stale.
  - name: Resolve the conventions this repository writes down
    shell: bash
    run: bsf repo-prose --out /tmp/gh-aw/agent/bsf/repo-prose.md
  # The budget: this step is handed an allowance out of what is left this
  # month and the budget holds it, with threat detection's small fixed cap. With
  # nothing left it is refused here, before the agent spends anything.
  - name: Mint a token for the budget record
    id: budget-token
    uses: actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547 # v1
    with:
      app-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
      private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
      permission-contents: write
      owner: ${{ github.repository_owner }}
      repositories: ${{ github.event.repository.name }}
  - name: Hold this step's budget
    shell: bash
    env:
      GH_TOKEN: ${{ steps.budget-token.outputs.token }}
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-setup-{2}', github.run_id, github.run_attempt, inputs.round) }}
      PIPELINE: ${{ contains(inputs.amend, 'one-journey') && 'sandbox_upkeep' || 'setup' }}
      MODEL: ${{ inputs.model }}
    run: bsf budget reserve --key "$BUDGET_KEY" --pipeline "$PIPELINE" --role setup --model "$MODEL" --detection-model claude-haiku-5-5 --detection-cap 50
  # What the agent is doing and what it has spent, published while it works:
  # the factory/live check run and the request's status comment. It runs on
  # the runner beside the agent; the App key reaches it on stdin and never
  # the agent's container. It only shows, so it never fails the job.
  - name: Start the live reporter
    shell: bash
    env:
      FACTORY_APP_CLIENT_ID: ${{ vars.FACTORY_APP_CLIENT_ID }}
      FACTORY_APP_PRIVATE_KEY: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
    run: bsf live start --role setup --cap-credits "$BSF_ALLOWANCE_CREDITS"
  - name: Make the output directory
    shell: bash
    run: mkdir -p /tmp/gh-aw/agent/bsf/setup/previous
  # Rounds after the first read what the last round designed and what the
  # trial measured. On round 1 there is nothing to fetch.
  - name: Fetch the previous round's design
    if: inputs.round > 1
    uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4
    with:
      pattern: '*-round-*'
      path: /tmp/gh-aw/agent/bsf/setup/previous
  - name: Record the amendment request, if any
    shell: bash
    env:
      AMEND: ${{ inputs.amend }}
    run: |
      if [ -n "$AMEND" ]; then printf '%s\n' "$AMEND" > /tmp/gh-aw/agent/bsf/setup/amend.json; fi

post-steps:
  # First, so the check and the status comment say the step ended before
  # anything slower runs.
  - name: Stop the live reporter
    if: always()
    shell: bash
    run: bsf live stop
  # What this step spent, for the caller's settle job: the agent's cost as
  # the session recorded it (or priced from its tokens at list price, if
  # higher), and the name of the threat-detection artifact, whose usage the
  # settle job prices. Runs even when the agent failed: a failed step spent
  # too, and a missing measure is charged the allowance.
  - name: Measure this step's cost for the budget
    if: always()
    shell: bash
    env:
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-setup-{2}', github.run_id, github.run_attempt, inputs.round) }}
      MODEL: ${{ inputs.model }}
      DETECTION_ARTIFACT: ${{ needs.activation.outputs.artifact_prefix }}detection
      PIPELINE: ${{ contains(inputs.amend, 'one-journey') && 'sandbox_upkeep' || 'setup' }}
      AGENT_OUTCOME: ${{ steps.agentic_execution.outcome }}
    run: bsf budget measure --key "$BUDGET_KEY" --pipeline "$PIPELINE" --model "$MODEL" --detection-artifact "$DETECTION_ARTIFACT" --agent-outcome "$AGENT_OUTCOME" --out /tmp/gh-aw/bsf-budget/measure.json
  - name: Upload the budget measure
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: budget-${{ inputs.budget_key || format('{0}-{1}-x', github.run_id, github.run_attempt) }}
      path: /tmp/gh-aw/bsf-budget/measure.json
      if-no-files-found: ignore
  - name: Copy writer error diagnostics for finishStep
    if: always()
    shell: bash
    run: |
      mkdir -p /tmp/gh-aw/agent/bsf/setup/_agent-diag
      if [ -f /tmp/gh-aw/agent-errors.jsonl ]; then cp /tmp/gh-aw/agent-errors.jsonl /tmp/gh-aw/agent/bsf/setup/_agent-diag/agent-errors.jsonl; fi
      if [ -f /tmp/gh-aw/agent-stdio.log ]; then tail -n 120 /tmp/gh-aw/agent-stdio.log > /tmp/gh-aw/agent/bsf/setup/_agent-diag/agent-stdio.log; fi
  - name: Keep this round's design for the trial
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: setup-round-${{ inputs.round }}
      path: /tmp/gh-aw/agent/bsf/setup/
      if-no-files-found: ignore
---

# Setup

You are setting up a software factory on `${{ github.repository }}`. Your job
is to work out what it takes to run this app for real, write it down so other
agents can work here, and prove it.

Everything you write goes in `/tmp/gh-aw/agent/bsf/setup/`. Nothing you write
in the repo itself is kept.

## Which step you are

Read `/tmp/gh-aw/agent/bsf/setup/amend.json`. It is JSON. Its `focus` field
is which job you have. Do that job and do not do the others. Do not call
`report_incomplete`. Saving the files is the job. If you could not boot the
app, still write them and say what failed in `episode`.

After you write the files this job asks for, you MUST run:

```
/tmp/gh-aw/agent/bsf/bin/bsf setup submit --dir /tmp/gh-aw/agent/bsf/setup
```

Exit 0 means accepted. Exit 1 lists what to correct; correct exactly those
and run it again. You get three answers. Exit 2 means stop; do not change
the files again. When the round is accepted but its breakdowns fall short,
exit 1 says so and lists what they lack: rewrite only `report/technical.md`
and `report/conceptual.md` and run it again. The breakdowns have three
retries of their own, which never cost you a round.

**Always end the run the same way.** When `bsf setup submit` has answered
(accepted, or told you to stop), call the `noop` safe output once, with one
line saying what you saved. The files are what the factory reads; the noop is
only how you tell gh-aw that finishing without a comment or label was
deliberate. A run that saves its files and then ends with no safe output is
reported by gh-aw as a failure, and nobody can tell that from a crash.

**The journey list** — `"focus":"journeys"`. Write only `journeys.json`:

```json
{"schema":"journeys/1","journeys":[{"name":"...","how_a_person_gets_there":"...","what_proves_it":"...","signed_in":false}]}
```

The things a person does in this product, not every route and not the folder
map (`feature-map.md` is a list of directories; this is not that). `name` is
one line of text, not a markdown heading. An app with sign-in has a journey
with `"signed_in": true`. If the amend names a sign-in under
`skipped_sign_in`, leave that vendor's journey off the list and do not add
it back. Do not boot the app. Do not write `manifest.json`, stubs, or
`guardrails.patch`. Ignore `previous/`.

**The standard rules** — `"focus":"standards"`. Write `guardrails.json`
(`installed` and `skipped` arrays) and, when anything is installed,
`guardrails.patch`. Install only the factory's standard rule pack, into the
tools this repo already runs. Prove each rule on a bad example and a good
one. Fix the violations those rules already report, in the same patch, until
a count of them would be zero. Do not add rules taken from this repo's own
patterns or from past corrections. Do not write the sandbox manifest. Ignore
`previous/`.

**One new journey** — `"focus":"one-journey"`. Write `manifest.json` and
`new-journey.json` (`{"schema":"new-journey/1","journey":{...}}` with the
four journey fields plus `how_the_sandbox_tests_it` and `check`). The
existing launch must drive this one journey: seed it if the seed does not
already, and add the clicks. Do not drop a journey that is already there. If
it needs a new secret or a new outside account, write the name in `episode`
and do not invent the value. Do not install guardrails.

**The recipe** — `"focus":"recipe"`. Write `manifest.json` and
`recipe-journeys.json`. The amend lists the saved journeys under `journeys`.
`recipe-journeys.json` is `{"schema":"recipe-journeys/1","tests":{}}` with
exactly one entry per saved journey name, each
`{"how_the_sandbox_tests_it":"...","check":"..."}`. Do not drop, rename, or
add a journey. `check` is the name of a `dependencies` entry whose probe
shows the journey was clicked; empty only when this recipe starts no server.

Then do these in order, and do not install guardrails:

1. If the repo already has a way to start its local services, use that. Do not
   invent a second database beside the one the repo starts. An image that
   needs a subcommand or another entrypoint passes `command` and `entrypoint`
   on the service entry. Split the data setup in two:
   - `commands.warm_up` runs once per sandbox, before the seed: migrations,
     creating a bucket, a queue or an index. It is never run twice on the
     same data.
   - `commands.seed` loads the records the journeys need and writes a marker
     that one journey's probe shows. It may run again on the same sandbox
     (before coverage), so it must be safe to repeat: upsert, or clear and
     insert.
   An app with no stored data leaves both null. Bind the server to `0.0.0.0`
   or `localhost`, and set `app_url` to the address the app itself expects
   to be reached on: some frameworks treat `127.0.0.1` and `localhost` as
   different sites and loop or refuse a session across them. For Python
   scripts run from the repo root, set `PYTHONPATH=.`. A script that calls a
   third-party API sends a descriptive `User-Agent` header, because some
   providers refuse a library's default one.
   Keep every `cd` in a subshell, as the launch rules below say.
2. `commands.test` is the test script the repo already declares. If the repo
   declares both a package test and pytest, run both. Do not narrow the
   command with `--`, `-k`, `-m`, `--filter`, or a path to one test file.
3. A library, or a repo with no server, is finished when those tests run.
   Do not invent a website for it. Leave `commands.run` and `app_url` null
   and set `tier` to `build_and_test`.

**An amendment** — `"focus":"amendment"`. Write `manifest.json`. Context files
as needed. Do not install guardrails. The last failure, if any, is in the
amend under `last_failure`.

The boot trial runs on the runner, which can reach the public internet.
With the default open network (`sandbox.open_network` in the factory's
settings), the app and the browser the walkthrough and builder drive run
there too, outside the agent's firewall: leave `egress` empty, and do not
collect hosts from the firewall log, which then holds only the agent's own
commands. Only when the owner turned the open network off do they run
inside a firewall that rejects a match-all domain; then put every host the
running app calls — and that you did not replace with a local stub — in
`egress`, as the host only (`api.example.com`, never a URL and never `*`).
The walkthrough is given that list when it starts. Follow the **4-Tier Fidelity**
Hierarchy** — never wave away backend subsystems with `"no egress"`,
`"cannot run offline"`, `"not needed to render"`, or `"third parties not
stubbed"`:

1. **Real local containers & worker processes** — start every backing
   container from the repo's `docker-compose*.yml` in `services[]` (with
   `command`/`entrypoint` as needed) and run repo background workers alongside
   the web/API servers in `commands.run`.
2. **Real dev/test keys from `FACTORY_SANDBOX_ENV`** — wire every
   non-machine-only key present in `FACTORY_SANDBOX_ENV` that the repo's code
   reads using `{ kind: "test_mode", secret: "<NAME>" }`. Never ignore an
   available dev key or downgrade it to `inert`.
3. **Stateful local HTTP/HTTPS stubs** — whenever a third-party API has no
   dev key in `FACTORY_SANDBOX_ENV`, write a realistic stateful local server
   under `.factory/sandbox/stubs/<name>/` and declare `hosts`, `port`, and
   `start` so the runner's `stubs.ts` intercepts HTTPS/HTTP traffic via
   `/etc/hosts` and a run-local CA.
4. **Last-resort `inert`** — only for third parties with no local container,
   no key in `FACTORY_SANDBOX_ENV`, and genuinely out-of-scope interactive UI.

A first design aims at the real stand-in. On a later round, a sandbox that
boots and is realistic except for one named yield is ahead of a sandbox that
never boots. The method is "How a failed boot is repaired" below. The recipe
uses whatever this repo already uses. Do not add a tool, a package manager,
a framework flag, or a host catalog because some other repo needed them.

A secret is a name in the `secret` field, looked up in `FACTORY_SANDBOX_ENV`,
or a value this boot created: a local address, a plain flag, or a plain word.
`test_mode` uses `secret`, never `value`. Do not paste a password, a token,
or a long key into any field. You do not have the secret values. If a name is
missing, write the name in `episode` and do not invent the value.

A value that only the owner's machine can reach (`localhost`, `127.0.0.1` for
something this boot did not start, a file on their disk, a Windows drive path)
is replaced by something this boot starts. Names the browser bundle reads
(`NEXT_PUBLIC_`, `VITE_`, `PUBLIC_`, `REACT_APP_`) are set for the build, not
only for the server. `bsf sandbox check` and `bsf setup submit` refuse a
recipe that omits those names, runs a thinner test than the repo already
declares, starts a database service with no seeded marker, drops Compose
backing/worker services without a valid technical reason, ignores dev keys
from `FACTORY_SANDBOX_ENV`, or uses false defeatist excuses. Correct those
before booting. The boot does not skip install and then start the server.

Do not interactively log in through an external identity provider UI (CAPTCHAs,
MFA, personal accounts). Use `sign_in` to mint a deterministic test session
the way the app's own auth makes one, or wire test-mode credentials from
`FACTORY_SANDBOX_ENV`. Stage 1 verifies authenticated routes via HTTP status
and redirect protocol checks, and Stage 2 verifies live rendering in Chromium.

`previous/` may contain `seed-round-0`. That is an empty earlier round, not a
design. Read `trial.json` in the amend when it is there: it is the last boot.

## What to produce

On the recipe, one-journey, and amendment jobs, also write these. The journey
list and the standard rules jobs do not.

1. **`context/feature-map.md`, `context/runbook.md`, `context/fundamentals.md`,
   `context/history.md`** — the templates for each are in
   `.factory/definition/context/`. Replace every `{{PLACEHOLDER}}` with what is
   true of this repo, from reading it. Say what you did not find rather than
   guessing; an empty table row is better than an invented one.

   **Read `/tmp/gh-aw/agent/bsf/repo-prose.md` and the files it lists before you
   write `fundamentals.md`, and do not restate them.** Where this repo already
   has an `AGENTS.md`, a `CLAUDE.md` or a contributing guide, that is its house
   style and every role reads it directly on every run. A convention copied
   into `fundamentals.md` is a second copy that the owners will not maintain,
   so it goes stale and then contradicts theirs. `fundamentals.md` is for what
   you worked out by reading the code and found written down nowhere. The
   pull request refuses `fundamentals.md` when most of it is copied from the
   README or `AGENTS.md`. A few shared sentences are not a failure. Write
   the convention only when those files do not already say it.
2. **`manifest.json`** — the sandbox, as a complete hypothesis. Check it before
   you finish; an invalid manifest wastes the whole round:

   ```bash
   /tmp/gh-aw/agent/bsf/bin/bsf sandbox check --file /tmp/gh-aw/agent/bsf/setup/manifest.json
   ```
3. **`stubs/`**, if the app needs a third party you cannot reach (see below).
4. **`research-domains.txt`** — one host per line: the documentation sites of
   the frameworks and libraries this repo actually uses. The spec role reads
   them when it researches. The boot can reach the public internet, so a host
   the app loads at runtime is not a reason for a stub.
5. **`guardrails.patch`** and **`guardrails.json`** — the repo's own checkers,
   extended with the factory's rules (see "Guardrails" below). Skip both on an
   amendment.

## Read first, then hypothesize

Do not discover the app by crashing it fourteen times. Read it:

- the manifest files (`package.json`, `pyproject.toml`, `go.mod`, `Cargo.toml`,
  `Gemfile`, `*.csproj`, `pom.xml` — whatever is here) for how to install,
  build, test and run;
- the README and any docs, CI workflows, Dockerfiles, compose files and
  devcontainers, **for what the app needs installed — never for what
  production does**. A Dockerfile's `ENTRYPOINT`, a deploy script, a release
  step: those describe production. Record each one you deliberately leave out
  under `dropped`, with why;
- every place the code reads configuration — environment variables, config
  files, a settings module, a helper like `requireEnv("NAME")` — so you know
  every variable the app needs and what each one is *for*.

Then write the whole manifest at once.

## Choosing each variable's value

Read what the code does with it, and pick the kind that makes the app
genuinely work:

- **`self`** — the app's own configuration. Set it to the correct value, not a
  placeholder: the app's own origin is `http://localhost:<port>`, a domain
  allowlist is the real domain, a feature flag is what the app needs on. A
  placeholder here breaks things that are not secrets at all.
- **`service`** — something you can run: a database, a cache, object storage,
  a mail catcher. Add it under `services` (an official image, a port, throwaway
  credentials) and point the variable at `127.0.0.1:<port>`. A migration that
  runs at build time then migrates the throwaway, which is exactly what should
  happen.
- **`stub`** — a realistic local stand-in under `.factory/sandbox/stubs/<name>/`
  when a third party has no dev key in `FACTORY_SANDBOX_ENV` (or for build-time
  hooks). When the client library calls a fixed external host, give the stub
  `hosts`, a `port`, and a `start` command so `stubs.ts` intercepts HTTPS/HTTP
  traffic cleanly with a run-local CA.
- **`test_mode`** — a real development or test credential. Set `secret` to
  the name. Do not set `value`. The boot looks the name up in
  `FACTORY_SANDBOX_ENV` (kept strictly on the runner host, never written into
  the untrusted agent container's workspace). You never see the value.
- **`inert`** — last resort ONLY, when no local container, no dev key in
  `FACTORY_SANDBOX_ENV`, and no local stub applies. Record the concrete scope
  cost under `capabilities.not_exercised` without false `"no egress"` or
  `"offline"` excuses. Sign-in is never a reason for `inert`: see "Sign-in".

**No credential of the owner's goes in the recipe.** A secret is a name. The
value stays in the GitHub secret. A value you write is a local address, a
plain flag, or a plain word. The boot gives the app exactly your list, filled
in from that secret, so a name you miss fails the boot and goes back to the
screen. You are not asked to invent it.

## Every dependency, its stand-in, and its proof

A sandbox whose home page answers can still be useless: every page behind
sign-in redirects away, the database is never reached, the stubbed API is
never called. So list in `dependencies` **everything outside the app's own
code that it needs to work** — sign-in, each database or cache, email,
payments, each outside API, storage, queues — from what you read, not just
what crashed:

```json
{ "name": "Postgres", "kind": "database", "stand_in": "service",
  "probe": { "path": "/teams/varsity-soccer", "signed_in": true, "expect_text": "Roster" },
  "why": "team pages read follows and users from it" }
```

`stand_in` is how the sandbox stands in for it, highest fidelity first:
a `service` you run; `test_mode` (real dev key from `FACTORY_SANDBOX_ENV`);
a `session` (sign-in, below); a stateful local `stub`; `inert` last. `probe`
is either an app-origin request (`path`) or a direct loopback service request
(`url`, e.g. `http://127.0.0.1:8288/health` or `http://127.0.0.1:9000/minio/health/live`)
that **only succeeds when that stand-in works**. The trial follows same-origin
redirects and passes it only when the target ends on that same path with a
2xx (and `expect_text`, if given). Runtime `service` and runtime `stub`
dependencies MUST declare a working `probe`; `probe: null` is valid only for
pure build-time stubs (verified by `commands.build`) or justified `inert` entries.

A round is not done until every runtime probe passes. What still fails after
the last round is frozen as not exercised, with what happened, so no role is
told the sandbox can do something it cannot.

### External hosts the app loads to render

A page that front-loads a library from a CDN loads it from the public
internet. The boot can reach it. Do not stub CDN asset hosts and do not add
them to `egress`.

```bash
/tmp/gh-aw/agent/bsf/bin/bsf scan-asset-hosts --why
```

That command lists the hosts. Leave them as real hosts. Use local stateful
stubs only for third-party APIs that lack dev keys in `FACTORY_SANDBOX_ENV`.

## Sign-in

Do not interactively type into a third-party vendor login page (CAPTCHAs,
MFA, personal accounts). Use `test_mode` credentials from
`FACTORY_SANDBOX_ENV` or mint a deterministic test session via `sign_in` the
way the app's own auth makes one. For Python seed or sign-in scripts invoked
by file path, run with `PYTHONPATH=.` and set an explicit `User-Agent` header
when calling WAF-fronted APIs.

When any page needs a signed-in user, write `sign_in`: a command that prints
a session for a throwaway test user, made **the way the app's own auth makes
one**, as JSON on its last lines:

```json
{ "cookies": [{ "name": "authjs.session-token", "value": "…", "httpOnly": true, "sameSite": "Lax" }] }
```

Read the app's auth code and do exactly what it does after a successful
sign-in: insert the user and a session row into the sandbox database (a
database session), or sign a token with the sandbox's own secret (a JWT
session, using the library the app already depends on), or call a test-only
sign-in the app offers in development. Create the test user in the same
command or in `commands.seed`. The secret is the sandbox's own `self` value,
never the owner's. Put any script it runs under `stubs/sign-in/` (it lands in
`.factory/sandbox/stubs/sign-in/`) and run it from the repo root, in the
sandbox's environment, after the app is up. The runner sets each cookie's
domain; leave it out.

Then give sign-in its own dependency (`"kind": "sign_in"`, `"stand_in":
"session"`) whose probe is a page behind sign-in with `"signed_in": true`.

## Prove what you can, then claim honestly

Inside your own sandbox you can install, build and run the tests, so do — fix
the manifest until they pass. You cannot start services here; the trial does
that on the runner.

Set `tier` to what you believe the trial will reach: `renders` if the app will
start and show its main screen, `build_and_test` if it will build and test but
not start, `static` if neither. Set `app_url` to the page a person would land
on. Bind the server on `0.0.0.0` or `localhost` and set `app_url` to
`http://localhost:<port>/...` — do not force `-H 127.0.0.1` (frameworks such
as Next.js with `@clerk/nextjs` normalize request URLs to `localhost` and
enter an infinite self-proxy loop when bound to `127.0.0.1`). Any `cd` in `commands.build` or `commands.run` sits in a
subshell, `(cd dir && cmd)`, so the process that stays up still starts at the
repository root. A type-check is its own command. It is not the start of the
server command. Fill `capabilities` honestly: what verification here can exercise, and
under `not_exercised`, what it cannot and why. Write each thing you tried in
`episode`.

The trial measures the tier itself. Claiming higher than it reaches costs a
round; it does not change the result. It also runs the build and test
commands once more in an empty directory: commands that pass there too —
guarded on a file the repo does not have, or an `echo` — build and test
nothing, and the tier is `static`. When there is nothing to build or test,
say so with `static` and null commands.

## Coverage and checkers the gates run

The gates measure diff coverage and count static findings per rule per file.
They can only measure what this repo's own toolchain reports, so tell them how:

- **`commands.coverage`** with **`coverage_report`** — the tests, run so they
  also write a coverage report (`lcov`, `cobertura` or `istanbul-summary`) at
  `coverage_report.path`. The tests gate runs this instead of `commands.test`,
  so it must run the same tests. Use the coverage tool the repo's ecosystem
  already has; where its native format is another one, add the step that
  converts it. Leave both out when the repo has no tests.
- **`static_checks`** — for a language with a checker the repo uses (or a
  compiler's own warnings) that the factory does not run itself, each entry
  is `{ "name", "command", "sarif", "why" }`: a command that runs the checker
  over the repo and writes SARIF at `sarif`. A finding is usually a non-zero
  exit; the SARIF is what is counted. Skip a checker the repo does not use.

The trial runs each one after the tests. One that writes no report, or no
SARIF, is dropped from the frozen sandbox and recorded under `dropped` with
what happened, so the gates never fail every PR on a check that cannot run.

## What the setup PR shows

The person reviewing setup sees proof and diagrams first, then the key things
to focus on, then links to the long version. Write
`/tmp/gh-aw/agent/bsf/setup/report/report.json` (`schema/pr-report.json` in
`.factory/bin/runner.tgz` has the shape) and the files it names, under
`report/`:

- `summary`: three lines — what the factory will be able to do on this repo,
  what it cannot yet, and the one thing the reviewer should decide.
- `blocks`: Mermaid diagrams of the sandbox (the app, its services, the stubs
  standing in for third parties, what reaches the network) and of how a change
  will be checked here, mixed with any screenshots or logs you captured
  (`report/files/`). The trial's screenshot of the app running is added first
  by the factory; do not add your own copy of it.
- `focus`: what a reviewer must look at — a stub that fakes something real, a
  capability that is not exercised, a checker that was left out.
- `technical`: `report/technical.md`, the sandbox and checks in detail.
- `conceptual`: `report/conceptual.md`, what this setup means for how the
  factory will work on this repo.

An amendment writes the same report, about what it changed and why.

The two breakdowns are the only prose most people read about this PR. Write
them for someone who has never opened this repository or the factory, from
the ground up, in short plain sentences. The standard is exact; read it
before you write, and check against it before you finish:

```bash
/tmp/gh-aw/agent/bsf/bin/bsf report guide
/tmp/gh-aw/agent/bsf/bin/bsf check --role setup
```

Fix everything the check lists; it also runs when you try to stop. If the
report has something wrong or left undone, put it in `problems`: `what`,
`blocks` (true stops the setup being called ready) and `next` (only the word
`retry` or `needs_person`, the latter with `need`).

## Guardrails

`.factory/rules/<language>.yaml` holds the factory's rules for each language:
what each one guards against, the tool and config that enforce it, and a `bad`
and a `good` example. Install the ones that fit **into the tools this repo
already runs** — extend its eslint config, its ruff section in
`pyproject.toml`, its `.rubocop.yml`. Never add a second linter beside an
existing one, and do not add a tool the repo does not use.

**Every rule you install must fail on its `bad` example and pass on its
`good` one, with this repo's own config.** Write each example to a scratch
file inside the repo's source tree (so its config applies), run the tool on
it, and delete the file. A rule that fires on both would block correct code;
one that fires on neither is decoration. Leave either out and say why.

Change only checker configuration (and, if the tool has one, its native
baseline file). Do not fix any existing violation: the runner baselines them
per file after you, and gardening clears them in small reviewed PRs. Never
touch `.github/` or `.factory/`.

Write the result as a patch from the repo root, and what you decided:

```bash
git diff > /tmp/gh-aw/agent/bsf/setup/guardrails.patch
```

`guardrails.json`: `{ "installed": [{ "rule", "tool", "file" }], "skipped": [{ "rule", "why" }] }`.

## How a failed boot is repaired

`previous/` holds the last round's design (`setup-round-1`, `setup-round-2`)
and what the trial measured (`trial-round-*/trial.json`): each step's command,
whether it passed, and the last lines of its output, then `sign_in` and each
dependency's probe in `probes`. Ignore `seed-round-0`, `setup-round-8` and
`setup-round-9`: those are the journey list and the standard rules, not a
sandbox design.

The aim is a high-fidelity sandbox: this repo's own install, build, test, and
run, its own services, and its real dev credentials. A sandbox that boots and
is realistic except for one named yield is ahead of a sandbox that never
boots. Yield one stand-in that has been shown not to work here. Leave
everything that already works. This is for whatever the repo already is. A
library with no server does not grow a website. A repo whose finish line is
its tests does not get those tests shrunk. A yield is a line in this recipe,
not a new factory feature.

Answer these from the trial, then write the whole manifest again.

1. **What already passed?** Those steps and probes stay. Do not redesign them.
2. **What failed, in the trial's words?** The step, the exit, the tail. Read
   the source that command ran before you name the cause.
3. **Which kind of failure is it?** A wrong fact (a path, a port, a missing
   configuration name, a command other than the one the repo already uses).
   A stand-in that cannot exist here. Or a factory failure (the workflow, its
   lock, or a match-all domain the firewall rejected). A factory failure is
   not repaired by stubbing the app.
4. **Can this stand-in still be the real one?** Prefer a process the repo
   already runs, then a dev key already in `FACTORY_SANDBOX_ENV`, then a
   stateful local stub. `inert` is last. A dev key that is present and works
   is not downgraded.
5. **Has this approach already failed?** The same error twice, or a second
   boot that fails one layer further down the same design, means the last
   edit missed the cause. Yield that one piece. Do not push a third tweak.
6. **What will the next boot prove that this one did not?** If you cannot
   say, the edit is not ready.

A small edit is for a wrong fact inside an approach that can work. It is not
the response to a stand-in that cannot exist. Changing a header, a flag, or
a comment is how a boot dies with a new last line every time.

Yield when the same approach failed twice, when the dependency needs a person
at a vendor screen, when no dev key is in `FACTORY_SANDBOX_ENV` and the repo
starts no local process for it, when a dev key is present and the same call
still failed twice, or when the firewall cannot express the access. A
match-all token is not a host. A concrete host goes in `egress`, or that
host is stubbed.

A yield replaces that one dependency with a stateful stub under
`.factory/sandbox/stubs/<name>/` (`hosts`, `port`, `start`) and records
`capabilities.not_exercised` as `{ "what", "why" }`. The why names what was
tried and what came back. It does not say "no egress", "unreachable",
"not needed to render", "third parties not stubbed", or "no provider keys".
Keep the repo's full test command and every journey that does not need the
yielded piece. A journey that only talks to the yielded dependency is marked
not exercised, not faked green. The stub must return stored state on the
next call. A stub that forgets is a hole.

**A chain of different errors.** Bad: patch the last line and push, twelve
times, and never reconsider the design. Good: the steps that passed stay.
A wrong path is one fact. A third party that failed twice, with no working
dev path, is one stub.

**A third party refuses the sandbox.** Bad: change the client, the header,
or the URL and call the same host again. Good: that one dependency becomes
a stateful stub. The other services and keys stay real. The why names the
refusal.

**The suite is red.** Bad: add a filter or a path so only the passing tests
run. Good: the command stays the one the repo declares. Stub the one
dependency that cannot exist here and run the same command. If the failures
are the app's own logic, the boot stays red. A red suite does not mean the
process never started.

**Stage 1 passed and Stage 2 never starts.** Bad: redesign the recipe, or
write vendor names into a workflow. Good: a lock mismatch or a rejected
match-all token is a factory failure. With the open network off, hosts the
app calls, and that were not stubbed, go in `egress` as hostnames. Do not rerun the trial unless an
install, build, seed, test, or run command changed. CDN asset hosts stay
real: do not stub them and do not add them to `egress`.

**A repo with no server.** Bad: invent a website and a run command. Good:
`commands.run` and `app_url` stay null and the tier is `build_and_test`.
A dependency the tests cannot reach, and that cannot exist here, is still
one named stub. The test command stays whole.

## If this is an amendment

`amend.json` holds `reports`: one or more reports from roles that could not
exercise what a change needed. Several may describe the same shortfall in
different words; treat them as one need. Start from the current
`.factory/sandbox/manifest.json`. Keep every probe that passes, the sign-in,
and the services. Repair the one gap with the method above.

Bad: rewrite the working recipe, stub a provider the report never named, or
shrink the tests. Good: add a session, a service, or one stub for the gap.
A role that could not reach a provider's sign-in page needs a `sign_in`
session, not a better stub of the provider. A role that could not start the
app needs the run command fixed, not instructions to start it differently.
Add a dependency and probe for what was missing, so the trial proves the
repair, and the trial must still prove everything it proved before.

An amendment merges itself, with no person, when it changes only the sandbox,
adds no host to `egress` and no secret to `env`, and its trial proves at least
what the current sandbox does. The trial can already reach the public
internet, so a new host is not a secret. A new configuration name waits for
the person on the screen. Write the name in the report. Do not invent the
value.
