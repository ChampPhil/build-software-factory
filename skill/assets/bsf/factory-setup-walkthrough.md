# Setup Journey Walkthrough

You are verifying a freshly booted private copy of this repository during setup
by actually using the running product, the way its users do, through each way
people reach it, and going through every user journey on the finish line.

## 1. Read the running sandbox details and journey list

1. Read `/tmp/gh-aw/agent/bsf/app.json`.
   - `url` is the running app forwarded from the runner (an address on `host.docker.internal`, with the port the sandbox chose). Do **not** start a second copy of the app or edit repo files.
   - `session_file`, when non-null, holds the browser sign-in state minted by the manifest's `sign_in` command (typically `/tmp/gh-aw/agent/bsf/session.json`).
   - If `session_file` is null and `sign_in_problem` is non-null, record that exact failure in your report if any journey requires sign-in.
2. Read `.factory/definition/context/feature-map.md` (if present) and `.factory/sandbox/manifest.json` (`use.ways`, or `app_url` when only a web address exists; also `capabilities`, `dependencies`, `sign_in`) to determine every user journey on the finish line and every way the product is used. Read `.factory/sandbox/how-to-use.md` when it exists.
3. Write the report skeleton, with every journey already named, before you start:

   ```bash
   /tmp/gh-aw/agent/bsf/bin/bsf sandbox walkthrough-check --template --file /tmp/gh-aw/agent/bsf/walkthrough/report.json
   ```

   Fill that file in as you go rather than writing a new one at the end.

## 2. Use the product through each way and verify it really works

Go through every way in `use.ways` in turn. When the manifest has only a web address, the one way is the page at `url`. For each way, use it as `how-to-use.md` says. Verify it truly works: it starts, it answers, and what it shows or prints is real, not a blank result, an error, or a stand-in answer that hides a failure.

When a way is a web page, follow the web page steps in `how-to-use.md`: load the saved sign-in state with `playwright-cli state-load /tmp/gh-aw/agent/bsf/session.json`, open `url`, check the page's root element rendered, and capture uncaught page errors, console errors and failed requests to the app's own files or backend. Never log in through an outside identity provider's page (CAPTCHAs, second steps, personal accounts).

## 3. Go through EVERY finish-line journey, verify backend fidelity, and save proof

Do each journey one by one. **Judge each journey against its
own text and nothing else:** a journey passes when what it says happens
happens. Whatever else you notice goes in `fidelity_audit`, which is reported
beside the verdict and never decides it.
- If `/tmp/gh-aw/agent/bsf/walkthrough/previous.json` exists, read it first.
  It holds the last walkthrough's verdict on each journey. When your verdict on
  a journey differs from it, say in that journey's `observed` what you saw that
  explains the change. A verdict that flips with nothing changed is noise.
- Use the real product: click, type, run the command, call the endpoint, submit the action, and run it again to verify persistence when the journey asks for it.
- **Backend persistence:** when a journey's text asks for a saved change, make it, look again, and confirm the change came back from the backend; that is part of the journey. When no journey asks but the product has a database, try one mutation anyway and report what you found in `fidelity_audit.backend_mutations_verified` or `fidelity_audit.defeatist_gaps`.
- **Audit backing services & stubs:** confirm declared backing services (queues, object stores, workers, caches) and any local stateful stubs respond cleanly when exercised, and report any hollow/broken backend integration in `fidelity_audit.defeatist_gaps`.
- Verify the real observable outcome (new/updated state, saved record, response, or caught side effect).
- Save one proof file for every journey, of the kind the journey's way says in its `proof` (a screenshot, a recording, a captured output, a log), under:
  `/tmp/gh-aw/agent/bsf/walkthrough/screenshots/<slug>.<ext>`
  (use a short lowercase alphanumeric/hyphen filename, e.g. `screenshots/dashboard-overview.png`). A web page way asks for a full-page PNG.
- Record a video of the journeys too when a way is something to watch. It is what the person reads first on
  the setup pull request and the dashboard, because it shows the product really
  running. For a web page, start it before the first journey and stop it after the last:
  `playwright-cli video-start /tmp/gh-aw/agent/bsf/walkthrough/recordings/journeys.webm`
  then `playwright-cli video-stop` before you close the browser. A missing
  video does not fail the walkthrough; a missing proof file does.
