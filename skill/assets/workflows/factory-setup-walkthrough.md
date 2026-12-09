---
name: Setup Playwright Journey Walkthrough
# The prompt this workflow follows is not in this file. It is .github/bsf/factory-setup-walkthrough.md,
# which gh-aw reads when the run starts, so a new release can change what the
# agent is told without changing this file (the factory's App may not write here).
# The source is templates/bsf/factory-setup-walkthrough.md in the factory's repository.
# Setup Playwright walkthrough. Compiled by `gh aw compile` into
# factory-setup-walkthrough.lock.yml.
#
# Stage 2 of `factory-setup-boot.yml`: runs only AFTER the deterministic Stage 1
# `bsf sandbox trial` succeeds at tier `renders`. Boots the setup branch's
# sandbox on the runner via the exact production `bsf sandbox start --serve
# --always-host` + `session.json` path, then lets Claude drive Chromium with
# Playwright through every user journey in the feature map, capturing per-journey
# screenshots and failing loudly on broken auth, blank renders, console errors,
# or failed interactions.
on:
  roles: all
  workflow_call:
    inputs:
      ref:
        description: Setup branch or commit whose sandbox and journeys are walked through
        required: true
        type: string
      model:
        description: The model for the Playwright walkthrough agent
        required: true
        type: string
      previous:
        description: The last walkthrough's verdict on each journey (JSON), so a changed verdict has to say what changed
        required: false
        default: ''
        type: string
    secrets:
      ANTHROPIC_API_KEY:
        required: true
      FACTORY_SANDBOX_ENV:
        required: false
      # Only for the live reporter; without it the walkthrough runs unreported.
      FACTORY_APP_PRIVATE_KEY:
        required: false

engine:
  id: claude
  args: ["--settings", "/tmp/gh-aw/agent/bsf/claude-settings.json"]
  model: ${{ inputs.model }}
  env:
    # playwright-cli reads this file whichever folder the agent runs it from.
    PLAYWRIGHT_MCP_CONFIG: ${{ github.workspace }}/.playwright/cli.config.json
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
    # Bounds on any one request, keeping token cost predictable.
    CLAUDE_CODE_DISABLE_1M_CONTEXT: "1"
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "32000"

permissions:
  contents: read

# AWF rejects a match-all domain (`Invalid domain or pattern: '*'`), which
# stopped this job before a journey was clicked. A caller-supplied allow
# list is expanded through an ecosystem map that does not fit in this job's
# script, so this baseline is only the two hosts the Playwright tool always
# fetches. Hosts this repo's app calls are the manifest's egress array,
# merged into the firewall config when the agent starts.
strict: true
network:
  allowed:
    - cdn.playwright.dev
    - playwright.download.prss.microsoft.com

sandbox:
  agent:
    id: awf
    # The app is served on the runner. The agent is inside AWF, so these
    # ports are the only route to that process and its backing services.
    runtime: docker-sudo-iptables
    allow-host-ports: [8787, 8788, 8789, 8790, 8791, 8792, 8793, 8794, 8795]
    mounts:
      - ${{ github.workspace }}:/workspace:rw

timeout-minutes: 30
# A ceiling per walkthrough run, in gh-aw AI credits (1 credit = $0.01).
max-ai-credits: 200
max-daily-ai-credits: 50000

# bsf-needs: browser, app
# What this role's job gives the agent, checked against the steps below
# (runner/src/lib/role-runtime.ts capabilityGaps): add one only with the
# step that provides it.
tools:
  # No prompt uses a GitHub MCP tool: the factory reads GitHub through bsf
  # and writes through safe outputs, so the server gh-aw adds by default is
  # an image pull and a startup for nothing.
  github: false
  bash: [":*"]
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

