---
name: Setup
# The prompt this workflow follows is not in this file. It is .github/bsf/factory-setup-agent.md,
# which gh-aw reads when the run starts, so a new release can change what the
# agent is told without changing this file (the factory's App may not write here).
# The source is templates/bsf/factory-setup-agent.md in the factory's repository.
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
  # The recipe step's researcher saves research.md first. The writer reads it
  # in its output folder, and what the writer saves carries it on. Other
  # steps have no research, so a missing artifact is fine.
  - name: Fetch the research, if a researcher ran
    continue-on-error: true
    uses: actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4
    with:
      name: setup-research
      path: /tmp/gh-aw/agent/bsf/setup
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

{{#runtime-import .github/bsf/factory-setup-agent.md}}
