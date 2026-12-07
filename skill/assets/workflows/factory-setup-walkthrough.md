---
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
strict: false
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
  - name: Let the firewall reach the hosts this repo's manifest lists
    shell: bash
    env:
      FACTORY_EGRESS_MANIFEST: .factory/sandbox/manifest.json
    run: |
      node --input-type=module << 'EOF'
      import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
      import { spawnSync } from "node:child_process";

      /**
       * Hosts from a sandbox manifest that the firewall will accept.
       *
       * A match-all domain is rejected when the agent starts, so `*` and
       * `*.*` are dropped. What remains is merged into the compiled allow
       * list. The template itself never names a vendor.
       *
       * manifestPath: path to `.factory/sandbox/manifest.json`. Missing or
       * unreadable files yield an empty list.
       */
      function egressHosts(manifestPath) {
        if (!existsSync(manifestPath)) return [];
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
        const listed = Array.isArray(manifest.egress) ? manifest.egress : [];
        return listed.filter((host) => typeof host === "string" && host !== "*" && host !== "*.*" && /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host));
      }

      const hosts = egressHosts(process.env.FACTORY_EGRESS_MANIFEST ?? "").join(",");
      if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `FACTORY_EGRESS_HOSTS=${hosts}\n`);
      const awf = "/usr/local/bin/awf";
      const real = "/usr/local/bin/awf.real";
      if (!existsSync(awf)) {
        console.log("AWF is not installed yet; the compiled allow list stands");
        process.exit(0);
      }
      const wrapper = `#!/bin/bash
      set -euo pipefail
      config=""
      prev=""
      for arg in "$@"; do
        if [ "$prev" = "--config" ]; then config="$arg"; fi
        prev="$arg"
      done
      if [ -n "\${FACTORY_EGRESS_HOSTS:-}" ] && [ -n "$config" ] && [ -f "$config" ]; then
        FACTORY_EGRESS_CONFIG="$config" node --input-type=module -e '
          import { readFileSync, writeFileSync } from "node:fs";
          const path = process.env.FACTORY_EGRESS_CONFIG;
          const extra = (process.env.FACTORY_EGRESS_HOSTS || "").split(",").map((s) => s.trim()).filter(Boolean);
          const cfg = JSON.parse(readFileSync(path, "utf8"));
          cfg.network = cfg.network || {};
          const have = new Set(cfg.network.allowDomains || []);
          for (const host of extra) have.add(host);
          cfg.network.allowDomains = [...have];
          writeFileSync(path, JSON.stringify(cfg));
        '
      fi
      exec /usr/local/bin/awf.real "$@"
      `;
      writeFileSync("/tmp/awf-wrap", wrapper.split("\n").map((line) => line.trimStart()).join("\n"));
      chmodSync("/tmp/awf-wrap", 0o755);
      if (!existsSync(real)) {
        const moved = spawnSync("sudo", ["mv", awf, real], { stdio: "inherit" });
        if (moved.status !== 0) process.exit(moved.status ?? 1);
      }
      const copied = spawnSync("sudo", ["cp", "/tmp/awf-wrap", awf], { stdio: "inherit" });
      if (copied.status !== 0) process.exit(copied.status ?? 1);
      const marked = spawnSync("sudo", ["chmod", "+x", awf], { stdio: "inherit" });
      if (marked.status !== 0) process.exit(marked.status ?? 1);
      EOF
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

# Setup Playwright Journey Walkthrough

You are verifying a freshly booted private copy of this repository during setup
by actually opening the running web application in Playwright Chromium, loading
its pre-minted test session, and clicking through every user journey on the
finish line.

## 1. Read the running sandbox details and journey list

1. Read `/tmp/gh-aw/agent/bsf/app.json`.
   - `url` is the running app forwarded from the runner (`http://host.docker.internal:8787/...`). Do **not** start a second copy of the app or edit repo files.
   - `session_file`, when non-null, holds the Playwright storage state minted by the manifest's `sign_in` command (typically `/tmp/gh-aw/agent/bsf/session.json`).
   - If `session_file` is null and `sign_in_problem` is non-null, record that exact failure in your report if any journey requires sign-in.
2. Read `.factory/definition/context/feature-map.md` (if present) and `.factory/sandbox/manifest.json` (`app_url`, `capabilities`, `dependencies`, `sign_in`) to determine every user journey on the finish line.
3. Write the report skeleton, with every journey already named, before you open a page:

   ```bash
   /tmp/gh-aw/agent/bsf/bin/bsf sandbox walkthrough-check --template --file /tmp/gh-aw/agent/bsf/walkthrough/report.json
   ```

   Fill that file in as you go rather than writing a new one at the end.

## 2. Open the app in Playwright Chromium and verify real rendering & auth

1. If `session_file` is set in `/tmp/gh-aw/agent/bsf/app.json`, load it before visiting any authenticated route:

   ```bash
   playwright-cli state-load /tmp/gh-aw/agent/bsf/session.json
   ```

   Never try to interactively log in through an external identity provider UI (CAPTCHAs, MFA, personal accounts).
2. Open the app `url` in Playwright and verify it truly rendered:
   - Check that the root UI mounted and is not a blank page, error boundary, or stuck behind an unexpected login wall for ANY auth provider (whether third-party or custom).
   - Capture any uncaught `pageerror`, fatal browser console errors, or failed 4xx/5xx/network requests for the app's own assets or `/api` backend endpoints — even if the frontend catches and hides the error behind a fallback UI.

## 3. Click through EVERY finish-line journey, verify backend fidelity, and capture screenshots

