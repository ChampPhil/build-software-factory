# Plan: the same factory, with the machinery behind it cut down

Status: approved plan, not yet started. Written 2026-12-12.

## What this plan does

The factory keeps every promise it makes and everything it shows. What
happens behind the scenes gets much smaller. Today one request passes
through a chain of separate agents, workflows, budget holds and record
checks, and most failures happen in the handoffs between them. This plan
cuts those handoffs out. Each pipeline becomes one agent session plus the
gates. Everything replaced is deleted.

The factory has no users yet, so nothing is kept for compatibility. No
fallbacks, no dead code, no old formats.

## Evidence: why the factory fails today

All of this comes from the code and from the runs in `vibecoding-for-marketing`,
`trinsports` and `bakesale-test`.

| What failed | Real cause |
|---|---|
| Hardening "failed before agent execution started" (`trinsports` run 45040963719, `bakesale-test` run 46805533196) | The step "Hold this step's budget" refused: "this hardener step could cost up to $5.15, and gardening's share ($8.75) has $5.37 spent or held". Hardening is charged against gardening's share, and the hold assumes the worst case. The refusal is then labelled "agent never started". |
| The waitlist builder stopped mid-build (#149) | A step's allowance is what's left of the month split as if 5 runs were going at once. That gave the builder $3.53 for the whole feature. |
| Setup stopped (#157), boot failed 4 times in a row | Each round, research rewrites its findings. The writer answers them (its log says "4 missing from_research lines added"), but `answers()` matches answers to findings by full text, so a reworded finding loses its answer. |
| The sandbox "cannot repair itself" (#155) | Secrets stay on the runner and never enter the agent's container (`agentEnv`). The verifier started a second API inside its container, where no key can exist. Getting anything else changed meant a separate amendment workflow. |
| The acceptance judge rejected #152 seven times | The judge graded the builder's screenshots, and the proof checks never confirmed a picture showed what it claimed. |
| A message typed to an agent started a paid run (`wi_01M9KRVXH38BYA5D2ZQRR5WK59`) | The local hook sends the message to intake, and intake can start a hardening run at once. The CHANGELOG says this can't happen. |
| The hardener gave up ("reduce number of comments", "overclaimed") | It's handed one sentence, with no example. |
| Prose rules don't hold on new code | Only the nightly garden audit reads code against them (`garden-audit.ts`). Factory-clear never checks them. |
| Guardrails grow slowly after setup | The guardrail finder proposes "at most 8" per run. |

## What stays exactly as promised

- **Five pipelines,** all ending in factory-clear:
  - **Product work,** with the brainstorm and its Talk tab.
  - **Gardening,** on its schedule.
  - **Hardening,** every couple of days, from every source.
  - **Merge-conflict resolution,** started automatically on every push to main.
  - **Factory-definition change,** from what a person says in plain words.
- **Factory-clear:** a static gate and a verification gate, 3 attempts, then escalation.
- **Setup:** a sandbox as close to 1-to-1 with the real runtime as possible, built from how the repo already runs itself, then a codebase made to meet every guardrail (the pristine garden) before the factory switches on. After that, every change must pass every guardrail to merge.
- **The local hook,** the **dashboard,** artifacts on every PR, the merge queue, trust rules, the autonomy toggles, the scheduled review, and benchmarks.

## Guardrails: strict and vast, all four kinds enforced on every change

Agents make each kind far broader than it was ever practical to build by hand.

1. **Static.** Every kind of test (unit, integration, e2e, stress, smoke), plus every rule a script can check: public-API enforcement, lint rules, dependency-graph limits, and any pattern this repo should ban or require. No cap on how many.
2. **Formal.** Every invariant and every piece of core behaviour a checker can prove, in TLA+, Lean, or whichever checker fits each property. Each proof is checked against a deliberately broken copy, so it's known to catch something.
3. **Runtime.** What the verifier must check in the running app. Runs on every change that touches that part.
4. **Prose.** Practices no script can check, **now enforced at factory-clear.** On every change, the verifier reads each changed file against the prose rules that cover it. A violation fails the gate, like a failing test. The nightly audit stays as a second sweep over the whole codebase.

Growth after setup isn't capped. Gardening, with the guardrail finder folded in, and hardening add every guardrail that's earned. Each PR stays at one problem class and at most 20 files, so it stays easy to review.

## The dashboard keeps its live updates and its detail

- `bsf live` stays as it is. It reads the agent's own stream and spending logs and publishes them about every 30 seconds, with a heartbeat every 2 minutes, to the same check runs, the issue's status comment and the live record the dashboard reads.
- The builder marks Triage → Spec → Build with `bsf phase` as it moves on. Each stage shows its time, cost and full output, as it does today.
- Verifier findings (prose findings included), each gate attempt, the artifacts, sandbox edits and cost all keep today's detail. The only lines that disappear are those of steps that no longer exist.

## After `/agree`, the person is never asked again

Nothing between `/agree` and the PR asks the person anything: no follow-up from triage, no "only the person who asked can change this" from the spec. When the agent has to choose, it picks the option closest to what was agreed and lists it in the PR under "Decided by the factory". A missing key or setting is an owner's setup task. It goes to the owner once, never back into the request.

## The sandbox: free edits in a run, shared changes through their own workflow

### Edits inside one run

During its own run, an agent can change anything in its sandbox: start and build commands, services, ports, test modes and environment variables. That includes adding, removing or changing a variable, or pointing one at a stored secret by name. The change applies on the runner at once, for that run only. It's never saved to the repo, other runs never see it, and it's gone when the run ends.

Each edit is labelled in the run record:
- **for this check:** a setting only this task needs, such as a waitlist cap of 0 to test the full state. It stays in that run.
- **the sandbox is wrong:** something every run needs, such as a missing service, a broken start command, or a variable the app can't run without.

### Shared changes: `factory-sandbox`

A new automatic workflow starts when a run ends with at least one "the sandbox is wrong" edit. It:
1. Takes the edit and the agent's one-line reason from the run record.
2. Applies it to the shared recipe on a branch.
3. Boots the sandbox from scratch with the changed recipe and runs the existing runtime checks.
4. Merges through factory-clear with no person involved.

If the boot or a check fails, nothing merges. The run that found the problem already finished with its own in-run edit, so nothing waited. It's a separate workflow because an agent in a run sees only its own task. This keeps one task's setting from quietly becoming everyone's sandbox.

### The security line

Everything an agent changes runs on the runner, which holds the sandbox's secrets.
- **The sandbox's secret holds test credentials only:** sign-in test keys, a payment provider's test mode and the like. Setup says so, and refuses values in a provider's known live format. The factory's own model key and GitHub app key never enter the sandbox.
- **Secret values stay hidden in everything the agent reads.** The existing redaction (`redactValues`) covers processes the agent starts as well.
- **Two kinds of variable stay off-limits,** because they change the runner, not the sandbox: the factory's and runner's own (`FACTORY_`, `GITHUB_`, `RUNNER_`, `ACTIONS_`, `BSF_`), and those that load code into every process (`LD_PRELOAD`, `NODE_OPTIONS`, `PYTHONPATH` and their kind).

This widens what agents can reach to the sandbox's test credentials, by the owner's decision. It's stated here, as AGENTS.md requires.

## What is replaced, and deleted

Everything in the "Deleted" column is removed in the same change that replaces it, along with its tests, schemas, workflows, docs and any dashboard code only it used.

| Area | Deleted | Replaced by | Fixes |
|---|---|---|---|
| Budget | Per-pipeline shares, worst-case holds, the 5-way slice, `factory-budget-settle` | The monthly cap, a per-item cap, and the 110% rule for product work. A stop keeps the branch, and `/retry` continues from it | "Agent never started"; the $3.53 builder |
| Setup | `factory-setup-recipe`, `factory-setup-boot`, `factory-setup-trial`, `factory-setup-journeys`, the researcher and walkthrough roles, `research-check.ts`, `from_research` | One setup session: read how the repo runs, write the recipe, boot it, fix until it runs, install every guardrail, clean the code | #157 |
| Sandbox edits | The amendment workflow, research and writer repair rounds, sandbox-report issues, the narrow `restart --set` limits | Free in-run edits on the runner, each labelled, plus `factory-sandbox` for edits every run needs | #155 |
| Product work | `factory-role-triage`, `factory-role-triage-light`, `factory-role-spec`, the acceptance judge, the second reader, `factory-reverify`, `bsf look`, `--seen` stamps, picture-quality refusals, contact-sheet rules | After `/agree`: one builder session (triage, spec, build, each posted), then one verifier that never sees the builder's transcript | The judge rejecting screenshots; being asked again after agreeing |
| Prose enforcement | Prose checked only at night | The verifier checks prose rules at factory-clear on every change | PRs merging against prose rules |
| Guardrail growth | `factory-role-guardrail-finder` as its own role, the "at most 8" cap | Folded into gardening, uncapped | Slow, capped growth |
| Hardening | The instant hook → intake → hardening path, the reader that sees only factory-run corrections | The hook only records: the redacted message (secrets and slurs removed), plus the agent's previous turn for Claude Code and Cursor, read from the session file. Every couple of days, hardening reads all PR comments, pushes onto factory branches and recorded messages, and adds guardrails of whichever kinds fit | The hook starting paid runs; one-sentence input |
| Gardening, conflicts, definition | Their chains of jobs | One agent session plus factory-clear each. Triggers unchanged | Fewer handoffs |
| Data | Formats nothing reads any more | Only what the dashboard and the gates read | Smaller surface |

## Version: stays 1.0.0

No version bump. When the work is done:
1. The 1.0.0 entry in `CHANGELOG.md` is rewritten to describe the new factory. Entries for removed parts are deleted.
2. The `v1.0.0` tag moves to the new commit, and the 1.0.0 release is republished from it.
3. The daily upgrade already spots a newer build with the same number by comparing the installed file list (`.factory/bin/MANIFEST`), and offers it as "a newer build of 1.0.0".

## Handoff for the existing factory

`HANDOFF.md` describes the exact move for `vibecoding-for-marketing` from the old 1.0.0 to the new 1.0.0:
- The workflows and files removed from the repo, and the ones added.
- The old sandbox-report issues (#155, #157) and any stuck runs, each closed with a one-line reason.
- Budget settings: shares removed, monthly cap and per-item cap set.
- The hook update on the owner's computer: what it records now, and where.
- `FACTORY_SANDBOX_ENV`: a check that it holds only test credentials, judged from names and visible formats without reading the values.
- How to check the move worked.

Claude carries out the handoff: it opens and merges the upgrade PR and closes the old issues. The owner does nothing.

## Proof: three live runs in the real repo

Nothing here is a test Claude picked or judged. These are the owner's own requests, unchanged, and the dashboard keeps the score.

1. **#149, the waitlist.** Its agreed brainstorm stands, so nobody is asked again. Done means it merges, with artifacts, and every guardrail passes, prose included.
2. **#140, the hardening request.** The scheduled hardening run is started with the dashboard's "Run now", so it reads #140 along with the PR comments and recorded messages. Done means a guardrail merges.
3. **#138, the tidy.** Done means it merges.

If any of the three fails, the work isn't done. The fix has to address why it failed, not just that request. Expected cost: about $20–40 of model spend from the key already in the repo.

## Order

1. Budget.
2. Setup as one session.
3. Sandbox: in-run editing on the runner, the labels, `factory-sandbox`, the test-credentials rule, redaction over agent-started processes.
4. Product work: one builder session, one blind verifier, no asking after `/agree`, phase marks on the live view.
5. Prose rules enforced at factory-clear. Guardrail finder folded into gardening, uncapped.
6. Hardening on its schedule, from all sources. The hook only records.
7. A final sweep: anything unused is deleted.
8. Rewrite the 1.0.0 CHANGELOG entry, move the `v1.0.0` tag, republish.
9. Write `HANDOFF.md` and move `vibecoding-for-marketing` onto the new build.
10. The three live runs.

Steps 1–7 are each merged with tests, lint, typecheck and CI green. Step 10 is the only proof that counts.

## Who does what

Claude does all of it, start to finish. The owner does nothing after the brainstorm.
