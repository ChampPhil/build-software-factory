# Setup

Use test credentials for the sandbox. Ask the owner to store them in the repository sandbox secret without posting the values. The factory rejects recognized live key formats.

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
it back. Do not boot the app. Do not write `manifest.json` or stubs.
Ignore `previous/`.

**One new journey** — `"focus":"one-journey"`. Write `manifest.json` and
`new-journey.json` (`{"schema":"new-journey/1","journey":{...}}` with the
four journey fields plus `how_the_sandbox_tests_it` and `check`). The
existing launch must drive this one journey: seed it if the seed does not
already, and add the clicks. Do not drop a journey that is already there. If
it needs a new secret or a new outside account, write the name in `episode`
and do not invent the value. Do not write guardrails.

**The recipe** — `"focus":"recipe"`. Write `manifest.json` and
`recipe-journeys.json`. The amend lists the saved journeys under `journeys`.
`recipe-journeys.json` is `{"schema":"recipe-journeys/1","tests":{}}` with
exactly one entry per saved journey name, each
`{"how_the_sandbox_tests_it":"...","check":"..."}`. Do not drop, rename, or
add a journey. `check` is the name of a `dependencies` entry whose probe
shows the journey was clicked; empty only when this recipe starts no server.

Then do these in order, and do not write guardrails:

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
   Do not invent a website for it. Leave `commands.run` and `app_url` null.
   Someone still uses it: write how in `use` (see "How the product is used").

**An amendment** — `"focus":"amendment"`. Write `manifest.json`. Context files
as needed. Do not write guardrails. The last failure, if any, is in the
amend under `last_failure`.

The boot trial runs on the runner, which can reach the public internet.
With the default open network (`sandbox.open_network` in the factory's
settings), the app and any browser the walkthrough and builder drive run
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
is replaced by something this boot starts. Names that the code bundled for a browser reads are set for the build, not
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
and redirect protocol checks, and Stage 2 verifies the running product.

`previous/` may contain `seed-round-0`. That is an empty earlier round, not a
design. Read `trial.json` in the amend when it is there: it is the last boot.

## What to produce

On the recipe, one-journey, and amendment jobs, also write these. The journey
list job does not.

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
{ "name": "Database", "kind": "database", "stand_in": "service",
  "probe": { "path": "/teams/varsity-soccer", "signed_in": true, "expect_text": "Roster" },
  "why": "team pages read follows and users from it" }
```

`stand_in` is how the sandbox stands in for it, highest fidelity first:
a `service` you run; `test_mode` (real dev key from `FACTORY_SANDBOX_ENV`);
a `session` (sign-in, below); a stateful local `stub`; `inert` last. `probe`
is either an app-origin request (`path`) or a direct loopback service request
(`url`, e.g. `http://127.0.0.1:<port>/health`)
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
{ "cookies": [{ "name": "<the app's session cookie>", "value": "…", "httpOnly": true, "sameSite": "Lax" }] }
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
start and show its main screen (or at least one way in `use` will be ready), `build_and_test` if it will build and test but
not start, `static` if neither. Set `app_url` to the page a person would land
on. Bind the server on `0.0.0.0` or `localhost`, and set `app_url` to the
same host the app listens on, as `http://localhost:<port>/...`. Any `cd` in `commands.build` or `commands.run` sits in a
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

## How the product is used

Write `use` in the manifest: how people (or other programs) reach the product,
found by reading it. It is `{ "how_users_reach_it": "plain words", "ways": [...] }`.
Each way is `{ "name", "start", "ready_when", "reach", "tools", "proof" }`:
`start` is the command that starts it, or null when nothing needs starting
(a way reached at a web address must have one: the trial starts nothing else,
and `commands.run` is not used once ways are written). Let it print its logs
to the terminal, not to a file: the trial shows that output when the product
does not come up, and cannot see a file;
`ready_when` is a command that exits 0 once it can be used; `reach` is what
the agent uses (an address, a command, a file); `tools` are the commands the
agent drives it with; `proof` is what to save as proof and the command that
saves it. A web address with no `use` is read as one way: started by
`commands.run`, ready when the address answers, driven with a browser, proved
by a screenshot. Also write `.factory/sandbox/how-to-use.md`, plain steps for
each way. When a way is a web page, start from the ready-made text in
`skill/references/ways/web.md`.

## Coverage and checkers the gates run

The gates measure diff coverage and count static findings per rule per file.
They can only measure what this repo's own toolchain reports, so tell them how:

- **`commands.coverage`** with **`coverage_report`** — the tests, run so they
  also write a coverage report (`lcov`, `cobertura` or `istanbul-summary`) at
  `coverage_report.path`. The tests gate runs this instead of `commands.test`,
  so it must run the same tests. Use the coverage tool the repo's ecosystem
  already has; where its native format is another one, add the step that
  converts it. Leave both out when the repo has no tests.
- **`coverage_report.convert`** — optional. A command that turns the tool's
  own report into one of those three formats, when the tool writes none of them.
- **`static_checks`** — this is how every checker is declared; the gates run
  only what is listed. For each checker the repo uses (or a compiler's own
  warnings), add `{ "name", "command", "sarif", "reader", "config", "ignores", "why" }`:
  `command` runs the checker over the repo; `sarif` is the path of the report
  it writes; `reader` is `sarif`, or the name of a built-in reader for a
  different format (`eslint`, `ruff`, `clippy`, `go-vet`, `rubocop`, `semgrep`, or
  `gcc` for plain `file:line:col: level: message [CODE]` lines); `config` lists the checker's own config files (they become
  protected); `ignores` names the file, or the pattern for in-code markers,
  where findings are silenced (the gate counts them before and after). A
  finding is usually a non-zero exit; the report is what is counted. Skip a
  checker the repo does not use.
- **`download_caches`** — optional. Folders where this repo's install step
  keeps downloads, to be kept between runs, when they are not the usual ones.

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

## How a failed boot is repaired

Before you write the recipe again, find out how the failing piece really
works by reading this repo yourself: the source the failing command ran, the
config it reads, the container or compose file that starts it, its own
tests. Do this in this same run, as part of writing the recipe — never by
waiting on a separate research step, because a second agent reading the
repo on its own can only describe what it found in its own words, and a
check that tries to match those words back to yours is guessing at a
paraphrase, not reading a fact. One agent reading the repo and then acting
on what it read cannot lose that fact in translation.

If `.factory/sandbox/research.md` exists from an earlier round, read it for
what was already found; you do not have to rediscover it. You may add a line
under the section it belongs to when you learn something that will help a
later round, but nothing checks that file and nothing requires you to answer
it line by line.

`previous/` holds the last round's design (`setup-round-1`, `setup-round-2`)
and what the trial measured (`trial-round-*/trial.json`): each step's command,
whether it passed, and the last lines of its output, then `sign_in` and each
dependency's probe in `probes`. Ignore `seed-round-0` and
`setup-round-8`: those are the journey list, not a sandbox design.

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

**A repo with no server.** A product with no server is still used by
someone: a person at a command line, another program calling a library, a job
that runs on a schedule. Bad: invent a website and a run command. Good: write
how it is used in `use`, with each way's `start` null when nothing needs
starting, and a `ready_when` command that shows it can be used. `commands.run`
and `app_url` stay null. A dependency the tests cannot reach, and that cannot exist here, is still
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
