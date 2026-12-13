---
name: Hardener
# The prompt this workflow follows is not in this file. It is .github/bsf/factory-role-hardener.md,
# which gh-aw reads when the run starts, so a new release can change what the
# agent is told without changing this file (the factory's App may not write here).
# The source is templates/bsf/factory-role-hardener.md in the factory's repository.
# Hardener role. Compiled by `gh aw compile` into factory-role-hardener.lock.yml.
# A workflow_call reusable workflow called as a job by factory-run (spike §3).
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
        description: This role's model, from factory.yaml, read by the caller with `bsf models`
        required: true
        type: string
      budget_key:
        description: Where this step's budget hold is kept; the caller settles it with the same key
        required: false
        default: ''
        type: string
      work_item:
        required: true
        type: string
      pipeline:
        required: false
        default: hardening
        type: string
      attempt:
        required: false
        default: 1
        type: number
      protected_files_policy:
        required: false
        default: request-review
        type: string
      staged:
        required: false
        default: false
        type: boolean
    secrets:
      ANTHROPIC_API_KEY:
        required: true
      FACTORY_APP_PRIVATE_KEY:
        required: true
      FACTORY_SANDBOX_ENV:
        required: false

github-app:
  client-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
  private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}

# gh-aw's own daily AI-credits check is off: on a pull request it re-read every
# run of the day, about 80 requests of the App's hour per role, could not
# account a caller with two roles, and so assumed the limit was passed
# (gh-aw v1.3.1 check_daily_aic_workflow_guardrail.cjs; reference/cost-management
# documents -1). `bsf budget reserve` holds the same 24-hour limit, per role,
# from the factory's own record, set by GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS.
max-daily-ai-credits: -1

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
  pull-requests: read
  issues: read

network:
  # Every common package ecosystem, so the app's dependencies install in any
  # repo. Extra hosts a sandbox manifest needs are added by a recompile at setup.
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
    - playwright

sandbox:
  agent:
    id: awf
    mounts:
      - ${{ github.workspace }}:/workspace:rw

timeout-minutes: 45
# The step's cap is the allowance the budget hands it just before the agent
# starts (engine.env below); gh-aw's proxy enforces it. A frontmatter
# `max-ai-credits` expression is dropped by the compiler, so it is not used.

# bsf-needs: app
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
  noop:
    report-as-issue: false
  # An ordinary link in what the agent writes, such as Claude Code's footer.
  # Only URL domains: secret redaction is separate and unchanged.
  allowed-domains: [claude.com]
  create-pull-request:
    draft: true
    branch-prefix: factory/
    title-prefix: "[factory] "
    labels: [factory:hardening]
    # Hardening is the one pipeline that legitimately writes under .factory/.
    # gh-aw protects every top-level dot-folder by default, so without the
    # caller's exclusion every hardening PR would arrive carrying an automatic
    # REQUEST_CHANGES review (spike §6).
    protected-files:
      policy: ${{ inputs.protected_files_policy }}
    staged: ${{ inputs.staged }}
  add-comment:
    # A role is dispatched, not triggered by an issue, so there is no
    # triggering item to default to: the agent names the issue or PR.
    target: "*"
    staged: ${{ inputs.staged }}
  # No upload-artifact safe output here: with create-pull-request beside it,
  # gh-aw 1.2 and 1.3 put the PR checkout ahead of the App token it reads, and
  # the PR never opened. Media goes through bsf store-media instead.
  threat-detection:
    report-as-issue: false
    enabled: true
    # The scan for injected or malicious output reads one diff and one
    # transcript: a small model does it, not the role's own.
    engine:
      id: claude
      model: claude-haiku-5-5
      max-turns: 3
      env:
        CLAUDE_CODE_DISABLE_1M_CONTEXT: "1"
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000"
    max-ai-credits: 50

