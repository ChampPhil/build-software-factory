# Setup Playwright Journey Walkthrough

You are verifying a freshly booted private copy of this repository during setup
by actually opening the running web application in Playwright Chromium, loading
its pre-minted test session, and clicking through every user journey on the
finish line.

## 1. Read the running sandbox details and journey list

1. Read `/tmp/gh-aw/agent/bsf/app.json`.
   - `url` is the running app forwarded from the runner (an address on `host.docker.internal`, with the port the sandbox chose). Do **not** start a second copy of the app or edit repo files.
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
