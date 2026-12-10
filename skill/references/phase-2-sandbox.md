# Make the app runnable in a private copy

These are your notes. The person does not hear a phase number, a file name,
the word freeze, or the word tier.

Nothing here runs on the person's machine. You do not invent a thinner finish
line than the one below. A note inside the sandbox that says to add no tools
does not cancel later checkers.

## Done

Done when the pull request contains all of this, and every journey on the
journey list has been driven on the running app. The journey list is the
things a person does. It is not the folder map.

- The app's database is rebuilt on every boot from a seed, in a private data
  directory. That seed already holds the records each journey needs: the
  users, workspaces, and sample records the screen has to already have, or
  the screen never appears. A missing precondition belongs in the seed. Do
  not shorten a journey to make the boot pass. Do not drop a journey to make
  the boot pass.
- Prefer a vendor's test mode (Clerk dev, Stripe test) when a test-mode
  secret exists. Use a local stub only when it does not. No production keys.
  Ask once for a test-mode secret. They paste it on GitHub, not in the chat.
  Objects this run created at a vendor are cleaned up as a best effort. If
  that cleanup cannot finish, say so and continue. Do not stall setup, and
  do not stall a later sandbox pull request, on a vendor leftover.
- While a run is going, an agent may arrange the case under test: an extra
  row, a declined Stripe test card, a Clerk test user. That arrangement is
  scratch. It is for this run only. It is not written into the shared
  launch. The proof of a scratched run says what was added. The shared
  launch must perform every listed journey with no scratch. After the run,
  the app database is rebuilt from the seed. A leftover vendor object is
  not the only way into a screen.
- The writer checks every change on the running app before the next change.
  A change that was not clicked there is not done.
- The verifier gets a fresh boot, checked out to the pull request, with the
  app database rebuilt from the seed. It signs in as a test user and clicks
  the journeys the change touches. The writer's clicks do not replace that
  pass.
- Proof on the pull request: a screenshot, the side effect (a row or a sent
  message), and at least one diagram. An on-screen "saved" is not that
  proof. Ask for a video of the change working whenever there is anything
  to watch: it is the proof a reviewer trusts most, and the dashboard plays
  it. Its absence never fails a gate.
  The files are attached to the pull request.
- The test command is the repository's own suite. Deselecting or ignoring
  tests to go green means this phase is not done. The coverage floor is the
  coverage that suite measured. A floor of 0 while tests exist means this
  phase is not done.
- A public page, or an unclaimed-workspace token, is not the finish line
  unless the feature map has no further journey. An unclaimed-workspace
  token is one step inside a journey when that journey is on the map.
- Do not freeze a partial trial. A trial that only renders a public page is
  a failed setup. Repair the recipe and rerun until the journeys have been
  driven. The disk is saved. Running processes are not. Later runs start
  from that disk and start the app again.
- The gate reads the sandbox recipe in the pull request, not only the copy
  on the default branch. Do not merge to the default branch just so a check
  can see the recipe.
- The factory does not hand the person a pull request that is red on its
  own checks. Repair the change, or the check, until those checks are green.

The pull request is not cleared when the start check fails, when a journey
was skipped, when the diagram is missing, or when the only evidence is a
screenshot of the public page.

A sandbox-only pull request does not finish this phase. The same pull
request also has to carry the checkers and the switch-on, or a later pull
request in the same setup does, before you call setup finished. Do not
postpone the checkers. If the cloud job dies at the last lock-in step,
repair the recipe and rerun. Do not build a thinner pull request by hand
and move on. Do not cancel a second factory-setup run that still has to
commit the checkers.

## When the GitHub boot starts (local-first setup)

During initial interactive setup, **you** (the local setup agent) author
the journeys and the sandbox recipe (`.factory/sandbox/manifest.json`
plus seed/sign-in/probes) directly on the setup branch (`factory/setup`).
The guardrails come next (`phase-3-guardrails.md`), also written by you.
Do not dispatch cloud `factory-setup.yml`, `factory-setup-journeys.yml`,
or `factory-setup-recipe.yml` for initial setup —
`factory-setup-recipe.yml` is kept only for post-setup unattended amendments.