pre-agent-steps:
  - name: Check out the setup branch
    uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
    with:
      ref: ${{ inputs.ref }}
      fetch-depth: 0
      persist-credentials: false
  - name: Fetch the factory runner from the default branch
    uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4
    with:
      ref: ${{ github.event.repository.default_branch }}
      path: .factory-trusted
      sparse-checkout: |
        .factory/bin
      sparse-checkout-cone-mode: false
      persist-credentials: false
  - name: Put the runner on PATH
    shell: bash
    run: |
      mkdir -p "$RUNNER_TEMP/bsf"
      if [ -d .factory/bin ]; then
        cp -R .factory/bin/. "$RUNNER_TEMP/bsf/"
      elif [ -d .factory-trusted/.factory/bin ]; then
        cp -R .factory-trusted/.factory/bin/. "$RUNNER_TEMP/bsf/"
      fi
      rm -rf .factory-trusted
      echo "$RUNNER_TEMP/bsf" >> "$GITHUB_PATH"
      chmod +x "$RUNNER_TEMP/bsf/"*
      "$RUNNER_TEMP/bsf/bsf" --version
  # What the agent is doing and what it has spent, published while it works:
  # the factory/live check run and the request's status comment. It runs on
  # the runner beside the agent; the App key reaches it on stdin and never
  # the agent's container. It only shows, so it never fails the job.
  - name: Start the live reporter
    shell: bash
    env:
      FACTORY_APP_CLIENT_ID: ${{ vars.FACTORY_APP_CLIENT_ID }}
      FACTORY_APP_PRIVATE_KEY: ${{ secrets.FACTORY_APP_PRIVATE_KEY }}
    run: bsf live start --role walkthrough --cap-credits 200
  - name: Prepare walkthrough artifact directories
    shell: bash
    # Through the environment, never pasted into the script: it is text a run wrote.
    env:
      PREVIOUS_VERDICTS: ${{ inputs.previous }}
    run: |
      mkdir -p /tmp/gh-aw/agent/bsf/walkthrough/screenshots
      # The last walkthrough's verdict on each journey, when there was one.
      if [ -n "$PREVIOUS_VERDICTS" ]; then printf '%s\n' "$PREVIOUS_VERDICTS" > /tmp/gh-aw/agent/bsf/walkthrough/previous.json; fi
      # The agent checks its own report with the same code the gate runs
      # (`walkthrough-check --draft`); it sees /tmp/gh-aw/agent, not $RUNNER_TEMP.
      mkdir -p /tmp/gh-aw/agent/bsf/bin
      cp -R "$RUNNER_TEMP/bsf/." /tmp/gh-aw/agent/bsf/bin/
      # The agent's last step is a check of every file it wrote: a Stop hook
      # runs `bsf check`, and a wrong file sends the agent back to fix it.
      printf '%s\n' '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/tmp/gh-aw/agent/bsf/bin/bsf check --role walkthrough --hook"}]}]}}' > /tmp/gh-aw/agent/bsf/claude-settings.json
      # Chromium calls content-autofill.googleapis.com whenever a page has a
      # form (every sign-in page), and the firewall refused it in every
      # walkthrough, so the gate failed on the browser rather than the app.
      # AutofillServerCommunication turns that off. Chromium keeps only the
      # last --disable-features it is given, so this one carries Playwright's
      # own list too (from playwright-core 1.65; a name an older Chromium does
      # not know is ignored), plus any the repo's config already disables.
      # gh-aw drops Playwright launch args, but the Playwright CLI reads this
      # file from the working folder; a repo's own config is kept and extended.
      node --input-type=module -e '
        import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
        const file = ".playwright/cli.config.json";
        const cfg = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
        cfg.browser ??= {};
        cfg.browser.launchOptions ??= {};
        const playwrights = ["AvoidUnnecessaryBeforeUnloadCheckSync", "DestroyProfileOnBrowserClose", "HttpsUpgrades",
          "HttpsFirstBalancedModeAutoEnable", "LensOverlay", "MediaRouter", "PaintHolding", "ThirdPartyStoragePartitioning",
          "AvoidCorsURLLoaderRestartOnRedirect", "TcpPortRandomizationWin", "OptimizationHints", "NetworkTimeServiceQuerying",
          "AimEnabled", "PreconnectToSearch", "msForceBrowserSignIn", "msEdgeUpdateLaunchServicesPreferredVersion"];
        const flag = "--disable-features=";
        const args = cfg.browser.launchOptions.args ?? [];
        const theirs = args.filter((a) => a.startsWith(flag)).flatMap((a) => a.slice(flag.length).split(","));
        const features = [...new Set([...playwrights, ...theirs, "AutofillServerCommunication"].filter(Boolean))];
        cfg.browser.launchOptions.args = [...args.filter((a) => !a.startsWith(flag)), flag + features.join(",")];
        mkdirSync(".playwright", { recursive: true });
        writeFileSync(file, JSON.stringify(cfg, null, 2));
      '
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
  - name: Start the sandbox and serve the app on the runner
    shell: bash
    env:
      FACTORY_SANDBOX_ENV: ${{ secrets.FACTORY_SANDBOX_ENV }}
    run: bsf sandbox start --serve --always-host
  # The browser runs on the runner beside the app, outside the agent's
  # firewall, so the walkthrough reaches whatever the app's pages call with no
  # host list (factory.yaml sandbox.open_network). Its config keeps the launch
  # settings written above.
  - name: Run the browser on the runner
    shell: bash
    run: bsf browser serve

post-steps:
  # First, so the check and the status comment say the step ended before
  # anything slower runs.
  - name: Stop the live reporter
    if: always()
    shell: bash
    run: bsf live stop
  # The firewall writes its log as root. A copy the runner can read is what
  # the gate checks the report against, and what `bsf setup boot` downloads.
  - name: Copy the firewall's log where the check can read it
    if: always()
    shell: bash
    run: |
      log=/tmp/gh-aw/sandbox/firewall/logs/audit.jsonl
      mkdir -p /tmp/gh-aw/agent/bsf/walkthrough
      if [ -r "$log" ]; then cp "$log" /tmp/gh-aw/agent/bsf/walkthrough/audit.jsonl
      elif [ -e "$log" ]; then sudo cp "$log" /tmp/gh-aw/agent/bsf/walkthrough/audit.jsonl && sudo chmod a+r /tmp/gh-aw/agent/bsf/walkthrough/audit.jsonl
      else echo "no firewall log at $log"; fi
  # Runs before the upload, so requests.jsonl and egress.json, which it writes
  # beside the report, go up with the screenshots.
  - name: Verify the walkthrough against what was recorded
    id: verify
    if: always()
    shell: bash
    run: bsf sandbox walkthrough-check --file /tmp/gh-aw/agent/bsf/walkthrough/report.json --dir /tmp/gh-aw/agent/bsf/walkthrough --firewall /tmp/gh-aw/agent/bsf/walkthrough/audit.jsonl
  # The app's own log, secrets redacted (sandbox start left their values beside
  # it, on the runner), so a 500 the page saw can be traced from the boot's files.
  - name: Keep the end of the app's log beside the report
    if: always()
    shell: bash
    run: bsf sandbox app-log --out /tmp/gh-aw/agent/bsf/walkthrough/app.log || true
  - name: Upload the Stage 2 Playwright walkthrough report and screenshots
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: setup-boot-walkthrough
      path: /tmp/gh-aw/agent/bsf/walkthrough
      if-no-files-found: ignore
---

{{#runtime-import .github/bsf/factory-setup-walkthrough.md}}
