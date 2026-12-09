# Contributing

Two things are most likely to be worth adding: a **rule pack** for a language
the factory does not cover, and a **harness adapter** for an agent CLI it does
not run. Both are data plus a small amount of code, and both have a bar that
is checked mechanically.

## Adding a rule pack

A rule pack is `rules/<language>.yaml`: the universal rules for one language,
each mapped onto a tool the repository already runs.

**The bar: every rule carries the two examples that prove it discriminates.**
A rule has a `bad` example it must fire on and a `good` example it must not.
Setup installs a rule only once it has failed on the first and passed on the
second, against the real tool. This is not ceremony — three of the rules
written for this project did not fire at all, and the examples are what caught
it:

- a clippy rule matched against `--message-format=short`, which prints messages
  and not lint names, so the check silently passed everything;
- a javac deprecation rule used a deprecated API *in the same outer class*,
  where javac suppresses the warning;
- a Semgrep taint rule whose good example dropped the dangerous call
  altogether would have passed while being indistinguishable from a ban.

That last one is the general trap. **A data-flow rule's good example must still
call the sink.** If the safe version simply does not call `exec`, the rule has
not been shown to be about the data path.

```yaml
- id: no-explicit-any
  concern: >-
    `any` switches off the type checker for everything it touches, so a type
    error becomes a runtime error somewhere else.
  tool: eslint
  config:
    "@typescript-eslint/no-explicit-any": error
  bad: |
    export function parse(input: any): string { return String(input); }
  good: |
    export function parse(input: unknown): string { return String(input); }
```

1. Write the pack. `concern` says what goes wrong, not what the rule is called.
2. `node runner/dist/cli.js validate rulepack rules/<language>.yaml`
3. Add a runner in `runner/src/commands/rulepack.ts` if the tool has none, and
   a block in `runner/test/rulepack.test.ts` that runs every rule through it.
4. Run the tests with the tool installed. If you cannot install it, mark the
   pack `verification: documented_not_run` and say so — a pack that nobody has
   run, presented as if it had been, is worse than an honest gap.

## Adding a harness adapter

An adapter is a gh-aw **engine definition** (`adapters/<harness>.yaml`), not a
wrapper script: gh-aw installs the CLI, runs it, and parses its log into the
unified session artifact, keeping its own retry, timeout and tool-policy
behaviour.

The definition needs `installation`, `execution`, `capabilities`,
`network.provider-domains` and a `log-parser`. `adapters/README.md` has the
shape and the two that exist as examples.

**The bar has two parts, and both are proven live, not argued:**

1. **gh-aw's credit cap stops it.** The factory's budget is built on the cap:
   each step reserves its cap plus one request before it starts. Copy
   `tests/live/workflows/claude-cap-test.md` for the new engine, run it with
   a 2-credit cap, and the proxy must refuse the agent's second request. Cursor
   CLI fails this (its requests go to Cursor's own servers, which gh-aw's proxy
   never sees), which is why the factory runs on Claude Code only. Record the
   result in the adapter's `spendCap` in `adapters/adapters.ts`; only a harness
   marked `enforced` counts as ready.
2. **Its cost can be measured.** The log parser produces a session the cost
   accounting can read, and the harness's models have list prices in
   `runner/src/lib/prices.ts`. A step whose cost cannot be read is charged its
   whole reservation, never zero.

## Live setup on a harness repo

`tests/live/workflows/*.md` are factory-repo workflows compiled and run here
(the credit-cap test). A setup chain is different: it dispatches the
`factory-setup-*` workflows that an install copies into a dedicated private
repository, with a real Claude Code writer. The driver is
`node tests/live/setup/run.mjs`. It is not part of `npm test`.

The harness (`ChampPhil/bsf-live-setup-harness`, overridable with
`BSF_HARNESS_REPO`) needs these Actions secrets and one variable. The driver
checks that the names exist and exits non-zero when one is missing. It never
prints the values.

- secret `ANTHROPIC_API_KEY` — the writer
- secret `FACTORY_APP_PRIVATE_KEY` — the GitHub App private key
- secret `FACTORY_SANDBOX_ENV` — dotenv blob for the boot; empty is a value, a missing secret is not
- variable `FACTORY_APP_CLIENT_ID` — the App's client id

The synthetic app is Ledgerly, `fixtures/ledgerly/` (Postgres with a seed,
sign-in, a browser-side public key, server secrets, real tests, lint, decoy
files). Its stand-in `.env` is `tests/live/setup/inputs/ledgerly.env`; every
value is made up. The driver resets the harness to Ledgerly with a fresh
install (it never uninstalls, because uninstall deletes the Actions secrets),
runs the real settings screen on that env file, then dispatches the chain.
`FACTORY_SANDBOX_ENV` does not have to exist beforehand: the screen saves it.