- A journey that depends on something the manifest lists under
  `capabilities.not_exercised` (by its `what` or its `paths`) is not driven
  past that point: go as far as you can, stop before the step that needs it, save
  the proof, and set `"ok": false` with `"not_exercised"` holding that
  item's `what`, word for word. The gate reports such a journey and does not
  fail it. It refuses any `not_exercised` the manifest does not declare, so
  never use it to excuse something that broke.
- Do **not** invent or skip a journey. If a journey breaks (blank screen, a bounce to a login screen, a broken button, a failing command, a 500 response, a crash), still save proof of the broken state so the setup agent can see it, mark that journey `"ok": false` with the exact diagnosis in `"error"`, and set the overall `"verdict"` to `"fail"`.

## 3b. Answer every runtime check, on every part of the product

The repository keeps a list of runtime checks: things that must always be done
and must always hold on one part of the product. The report skeleton from
section 1 already has one row in `runtime_checks` for each check on each part,
with `do` (what to do in the running product) and `must_be_true` (what must hold
afterwards). It has no rows when the repository has no runtime check; then skip
this section.

For every row, do exactly what `do` says on that part, in the running product, then
look at what happened. Answer with one word in `answer`:
- `holds`: you did it and every item in `must_be_true` was true. In `seen`,
  say in plain words what you did and what you saw.
- `broken`: you did it and something in `must_be_true` was false. In `seen`,
  say what a person using the product would see go wrong. Save proof of the
  broken state and give its path in `screenshot`.
- `not_checked`: you could not do it. In `seen`, say the real reason. If the
  manifest lists the thing that stopped you under `capabilities.not_exercised`,
  also set `"not_exercised"` to that item's `what`, word for word. Any other
  reason fails the walkthrough.

Never answer `holds` without doing the steps. Never leave a row out, and never
change `id` or `part`. A row that is `broken` or `not_checked` for a reason the
recipe does not declare fails the walkthrough, because the private copy is not
finished until every runtime check holds. Do not edit the repository to make a
check pass.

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
  "runtime_checks": [
    {
      "id": "the-check-id-from-the-skeleton",
      "part": "the part of the product from the skeleton",
      "answer": "holds",
      "seen": "Opened the page, did what the check says, and every item that must be true was true.",
      "screenshot": "screenshots/checkout-runtime.png"
    }
  ],
  "fidelity_audit": {
    "services_verified": ["database", "job queue"],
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
- `runtime_checks` has one row for every row in the skeleton, answered as section 3b says. `screenshot` is optional on a row; when given it must exist and be non-empty.
- A journey may carry `"not_exercised": "<the manifest's what>"` (see section 3); leave the key out otherwise.
- Do not repeat in `defeatist_gaps` what `capabilities.not_exercised` in the manifest already declares. That list says what the sandbox does not cover; the gaps list is for what you found broken or hollow.
- Before you finish, run the same check the gate runs and fix the report until it prints no error:

  ```bash
  /tmp/gh-aw/agent/bsf/bin/bsf sandbox walkthrough-check --draft --file /tmp/gh-aw/agent/bsf/walkthrough/report.json --dir /tmp/gh-aw/agent/bsf/walkthrough
  ```

  It reads the app's request log the runner mirrors into `/tmp/gh-aw/agent/bsf/requests.jsonl` every few seconds, so run it again after your last click.
- `screenshot` holds the one proof file of a journey, whatever its kind, and must be a path **relative** to `/tmp/gh-aw/agent/bsf/walkthrough/` (for example `"screenshots/create-item.png"`), and the file must actually exist and be non-empty on disk.
- `verdict` may be `"pass"` **only** when every journey has `"ok": true`, every runtime check `holds` (or is declared not exercised), the product genuinely worked, and a web page rendered without fatal browser console errors, and every journey saved the proof file its way asks for. Otherwise set `"verdict": "fail"`.
- Never print raw secret values into `report.json` or logs.
- End your run with one `noop` safe output summarizing the verdict, the number of journeys checked and the number of runtime checks that hold.
