---
name: Builder (host access)
# The prompt this workflow follows is not in this file. It is .github/bsf/factory-role-builder.md,
# which gh-aw reads when the run starts, so a new release can change what the
# agent is told without changing this file (the factory's App may not write here).
# The source is templates/bsf/factory-role-builder.md in the factory's repository.
# Builder role. Compiled by `gh aw compile` into factory-role-builder.lock.yml.
#
# A workflow_call reusable workflow, called as a job by factory-run (spike §3).
# Nothing dispatches and polls this: Actions sequences it, so no job is billed
# while waiting, and because this runs as its own job the verifier's runner has
# no filesystem path to this role's transcript.
on:
  # One block at the top covers every nested github-app token minting, so safe
  # outputs are applied with the factory App's token and their pushes start
  # factory-gates (spike §2).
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
        description: Work item id, e.g. wi_01JD8Z...
        required: true
        type: string
      pipeline:
        description: product_work | gardening | hardening | conflict
        required: true
        type: string
      attempt:
        description: Gate attempt number, 1..retry_cap
        required: false
        default: 1
        type: number
      pr_number:
        description: Set from attempt 2 onward, to push to the open draft PR
        required: false
        default: 0
        type: number
      protected_files_policy:
        description: >-
          gh-aw's protected-file policy for the calling pipeline. gh-aw protects
          every top-level dot-folder by default, .factory/ included, so the
          caller chooses this per pipeline (spike §6).
        required: false
        default: request-review
        type: string
      staged:
        description: Preview mode — emit step summaries instead of GitHub API calls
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
    PLAYWRIGHT_MCP_CONFIG: ${{ github.workspace }}/.playwright/cli.config.json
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

# AWF rejects a match-all domain. A caller-supplied allow list is expanded
# through an ecosystem map that does not fit in this job's script, so this
# baseline is only the two hosts the Playwright tool always fetches. Hosts
# this repo's app calls are the manifest's egress array, merged into the
# firewall config when the agent starts. The template never names a vendor.
strict: true
network:
  allowed:
    - cdn.playwright.dev
    - playwright.download.prss.microsoft.com

sandbox:
  agent:
    # Host-access variant, derived by runner/scripts/host-variants.mjs: the app
    # runs on the runner with its services and stubs, and these are the only
    # ports the agent may reach there. Chosen only when the frozen manifest
    # needs the runner; it is weaker isolation, and setup says so.
    runtime: docker-sudo-iptables
    allow-host-ports: [8787, 8788, 8789, 8790, 8791, 8792, 8793, 8794, 8795]
    id: awf
    # The app's own environment is started in pre-agent-steps; this mount
    # lets the agent reach the workspace.
    mounts:
      - ${{ github.workspace }}:/workspace:rw

# Long enough for a real write, run, look, fix loop on a slow build; a
# builder that times out mid-loop ships a worse diff than one that never looped.
timeout-minutes: 75
# The step's cap is the allowance the budget hands it just before the agent
# starts (engine.env below); gh-aw's proxy enforces it. A frontmatter
# `max-ai-credits` expression is dropped by the compiler, so it is not used.