### Do not rerun everything to check the last step

A full chain takes about 25 minutes and costs real money, and most of that is
fixed overhead (see the timings below), so slowness here is a bug. Re-run only
what changed:

- `node tests/live/setup/run.mjs --from pr` puts this checkout's factory on the
  harness (the saved setup state is untouched) and re-runs only the
  pull-request step, then proves and merges the PR. `--from boot` does the
  same from the boot. Use these after a fix to a late step.
- `node tests/live/setup/run.mjs --resume-pr` re-proves a PR that already
  exists and starts nothing.
- Reproduce a failure in a unit or integration test first. Only a full run
  proves the chain, and a green one is what counts, so run it once after the
  fixes, not after each.

### The release proof survives this computer stopping

`node tests/live/requests/run.mjs v1 --repo OWNER/REPO --out FILE.json` is the
release's one live proof (upgrade, picture, one request, doctor). It writes
down each stage it finishes in `FILE.state.json`, beside the results. If this
computer stops partway, the factory's work in GitHub carries on, and the same
command with `--resume` continues from the first stage that is not finished. It
does not repeat or pay again for the stages that are. Give `--resume` the same
`--repo` and `--out` as the stopped run. It reads the factory's records through
the GitHub API (one cheap, cached request per read), so it no longer needs a
clone of the data ref in this computer's memory.

### Findings from live runs (keep these current)

- **Where the time goes.** A writer step is about 8 minutes of wall clock for
  about 10 seconds of Claude API time and 10 cents. The rest is GitHub Actions
  overhead, one job after another: plan ~35s, activation ~20s, agent ~150s
  (container pull and start), threat detection ~80s, safe outputs ~15s,
  conclusion ~17s, the finish job ~30-50s, budget settle ~35s. Boot is ~165s
  and the PR step ~150s; the gates add ~145s. So a chain is ~25 minutes
  whatever the model does. Do not wait it out; run the cheaper checks first.