Drive each journey one by one in Chromium. **Judge each journey against its
own text and nothing else:** a journey passes when what it says happens
happens. Whatever else you notice goes in `fidelity_audit`, which is reported
beside the verdict and never decides it.
- If `/tmp/gh-aw/agent/bsf/walkthrough/previous.json` exists, read it first.
  It holds the last walkthrough's verdict on each journey. When your verdict on
  a journey differs from it, say in that journey's `observed` what you saw that
  explains the change. A verdict that flips with nothing changed is noise.
- Navigate and interact with the real UI (click buttons/links, fill forms, submit actions, reload to verify persistence when the journey asks for it).
- **Backend persistence:** when a journey's text asks for a saved change, make it in the UI, reload, and confirm the change came back from the backend; that is part of the journey. When no journey asks but the app has a database, try one mutation anyway and report what you found in `fidelity_audit.backend_mutations_verified` or `fidelity_audit.defeatist_gaps`.
- **Audit backing services & stubs:** confirm declared backing services (queues, object stores, workers, caches) and any local stateful stubs respond cleanly when exercised, and report any hollow/broken backend integration in `fidelity_audit.defeatist_gaps`.
- Verify the real observable outcome (new/updated UI state, saved record, API response, or caught side effect).
- Save a full-page PNG screenshot for every UI journey under:
  `/tmp/gh-aw/agent/bsf/walkthrough/screenshots/<slug>.png`
  (use a short lowercase alphanumeric/hyphen filename, e.g. `screenshots/dashboard-overview.png`).
- Record a video of the journeys too. It is what the person reads first on
  the setup pull request and the dashboard, because it shows the app really
  running. Start it before the first journey and stop it after the last:
  `playwright-cli video-start /tmp/gh-aw/agent/bsf/walkthrough/recordings/journeys.webm`
  then `playwright-cli video-stop` before you close the browser. A missing
  video does not fail the walkthrough; a missing screenshot does.
- A journey that depends on something the manifest lists under
  `capabilities.not_exercised` (by its `what` or its `paths`) is not driven
  past that point: open the page, stop before the action that needs it, save
  the screenshot, and set `"ok": false` with `"not_exercised"` holding that
  item's `what`, word for word. The gate reports such a journey and does not
  fail it. It refuses any `not_exercised` the manifest does not declare, so
  never use it to excuse something that broke.
- Do **not** invent or skip a journey. If a journey breaks (blank screen, auth bounce to any login screen, broken button, 500 API response, hydration crash), still save a screenshot of the broken state so the setup agent can see it, mark that journey `"ok": false` with the exact diagnosis in `"error"`, and set the overall `"verdict"` to `"fail"`.

## 4. Write the structured report

Write `/tmp/gh-aw/agent/bsf/walkthrough/report.json` with **exactly** this JSON shape:

```json
{
  "schema": "setup-walkthrough/1",
  "verdict": "pass",
  "summary": "Plain-English summary of every journey clicked through and any issues found.",
  "console_errors": [],
  "failed_requests": [],
  "accounted": [
    { "what": "GET /api/me 401", "seen_by_person": "nothing: the signed-out home page asks the user to sign in" }
  ],
  "fidelity_audit": {
    "services_verified": ["postgres", "inngest"],
    "backend_mutations_verified": ["Created item on /dashboard and confirmed it persisted after reload"],
    "stubs_exercised": [],
    "defeatist_gaps": []
  },
  "journeys": [
    {
      "name": "Short journey name",
      "signed_in": true,
      "ok": true,
      "steps_taken": [
        "Loaded session.json and opened /dashboard",
        "Clicked Create Item, filled title, and submitted",
        "Reloaded page and confirmed item persisted"
      ],
      "observed": "Dashboard rendered with test user and created item persisted across reload.",
      "screenshot": "screenshots/create-item.png",
      "error": null
    }
  ]
}
```

Rules for `report.json`:
- Every list is a list of **strings**. `console_errors` holds each message exactly as the console printed it; `failed_requests` holds lines like `"GET /api/me 401"`, never objects.
- Every request the app answered with 400 or more, every console error, and every host the firewall refused needs one line in `accounted`: `{"what": "<the exact key>", "seen_by_person": "<what a person using the page sees because of it>"}`. The key is `METHOD PATH STATUS` for a request (query values dropped, as in `/tmp/gh-aw/agent/bsf/requests.jsonl`), the message itself for a console error, and `denied host HOST` for a refused host. A handled 401 on a signed-out page is fine once it is accounted for; you do not need to argue it.
- What is fatal: a 5xx from the app, or a script or stylesheet that failed to load. Accounting for those does not make the walkthrough pass; set the journey `"ok": false` and say what broke.
- A journey may carry `"not_exercised": "<the manifest's what>"` (see section 3); leave the key out otherwise.
- Do not repeat in `defeatist_gaps` what `capabilities.not_exercised` in the manifest already declares. That list says what the sandbox does not cover; the gaps list is for what you found broken or hollow.
- Before you finish, run the same check the gate runs and fix the report until it prints no error:

  ```bash
  /tmp/gh-aw/agent/bsf/bin/bsf sandbox walkthrough-check --draft --file /tmp/gh-aw/agent/bsf/walkthrough/report.json --dir /tmp/gh-aw/agent/bsf/walkthrough
  ```

  It reads the app's request log the runner mirrors into `/tmp/gh-aw/agent/bsf/requests.jsonl` every few seconds, so run it again after your last click.
- `screenshot` must be a path **relative** to `/tmp/gh-aw/agent/bsf/walkthrough/` (for example `"screenshots/create-item.png"`), and the file must actually exist and be non-empty on disk.
- `verdict` may be `"pass"` **only** when every journey has `"ok": true`, the app genuinely rendered without fatal browser console errors, and every UI journey saved a real screenshot. Otherwise set `"verdict": "fail"`.
- Never print raw secret values into `report.json` or logs.
- End your run with one `noop` safe output summarizing the verdict and number of journeys checked.