The deterministic GitHub boot (`factory-setup-boot.yml`) starts only after
the Anthropic secret exists, the GitHub App is installed on this repository,
and the development environment is saved. A bootstrap pull request merging
must not start a cloud setup run. You may run fast local static, syntax,
and unit checks when tools already exist on the machine, then push your
setup branch and boot on GitHub with zero LLM calls:

```
bsf setup boot
```

It dispatches the boot on your branch, waits, downloads what the run
uploaded into `.factory/setup/boots/<run-id>/`, records the boot and prints
what happened. `--until STAGE` stops the trial after that stage while you fix
an early one.

## How you get there

1. **Bootstrap.** `node scripts/install-factory.mjs --into <checkout>` on a
   branch. Before you open the pull request, run `bsf prose-budget` in that
   checkout. The command fails only when this branch made an always-loaded
   file larger and that file is over the cap. A file the owners already
   wrote, which this branch did not grow, is not a failure. Do not shorten
   it, and do not move their rules into another file to get under a cap
   they were already over. If the command fails, this branch grew the file.
   Consolidate that growth on this same branch: merge lines that say the
   same thing, drop what no longer holds, or move a section this branch
   added into a file that is read only when a task needs it. Do not delete
   a product rule to get under the cap.

   Open the bootstrap pull request with the body the installer wrote. It
   prints the file's path (`bootstrap-pr.md` in the computer's temporary
   folder, so it cannot be committed by accident). Do not compose that body
   yourself.

   ```
   gh pr create --title "Install the software factory" --body-file <the path it printed>
   ```

   Merging it does not start the long job. If the person is merging setup
   pull requests by hand, surface the pull request link in visible chat text
   asking them to merge it, and in the same turn run
   `node scripts/wait-for.mjs pr-merged <number>` and wait until it exits 0
   (do not end your turn). Do not tell them to come back and say they merged.
   If setup pull requests merge on their own, merge this one when its checks
   are green, and still watch until it has merged.