- **A writer must end with a `noop`.** gh-aw reports
  `missing_terminal_safe_output` when the writer finishes without a safe
  output, so the run's conclusion job fails and a `[aw]` issue opens, even
  though the finish job saved the round. The setup agent's prompt now ends
  every run with one `noop` (as the triage role's does), and
  `report-as-issue: false` keeps those from piling onto the shared "No-Op
  Runs" issue. Turning that off removes the only expiry source gh-aw saw, so
  the compiler writes `GH_AW_ACTION_FAILURE_ISSUE_EXPIRES_HOURS: "0"` into
  every lock; that is expected, not drift. Old `[aw]` issues on a harness stay
  until someone closes them.
- **The skill carries its own copy of the templates.** `npx skills add` copies
  only `skill/`, so the installer reads `skill/assets`, which
  `npm run bundle:skill` writes from `templates/` and `rules/` (the same way
  `skill/runner` is written from the runner source). Change a template, a
  compiled lock or a rule and you must rerun it, or CI fails with "skill/assets
  is stale". A new folder to install goes in `BUNDLE` in
  `scripts/bundle-skill.mjs` and in the installer's `PLAN`; the
  `skill-package` test fails if the two lists disagree. Nothing in `skill/`
  may read a file from outside it.
- **Recompiling locks on Windows.** Pin the compiler CI uses
  (`gh extension remove aw; gh extension install github/gh-aw --pin v1.3.1`),
  compile in a scratch repo as `.github/workflows/ghaw-compile.yml` does, and
  write the locks with LF line endings. The `ghaw-compiled` artifact of the
  PR's compile run is the same output if you would rather copy it.
- **Budget holds, not spend, run out first.** Each writer step holds its
  worst case ($12.15 at the 1000-credit cap) until it settles, and journeys
  and rules run in parallel, so two holds are $24.30. With about $26 spent on
  a $50 month, a step is refused with "could pass the budget" until a hold
  settles. The refused step retries by itself. The finish job now records
  that as `budget-refused` (the refused key is listed under `refused` in
  `budget.json`), which names the budget and does not count as "the same
  reason twice"; three in a row still stop setup. Do not infer a refusal from
  the in-flight and settled lists: a refused writer's threat-detection job
  still spends a few cents and is settled, so its key can be in `settled`
  when the finish job reads. `node tests/live/setup/run.mjs --budget-refusal
  --refusal-only` plants a hold, proves the refusals are named and setup
  recovers, then stops after the journeys and rules writers (about 20
  minutes; without `--refusal-only` it runs the whole chain). The probe's
  watcher only counts failures from after it began: the setup record keeps
  the last run's failures until a new start clears them. The
  harness cap is $70 (the owner's choice) so refusals are rare. Check
  `budget.json` on `refs/factory/data` before blaming a step.
- **Killing a driver leaves chains running on GitHub.** Cancel in-flight runs
  and close stale setup PRs before a new run. The driver does this; a manual
  `gh workflow run` does not.
- **The setup PR is judged by the runner on the default branch.** A fix to the
  gates only applies once the harness's `main` has it, which is what
  `--from` installs.
- **Windows.** Put Git bash on `PATH` for the driver
  (`C:\Program Files\Git\bin` and `...\usr\bin`), never chain with `&&` in
  PowerShell, and parse `gh pr view --json` output through a tolerant parser
  because it can end with a `hint:` paragraph.

## Data-ref files and workflows added in v0.9

- `dispatch-claims.json` (`dispatch-claims/1`, `runner/src/commands/dispatch-run.ts`):
  the claims that stop two dispatches from starting the same run. Every run
  now goes through the one dispatcher.
- `schedule/hardening.json` (`hardening-schedule/1`,
  `runner/src/commands/schedule-hardening.ts`): when scheduled hardening last
  ran, and what it had already read.

## How corrections flow

A correction is captured on the run, where it happens (a review comment, a
change request, a push onto a factory branch, or a local session), and judged
by the one rule in `corrections.ts`. Nothing a person says starts a paid run.
The scheduled hardening reviews everything captured since its last pass, in
one batch, and decides what is a correction, a practice, a repeat or noise.
Mined corrections stay proposed guardrails until they clear the promotion bar in
`skill/references/phase-3-guardrails.md`.

## After changing any workflow template

Run, in this order, and commit what they change: `node runner/scripts/host-variants.mjs`
(regenerates the `*-host.md` variants), then the role-lock recompile
(`scripts/compile-roles.mjs`), then `npm run bundle:skill` (refreshes
`skill/assets`), then `node runner/dist/cli.js schema-surface --freeze` if a
schema changed (`npm run schema-check` verifies it).

## Cutting a release

A release is one commit, then a tag. Nothing is written after the tag.

1. In one commit, set the version everywhere it lives: the runner's version
   (rebuild it with `node runner/scripts/bundle.mjs`), `skill/RUNNER_PIN`
   (`<owner/repo> <version>`, for example `ChampPhil/build-software-factory v2.0.0`),
   `CHANGELOG.md`, and the regenerated skill folders (`npm run bundle:skill`).
2. Merge it, then tag that commit `vX.Y.Z` and publish the release from the tag.

`skill/RUNNER_PIN` names the release that holds it, so installing from a
release's own tag always writes the right repository, and the `runner-pin`
test fails if its version and the runner's version differ. The daily upgrade
finds the newest published release and its commit when it runs, so there is
no pin to bump afterwards.

## Changing a schema

`schema/SURFACE.json` holds the shape of every schema at the frozen major, and
`npm run schema-check` compares the live schemas against it.

- An **additive** change — a new optional field — keeps the major. Re-freeze
  with `node runner/dist/cli.js schema-surface --freeze` in the same commit.
- A **breaking** change — a field removed, an optional one becoming required,
  a type or pattern changed — fails the check. Bump the major, write the
  migration in `runner/src/commands/migrate.ts`, and re-freeze.
- An **enum member added** is reported separately as widening, because a
  reader on the frozen major rejects a value it does not know. It is allowed,
  but it is not free.

## The bar for a change

- **Tests decide the same question the code does.** A test that passes because
  the fixture was shaped to let it is worse than no test; one of this
  project's own test fixtures hid a real bug for weeks that way.
- **An absent measurement is not zero.** Unknown cost, unmeasured coverage, an
  empty window — each is reported as unknown. This comes up constantly and it
  is the single rule most worth internalising here.
- **`npm test`, `npm run lint`, `npm run typecheck` and `npm run schema-check`
  all pass.** CI runs them, plus two jobs on the real fixtures with the real
  tools, each failing if any of its tests skipped: `gates-on-fixtures` (the
  gate and rule-pack tests) and `sandbox-on-fixtures` (a real `bsf sandbox
  trial` on all ten fixtures, cold, warm and restored, from the recipes in
  `tests/sandbox-corpus/`, plus the fault cases). The phase times of every
  corpus trial are in that job's summary.
- **Comments say why, not what.** The ones worth writing are the ones that
  stop the next person from "simplifying" a decision back into a bug.

## Running it

```bash
npm ci
npm test
npm run lint
npm run typecheck
npm run schema-check
```

The fixtures in `/fixtures` are not installed by `npm ci`; the gate tests that
need them skip unless you install them yourself:

```bash
npm ci --prefix fixtures/ts-webapp
npm ci --prefix fixtures/js-legacy
```

The sandbox corpus runs only with `BSF_SANDBOX_CORPUS=1`, on Linux with
`strace`, Docker and each fixture's toolchain, which is what `ubuntu-latest`
has. Leave it to CI unless you have that machine.