pre-agent-steps:
  # The runner that judges a change must not come from the change. A pull
  # request, a merge-group commit or an agent's workspace can all modify
  # .factory/bin, so it is taken from the default branch and parked outside the
  # workspace, which is the only directory the agent sandbox can write to.
  - name: Fetch the factory runner from the default branch
    uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
    with:
      ref: ${{ github.event.repository.default_branch }}
      path: .factory-trusted
      sparse-checkout: |
        .factory/bin
        .factory/definition
        .factory/sandbox
      sparse-checkout-cone-mode: false
      persist-credentials: false
  - name: Put the trusted runner on PATH
    shell: bash
    run: |
      mkdir -p "$RUNNER_TEMP/bsf"
      cp -R .factory-trusted/.factory/bin/. "$RUNNER_TEMP/bsf/"
      # The definition and the sandbox decide how a change is judged, so
      # bsf reads them from this copy, never from the checkout.
      mkdir -p "$RUNNER_TEMP/bsf-trusted/.factory"
      for d in definition sandbox; do
        if [ -d ".factory-trusted/.factory/$d" ]; then cp -R ".factory-trusted/.factory/$d" "$RUNNER_TEMP/bsf-trusted/.factory/"; fi
      done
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
      printf '%s\n' '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/tmp/gh-aw/agent/bsf/bin/bsf check --role hardener --hook"}]}]}}' > /tmp/gh-aw/agent/bsf/claude-settings.json
      chmod +x /tmp/gh-aw/agent/bsf/bin/*
      /tmp/gh-aw/agent/bsf/bin/bsf --version
  # The conventions this repository writes down for agents: AGENTS.md,
  # CLAUDE.md, .claude/skills/ and anything policy.yaml declares. Resolved on
  # every run rather than recorded at setup, so a file the owners added today
  # is read today. Listed, not inlined — the role reads the ones it needs, so
  # a long file costs that role rather than every role.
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
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-hardener-{2}', github.run_id, github.run_attempt, inputs.attempt) }}
      PIPELINE: ${{ inputs.pipeline }}
      WORK_ITEM: ${{ inputs.work_item }}
      MODEL: ${{ inputs.model }}
      BSF_MAX_DAILY_AI_CREDITS: ${{ vars.GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS || '5000' }}
    run: bsf budget reserve --work-item "$WORK_ITEM" --key "$BUDGET_KEY" --pipeline "$PIPELINE" --role hardener --model "$MODEL" --detection-model claude-haiku-5-5 --detection-cap 50
  # What the agent is doing and what it has spent, published while it works:
  # the factory/live check run and the request's status comment. It runs on
  # the runner beside the agent; the App key reaches it on stdin and never
  # the agent's container. It only shows, so it never fails the job.
  - name: Start the live reporter
    shell: bash
    env:
      FACTORY_APP_CLIENT_ID: ${{ vars.FACTORY_APP_CLIENT_ID }}
      FACTORY_APP_PRIVATE_KEY: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
      WORK_ITEM: ${{ inputs.work_item }}
      ATTEMPT: ${{ inputs.attempt }}
    run: bsf live start --role hardener --cap-credits "$BSF_ALLOWANCE_CREDITS" --work-item "$WORK_ITEM" --attempt "$ATTEMPT"
  # Read-only, for the steps that fetch this item's data before the agent
  # starts. Minted here rather than handed to the agent: step outputs never
  # reach the agent's sandbox.
  - name: Mint a read-only token for the factory's data
    id: read-token
    uses: actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547 # v1
    with:
      app-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
      private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
      permission-contents: read
      permission-actions: read
      # Scoped to this repository: an App token otherwise reaches every repo
      # the installation covers.
      owner: ${{ github.repository_owner }}
      repositories: ${{ github.event.repository.name }}
  # The agent's container has no GitHub token, so it cannot read the factory's
  # picture of this repository from where it is kept. This step reads it here,
  # with the read-only token, and leaves a copy the agent can open. It only
  # helps the agent, so it never fails the job.
  - name: Give the agent a read-only copy of the picture
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
    run: |
      mkdir -p /tmp/gh-aw/agent/bsf/data
      bsf picture snapshot --out /tmp/gh-aw/agent/bsf/data \
        || echo "The picture of this repository could not be read, so the agent is given none and reads the code."
  # The frozen sandbox, as the manifest on the default branch declares it:
  # its services, its closed environment, its install. It used to be a script
  # run from the workspace, which on a retry is the PR branch — code from the
  # change under judgement, running before the agent did.
  # Install and build come from the last trial's command cache when nothing
  # they read has changed, instead of running again minutes after Stage 1 did.
  # The tracer is what makes a skip safe: without it every step runs.
  - name: Install the file tracer the command cache uses
    shell: bash
    run: command -v strace >/dev/null || { sudo apt-get update && sudo apt-get install -y strace; }
  - name: Restore command outputs from the last trial
    continue-on-error: true
    uses: actions/cache/restore@0400d5f644dc74513175e3cd8d07132dd4860809 # v4.2.4
    with:
      path: .factory/sandbox/command-cache
      key: bsf-command-cache-${{ github.run_id }}
      restore-keys: |
        bsf-command-cache-
  - name: Start the sandbox
    shell: bash
    env:
      FACTORY_SANDBOX_ENV: ${{ secrets.FACTORY_SANDBOX_ENV }}
    run: bsf sandbox start --keep-secrets-off-workspace
  # Runs before the agent, from the default branch's manifest, so what it
  # saves is trusted; every later role run and the next setup boot read it.
  # The key is the record's hash: an unchanged cache is not saved twice.
  - name: Save command outputs for the next run
    if: github.ref_name == github.event.repository.default_branch
    continue-on-error: true
    uses: actions/cache/save@0400d5f644dc74513175e3cd8d07132dd4860809 # v4.2.4
    with:
      path: .factory/sandbox/command-cache
      key: bsf-command-cache-${{ hashFiles('.factory/sandbox/command-cache/record.json') }}
  - name: Fetch the correction or failure, the guardrail list and the ledger
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf harden-context "$WORK_ITEM" --out /tmp/gh-aw/agent/bsf/harden.json
  # Every guardrail, written for the agent: a hardening change must comply with all of them.
  - name: Write what this change must keep, for the agent to read
    shell: bash
    run: bsf guardrails brief --role hardener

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
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-hardener-{2}', github.run_id, github.run_attempt, inputs.attempt) }}
      MODEL: ${{ inputs.model }}
      DETECTION_ARTIFACT: ${{ needs.activation.outputs.artifact_prefix }}detection
      PIPELINE: ${{ inputs.pipeline }}
      AGENT_OUTCOME: ${{ steps.agentic_execution.outcome }}
    run: bsf budget measure --key "$BUDGET_KEY" --pipeline "$PIPELINE" --model "$MODEL" --detection-artifact "$DETECTION_ARTIFACT" --agent-outcome "$AGENT_OUTCOME" --out /tmp/gh-aw/bsf-budget/measure.json
  - name: Upload the budget measure
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: budget-${{ inputs.budget_key || format('{0}-{1}-x', github.run_id, github.run_attempt) }}
      path: /tmp/gh-aw/bsf-budget/measure.json
      if-no-files-found: ignore
  # Write access, only after the agent has exited, for the steps that store
  # what it produced on the factory's data ref.
  - name: Mint a token to store this step's results
    id: write-token
    # Always: an earlier step that failed must not leave the steps that record
    # why (which run always) with an empty token and a second, misleading error.
    if: always()
    uses: actions/create-github-app-token@d72941d797fd3113feb6b93fd0dec494b13a2547 # v1
    with:
      app-id: ${{ vars.FACTORY_APP_CLIENT_ID }}
      private-key: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
      permission-contents: write
      permission-actions: read
      # Scoped to this repository: an App token otherwise reaches every repo
      # the installation covers.
      owner: ${{ github.repository_owner }}
      repositories: ${{ github.event.repository.name }}
  # A hardening PR is opened by the hardener itself, so no builder runs and
  # nothing else writes the PR's account. Without this the PR report found
  # no report from any role and failed every hardening PR.
  # An agent that says it cannot finish (gh-aw's report_incomplete or
  # report_missing_tool) is kept in its own words, so the stop message says
  # what it said rather than "Failing checks".
  - name: Keep what the agent said it could not do
    if: always()
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
    run: bsf run record-incomplete --step hardener
  - name: Store the hardener's report for the PR
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
      ATTEMPT: ${{ inputs.attempt }}
    run: bsf report store --role hardener --dir /tmp/gh-aw/agent/bsf/report --work-item "$WORK_ITEM" --attempt "$ATTEMPT"
  - name: Write the StepReport with memex
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      ROLE: hardener
      ATTEMPT: ${{ inputs.attempt }}
      MODEL: ${{ inputs.model }}
    run: bsf step-report --role "$ROLE" --attempt "$ATTEMPT" --model "$MODEL" --out /tmp/gh-aw/agent/bsf/step-report.json
  # The run record is made from these: model, tokens and cost for each role.
  - name: Upload the StepReport
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: step-report-hardener
      path: /tmp/gh-aw/agent/bsf/step-report.json
      if-no-files-found: ignore
---

{{#runtime-import .github/bsf/factory-role-hardener.md}}
