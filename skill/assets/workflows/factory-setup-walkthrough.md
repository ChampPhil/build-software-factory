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
    secrets:
      ANTHROPIC_API_KEY:
        required: true
      FACTORY_SANDBOX_ENV:
        required: false

engine:
  id: claude
  model: ${{ inputs.model }}
  env:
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
    allow-host-ports: [8787, 8788, 8789, 8790, 8791, 8792, 8793]
    mounts:
      - ${{ github.workspace }}:/workspace:rw

timeout-minutes: 30
# A ceiling per walkthrough run, in gh-aw AI credits (1 credit = $0.01).
max-ai-credits: 200
max-daily-ai-credits: 50000

tools:
  bash: [":*"]
  playwright:

safe-outputs:
  noop:
    report-as-issue: false
  threat-detection:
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
    run: |
      mkdir -p /tmp/gh-aw/agent/bsf/walkthrough/screenshots
  - name: Start the sandbox and serve the app on the runner
    shell: bash
    env:
      FACTORY_SANDBOX_ENV: ${{ secrets.FACTORY_SANDBOX_ENV }}
    run: bsf sandbox start --serve --always-host

post-steps:
  - name: Upload the Stage 2 Playwright walkthrough report and screenshots
    if: always()
    uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4
    with:
      name: setup-boot-walkthrough
      path: /tmp/gh-aw/agent/bsf/walkthrough
      if-no-files-found: ignore
  - name: Verify the walkthrough report and screenshots
    shell: bash
    run: bsf sandbox walkthrough-check --file /tmp/gh-aw/agent/bsf/walkthrough/report.json --dir /tmp/gh-aw/agent/bsf/walkthrough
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

Drive each journey one by one in Chromium:
- Navigate and interact with the real UI (click buttons/links, fill forms, submit actions, reload to verify persistence when applicable).
- **Prove real backend persistence (not just static pixels):** when the app has a database or backend API, execute at least one real UI mutation (create/update/toggle a record), reload the page, and confirm the persisted change returns from the backend.
- **Audit backing services & stubs:** confirm declared backing services (queues, object stores, workers, caches) and any local stateful stubs respond cleanly when exercised, and report any hollow/broken backend integration in `fidelity_audit.defeatist_gaps`.
- Verify the real observable outcome (new/updated UI state, saved record, API response, or caught side effect).
- Save a full-page PNG screenshot for every UI journey under:
  `/tmp/gh-aw/agent/bsf/walkthrough/screenshots/<slug>.png`
  (use a short lowercase alphanumeric/hyphen filename, e.g. `screenshots/dashboard-overview.png`).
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
- `screenshot` must be a path **relative** to `/tmp/gh-aw/agent/bsf/walkthrough/` (for example `"screenshots/create-item.png"`), and the file must actually exist and be non-empty on disk.
- `verdict` may be `"pass"` **only** when every journey has `"ok": true`, the app genuinely rendered without fatal browser console errors, and every UI journey saved a real screenshot. Otherwise set `"verdict": "fail"`.
- Never print raw secret values into `report.json` or logs.
- End your run with one `noop` safe output summarizing the verdict and number of journeys checked.