# bsf-needs: browser, app, encoder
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
  # The builder looks at what it builds. It does not certify it — the
  # verifier does that in a job with no path to this transcript — but a
  # builder that never loads the page finds a visual break one full gate
  # cycle late.
  playwright:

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
  # Attempt 1 opens the draft PR; later attempts push to its branch.
  create-pull-request:
    draft: true
    branch-prefix: factory/
    title-prefix: "[factory] "
    labels: [factory:in-progress]
    protected-files:
      policy: ${{ inputs.protected_files_policy }}
    staged: ${{ inputs.staged }}
    if-no-changes: error
  push-to-pull-request-branch:
    target: ${{ inputs.pr_number }}
    protected-files:
      policy: ${{ inputs.protected_files_policy }}
    staged: ${{ inputs.staged }}
  add-comment:
    # A role is dispatched, not triggered by an issue, so there is no
    # triggering item to default to: the agent names the issue or PR.
    target: "*"
    staged: ${{ inputs.staged }}
  # Threat detection runs on every safe output before a separate job applies it.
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
  # No upload-artifact safe output here: with create-pull-request beside it,
  # gh-aw 1.2 and 1.3 put the PR checkout ahead of the App token it reads, and
  # the PR never opened. Media goes through bsf store-media instead.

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
      printf '%s\n' '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/tmp/gh-aw/agent/bsf/bin/bsf check --role builder --hook"}]}]}}' > /tmp/gh-aw/agent/bsf/claude-settings.json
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
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-builder-{2}', github.run_id, github.run_attempt, inputs.attempt) }}
      PIPELINE: ${{ inputs.pipeline }}
      WORK_ITEM: ${{ inputs.work_item }}
      MODEL: ${{ inputs.model }}
      BSF_MAX_DAILY_AI_CREDITS: ${{ vars.GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS || '5000' }}
    run: bsf budget reserve --work-item "$WORK_ITEM" --key "$BUDGET_KEY" --pipeline "$PIPELINE" --role builder --model "$MODEL" --detection-model claude-haiku-5-5 --detection-cap 50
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
      PR: ${{ inputs.pr_number }}
    run: bsf live start --role builder --cap-credits "$BSF_ALLOWANCE_CREDITS" --work-item "$WORK_ITEM" --attempt "$ATTEMPT" --pr "$PR"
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
      # read: a conflict rebuild reads the PR it replaces.
      permission-pull-requests: read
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
    run: bsf sandbox start --serve --app-may-be-down
  # Host-access variant: the browser runs on the runner too, beside the app
  # and outside the agent's firewall, so it reaches whatever the app calls
  # (factory.yaml sandbox.open_network; off, this leaves the browser alone).
  - name: Run the browser on the runner
    shell: bash
    run: bsf browser serve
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
  - name: Fetch the work item and its spec from factory-data
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf fetch-work-item "$WORK_ITEM" --out /tmp/gh-aw/agent/bsf/work-item.json
  - name: Fetch the conversation held with the author
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf brainstorm "$WORK_ITEM" --out /tmp/gh-aw/agent/bsf/brainstorm.txt
  - name: Fetch the previous attempt's gate failures, if any
    if: inputs.attempt > 1
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf fetch-gate-failures "$WORK_ITEM" --out /tmp/gh-aw/agent/bsf/gate-failures.json
  - name: Fetch the conflicting PR's change and what main has done since
    if: inputs.pipeline == 'conflict'
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf conflicts context "$WORK_ITEM" --out /tmp/gh-aw/agent/bsf/rebuild
  # Every guardrail that touches what this work will change, written for the agent from the default branch's list. The agent reads it before it writes code.
  - name: Write what this change must keep, for the agent to read
    shell: bash
    run: bsf guardrails brief --role builder --work-item /tmp/gh-aw/agent/bsf/work-item.json
  # A work item that already has a pull request is continued on it: the agent
  # starts on that PR's branch, so it commits there and pushes to the same PR.
  # A dispatched run starts on the default branch, and gh-aw only checks out
  # a PR for a pull_request event. Last before the agent, so no step above
  # runs code from the branch; this step only moves git, it runs nothing.
  - name: Put the workspace on the pull request's branch
    if: inputs.pr_number != 0
    shell: bash
    env:
      GH_TOKEN: ${{ steps.read-token.outputs.token }}
      PR: ${{ inputs.pr_number }}
    run: |
      head=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR" -q .head.ref)
      auth="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)"
      git -c "http.extraheader=$auth" fetch --no-tags origin "+refs/heads/$head:refs/remotes/origin/$head"
      git checkout -q -B "$head" "origin/$head"
      echo "The agent starts on $head, the branch of pull request #$PR."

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
      BUDGET_KEY: ${{ inputs.budget_key || format('{0}-{1}-builder-{2}', github.run_id, github.run_attempt, inputs.attempt) }}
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
      # write: a sandbox report starts factory-setup to amend the sandbox.
      permission-actions: write
      # read: a report waits while an amendment PR is open.
      permission-pull-requests: read
      # Scoped to this repository: an App token otherwise reaches every repo
      # the installation covers.
      owner: ${{ github.repository_owner }}
      repositories: ${{ github.event.repository.name }}
  # An agent that says it cannot finish (gh-aw's report_incomplete or
  # report_missing_tool) is kept in its own words, so the stop message says
  # what it said rather than "Failing checks".
  - name: Keep what the agent said it could not do
    if: always()
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
    run: bsf run record-incomplete --step builder
  # Recordings are re-encoded (small H.264 and a poster) before anything is
  # stored, so a reviewer can watch them on the dashboard and the PR. That
  # needs ffmpeg: the runner's packages, then a pinned, checksummed static
  # build. Only when there is a recording, so a change with no video pays
  # nothing; never fatal, and the report says when a video went up as written.
  - name: Make ffmpeg available for the recordings
    shell: bash
    run: bsf media ensure-ffmpeg --dir /tmp/gh-aw/agent/bsf/report
  - name: Write the spec back onto the work item
    shell: bash
    env:
      PIPELINE: ${{ inputs.pipeline }}
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: |
      test -f /tmp/gh-aw/agent/bsf/spec.json || exit 0
      bsf write-spec "$WORK_ITEM" --from /tmp/gh-aw/agent/bsf/spec.json --pipeline "$PIPELINE"
  - name: Store the builder's report for the PR
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
      ATTEMPT: ${{ inputs.attempt }}
    run: bsf report store --role builder --dir /tmp/gh-aw/agent/bsf/report --work-item "$WORK_ITEM" --attempt "$ATTEMPT"
  # memex reads the harness's own session log for tokens and cost. The log is
  # the source of truth; agents' own cost reporting is uneven (doc 07).
  - name: Write the StepReport with memex
    id: report
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      ROLE: builder
      ATTEMPT: ${{ inputs.attempt }}
      MODEL: ${{ inputs.model }}
    run: bsf step-report --role "$ROLE" --attempt "$ATTEMPT" --model "$MODEL" --out /tmp/gh-aw/agent/bsf/step-report.json
  - name: Upload the StepReport
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: step-report-builder-${{ inputs.attempt }}
      path: /tmp/gh-aw/agent/bsf/step-report.json
  # The one way the sandbox changes after setup: the agent said it could not
  # exercise something its change needs. Nothing happens without the report.
  - name: Hand a sandbox report to setup
    shell: bash
    env:
      GH_TOKEN: ${{ steps.write-token.outputs.token }}
      WORK_ITEM: ${{ inputs.work_item }}
    run: bsf sandbox report --from /tmp/gh-aw/agent/bsf/sandbox-report.json --work-item "$WORK_ITEM"
---

{{#runtime-import .github/bsf/factory-role-builder.md}}