2. **Research first.** Start a separate research agent (a subagent in the
   person's checkout) with `.github/bsf/factory-setup-researcher.md` as its
   instructions. It is read-only for the repository, it may run the product's
   own start and test commands on this machine, and it reads the names of
   settings, never their values. It writes `.factory/sandbox/research.md`
   with seven sections: what the product is, how it is started today, how it
   is checked today (each item marked adopt, repair or build new), what it
   needs from outside, what takes time or depends on chance, where each
   journey really lives, and what it could not find. Wait for that file.
   Nothing below starts until it exists. Do not look for a website: the
   researcher looks for how this product is used, whatever it is (a site, a
   command-line tool, a library, a job, an app).

3. **Author the journeys and high-fidelity recipe locally, then boot on GitHub.** Read
   `research.md` first: it is where the start command, Compose files,
   migrations, and seed were found. Write
   the feature map of the main journeys, from the user's side, with the
   steps and the traps. Put what must run only once on fresh data
   (migrations, creating a bucket or a queue) in `commands.warm_up`, and the
   records the journeys need in `commands.seed`, which must be safe to run
   again. Prefer installs inside the repository (a virtual environment or
   `node_modules` in the checkout) over the home folder, for every language:
   the command cache restores both, but an in-repo install is the one a
   fresh runner never has to guess at. Write `.factory/sandbox/manifest.json` following the
   **4-Tier Fidelity Hierarchy** (never recycle a stale offline recipe, drop
   backing containers/workers, or wave away integrations with `"no egress"` /
   `"not needed to render"` / `"third parties not stubbed"`):

   1. **Real local containers & worker processes** — run every backing
      container from `docker-compose*.yml` in `services[]` (with `command`
      and `entrypoint` as needed; probe local service ports via
      `probe.url`, e.g. `http://127.0.0.1:<port>/health`) and run repo
      background workers alongside the web/API servers in `commands.run`.
   2. **Real dev/test keys from `FACTORY_SANDBOX_ENV`** — wire every
      non-machine-only key present in `FACTORY_SANDBOX_ENV` that the repo
      reads via `{ kind: "test_mode", secret: "<NAME>" }`. Never omit an
      available dev key or downgrade it to `inert`.
   3. **Stateful local HTTP/HTTPS stubs** — for any third-party API without
      a dev key in `FACTORY_SANDBOX_ENV`, write a realistic stateful local
      stub under `.factory/sandbox/stubs/<name>/` declaring `hosts`, `port`,
      and `start` so `stubs.ts` intercepts HTTPS/HTTP traffic with its
      run-local CA.
   4. **Last-resort `inert`** — only for third parties with no local
      container, no key in `FACTORY_SANDBOX_ENV`, and genuinely out-of-scope
      interactive vendor UI.

   Write the record's `from_research` list: one line for each finding in
   sections 2 to 5 of `research.md`, with `finding` (the finding's own words),
   `status` (`followed` or `differs`) and `why`. A product with no server is
   still used by someone. Write down how, in the record's `use` field: how its
   users reach it, and for each way (the command line, a library call, a
   scheduled run, an app) what starts it if anything, how to tell it is ready,
   what the agent uses, and what to save as proof. Do not leave `use` empty
   because there is no web address.

   Run `bsf setup research-check` to see that nothing is unanswered, then
   `bsf sandbox secrets --file .factory/sandbox/manifest.json` and
   `bsf sandbox check --file .factory/sandbox/manifest.json` locally (<1s
   pre-flight catching schema, Compose-parity, and anti-defeatism issues)
   plus any fast local syntax/unit checks available, commit, push your setup
   branch, and run `bsf setup boot` (it runs those two checks itself too).

   Bind the server to `0.0.0.0` or `localhost` and set `app_url` to
   `http://localhost:<port>/...` — do not force `-H 127.0.0.1` (some web
   frameworks normalize request URLs to `localhost` and self-proxy loop when
   bound only to `127.0.0.1`). For Python seed or sign-in scripts run by file
   path from the repo root, set `PYTHONPATH=.` and pass a non-default
   `User-Agent` header (or use `httpx` / `requests`) when calling WAF-fronted
   APIs. A directory change sits in a subshell, `(cd dir && cmd)`, so the
   server still starts at the repository root. A type-check is its own
   command, not the start of the server command.

   **Signing in.** `sign_in.command` prints `{"cookies": [...]}` for a
   throwaway test user. Where the app's own endpoint mints a session
   (a credentials callback, a dev token route), call it with `fetch`; that is
   fastest. Where signing in needs a real page, do not write your own browser
   code: use the helper, which opens the path in the runner's installed
   browser, runs your page script, waits for the URL, and prints the cookies
   in the sign-in format:

   ```
   bsf sandbox browser session --open /sign-in --script .factory/sandbox/sign-in-page.mjs --wait-url "**/dashboard" --timeout 60
   ```

   The script's default export receives `{ page, baseUrl, env }` and fills in
   what the page asks for. When the URL never comes, the helper writes the
   page's URL, visible text and a screenshot to `$BSF_SIGN_IN_DIR`, which is
   uploaded with `trial.json`. Whenever sign-in fails, or a signed-in probe
   is refused, `trial.json` carries `sign_in.diagnosis`: for the app and
   each signed-in probe path, the status, the final URL after redirects, the
   title, the first 500 characters of visible text, and a screenshot taken
   with the printed cookies. Read it before changing the sign-in: it shows
   the page the session actually reached.

   The trial runs on a GitHub Actions virtual machine (`ubuntu-latest`) and
   can reach the public internet. With the default open network (the "Open
   network for the app's browser" setting), the app and the browser that
   clicks through it run there too, outside the agent's firewall: there are
   no hosts to collect, so leave `egress` and `egress_refused` empty and do
   not chase refused hosts in the firewall log, which then holds only the
   agent's own commands.

   Only when the owner turned the open network off do the walkthrough and
   the builder's browser run inside the firewall, which rejects a match-all
   domain. Then a host the app calls from inside it, and that was not
   replaced with a local stub, goes in the manifest's `egress` array as a
   hostname, and a host the walkthrough's firewall refused that should stay
   refused (Chromium's own background traffic such as
   `content-autofill.googleapis.com`, or a third party the app works
   without) goes in `egress_refused` as `{"host", "seen_by_person"}`, so the
   next walkthrough gate does not ask about it again. `bsf sandbox egress`
   lists the refused hosts. Secret-backed
   `test_mode` variables stay strictly on the runner host (never written
   into workspace `.agent.env` / `.runtime.env` for untrusted agent
   containers).

4. **Autonomous repair across both boot stages.** `factory-setup-boot.yml`
   runs Stage 1 (`boot`, deterministic zero-LLM `bsf sandbox trial`) and —
   once Stage 1 passes at `renders` — Stage 2 (`walkthrough`, Claude +
   Playwright running on the exact `serveOnHost` + `session.json` verifier
   path to click through every finish-line journey in Chromium and verify
   per-journey screenshots via `bsf sandbox walkthrough-check`). If either
   stage (or any check or workflow) fails, read what `bsf setup boot`
   printed and the files it downloaded into `.factory/setup/boots/<run-id>/`:
   `trial.json` (phases, both attempts of a failing step, the sign-in
   diagnosis), the sign-in folder, and the walkthrough's `report.json`,
   `requests.jsonl` and `egress.json`.
   Read `references/repair.md` and follow it before the edit. Keep every
   stand-in the trial already passed. A wrong fact (a path, a port, the
   command the repo already uses) is a small correction. The same approach
   failing twice, or a dependency this environment cannot provide, is a
   yield of that one dependency: a stateful stub, named under
   `capabilities.not_exercised`, with the rest of the recipe left real.
   A factory failure (a lock mismatch, a match-all domain the firewall
   rejects) is fixed in the workflow, not by stubbing the app. Edit
   `.factory/sandbox/*`, repo code, or `.github/workflows/factory-*.{md,yml}`
   (recompiling with `gh aw compile` after editing a `.md` role) directly
   on your setup branch, commit, push, and run `bsf setup boot` again.
   A failed lock-in stays your job. Repair and rerun until the pull request
   contains the private copy, the checkers, and the switch-on. A hand-built
   pull request of the sandbox alone does not close the run. A sandbox that
   boots, realistic except for one named yield, is ahead of a sandbox that
   never boots.

## The environment is closed

The sandbox gives the app exactly the manifest's variables and nothing from
the runner. A variable the agent missed is absent, so the app fails loudly
instead of quietly reaching something real. A test sets a variable on the
runner and asserts it never arrives.

## No production credentials

A value is the app's own correct configuration, a throwaway service, a
standing test surface, or the name of a test-mode secret. Never a
production key. Never the person's own key. Production data and live
payment keys are never on the machine, and they are never copied into the
test accounts.

If the repository's database URL points at a hosted database, the app gets
a throwaway database instead. The closed environment is a positive list. A
forgotten production value is absent, not inherited.

The pull request lists any step that was proved only on this local boot, so
that boot is described as itself. A step that still needs the remote
environment stays on that list until a run there covers it.

## What the writer and the verifier read

The verification bar stays in the instructions the builder and the verifier
read on every change. Moving it to a side document so a size check passes
is a failed check. A new markdown file the request did not name fails.

They bring the app up from the recipe in the pull request they are judging,
not only from the copy on the default branch. The browser is signed in as
the test user. Where the machine has to mint that session, it hands it over
as a session file the role loads. The browser reaches the app and nothing
else.

## After setup, when a change needs more

A builder or verifier that cannot exercise what a change needs writes a
report: what it needed, which paths, why. That report starts another setup
run from the current recipe. One such change at a time.

- It waits for the product change to merge only when the need comes from
  that change itself. Otherwise it starts at once.
- It may merge on its own when it changes only the sandbox, reaches no new
  host, needs no new secret, and the trial proves at least what the default
  branch already proved. Anything else waits for the person. You still watch
  the pull request. You do not tell them to come back and say they merged.
- After two tries, put it to the person as one issue saying what is missing.

## What to watch for

- **A fake key or a forgetful stub.** If the only proof is that the process
  booted, the integration is not done. Ask once for the test-mode secret.
- **A partial trial treated as success.** Do not save it. Do not open it as
  the pull request you ask them to merge and then postpone the checkers.
- **A check that can only see the default branch.** Do not merge to make
  that check pass. The gate has to read the recipe in the pull request.
- **A red pull request.** Repair it. Do not hand it to the person.
- **Tests turned off to go green.** That means this phase is not done.
- **Services and isolation.** Services run on the runner, on localhost. A
  repository whose private copy needs them gets a weaker isolation level
  than one with none. Tell the person that, in everyday words, and why.
