# Pipelines

Three pipelines produce code: product work, gardening, and hardening. Each ends in a draft pull request that has passed the [clear loop](Verification.md). Two other paths start work and do not follow that shape. A change to the factory's own definition waits for a person. A merge conflict is rebuilt on the latest code; that path is [The Merge Queue](<The Merge Queue.md>).

## The three code pipelines

The factory runs three fixed pipelines; each ends in a draft PR that has passed factory-clear.

| Pipeline | Flow | Started by | Reviewer sees |
| --- | --- | --- | --- |
| **Product work** | Incoming work → conversation → spec → build (factory clear) → draft PR | Requests, events, signals | The new behavior works: screenshots, videos |
| **Gardening** | Scheduled scan → find drift → fix (factory clear) → draft PR | Schedule | Behavior unchanged (before/after) + what was cleaned |
| **Hardening** | Correction or repeated failure → generalize to the problem class → write the check or codebase change → fix existing violations (factory clear) → draft PR | Recurring or flagged corrections, repeated failures | The rule in plain language, why it exists, proof it works, its impact |

- **Drift** (gardening) = violations of static rules (old code still under a baseline) + violations of principles no rule catches yet + recently merged behavior that lacks tests or guardrails.
- **Gardening is proactive; hardening is reactive.**
- When gardening keeps finding the same violation → that starts hardening. Over time work moves from gardening to hardening, and gardening gets cheaper.
- **Hardening verifies the rule itself** → it must catch the original bad example and pass the correct pattern. The human judges *"is this a rule we want?"*, never the rule's code.
- A merge conflict on a factory pull request is rebuilt on the latest main as a fresh pull request, cleared again, and approved again. Contradicting intents escalate to a person. The mechanics are in [The Merge Queue](<The Merge Queue.md>).
- **Pipelines know what each other are doing** → before starting, every pipeline checks a shared work ledger: open PRs, in-flight runs and recent work. The goal is to avoid duplicate work, not to avoid touching the same files: a new work item that matches an existing one attaches to it instead of starting a duplicate; gardening doesn't re-fix a violation an open PR already fixes; hardening checks for an existing rule or candidate first. Nothing is locked: overlapping changes are expected and handled by conflict resolution and the merge queue.

## Product work

**Incoming work → conversation → spec → build (factory clear) → draft PR**

1. **Talk it through** (the `factory-talk` workflow, outside the run)
   - A conversation on the issue and the dashboard, written while the person watches. It ends in a summary of what will be built; nothing is dispatched until a trusted person agrees to it.
   - It can instead end the request (the person says it is done or unwanted) or propose closing it as a duplicate, which the person confirms the same way.
   - For a bug, the run starts by reproducing it in the sandbox (triage role) and capturing a "before" screenshot.
   - A product request started without a conversation is read by triage instead: *proceed*, *needs info*, *out of scope* or *duplicate*.
2. **Spec** (spec role)
   - Takes the agreed summary as the request: its goal, each decision as a requirement, and what it leaves out.
   - Writes the plan into the work item: files and feature folders to change, behavior before and after, acceptance checks, and tests to add.
   - The spec is posted as a comment on the source issue so the requester can see what will be built. No human approval step.
3. **Build** (builder role, factory-clear loop) — implements the spec plus tests.
4. **Verify** (verifier role, inside Gate 2) — checks every acceptance check from the spec and records evidence.
5. **Draft PR** — opened with the first build attempt and, once cleared, filled in with the spec, artifacts and run link (next sections).

**Revisions:** a review comment on the PR sends the run back to step 3 with the comment as input; the new attempt goes through factory-clear again.

## Gardening

**Nightly audit → every break becomes cleanup work → fix (factory clear) → draft PR.** The cleanup has no PR cap: the target is zero inside gardening's budget share. What does not fit stays recorded and goes first next run, and the dashboard says so.

1. **Audit** the default branch against every guardrail (`bsf garden`, in `factory-garden`). The record of what was last checked is the data ref `garden/audit.json`, so each night looks only at what changed:
   - **Static:** all static tools run, and every violation is a finding.
   - **Formal:** a spec runs again only when its spec files or the code it covers changed since the record's commit, inside its time limit.
   - **Written rules (prose):** only files whose hash changed, plus every file a rule added or changed since now covers. A small model flags possible breaks file by file; a stronger model confirms each before it counts.
   - **Running product (runtime):** for each part of the product whose code changed since it was last audited, the verifier runs once in audit mode.
2. **File** every confirmed finding as gardening work items: one class per PR, at most 20 files, none overlapping another item's files or an open item's files (held until tomorrow).
3. **Build and verify** through factory-clear. The bar: the PR changes nothing beyond what the guardrail requires. It says in plain words what now behaves differently, and asks one question if a product decision is needed.
4. **Draft PR** with the evidence and a summary of what was cleaned.

**Hand-off to hardening:** when the same principle drift is found in 3 gardening runs, the factory files a hardening work item for it, so it becomes a rule and gardening stops having to fix it.

## Hardening

**Correction or repeated failure → generalize to the problem class → write the check or codebase change → fix existing violations (factory clear) → draft PR**

**Inputs:** every human correction (PR review comment, change request, pushed fix, or a correction in a local Claude Code session), a gardening hand-off, or a problem the scheduled review routed here. There is no threshold and no label: one correction is enough.

1. **Generalize** (hardener role): turn the specific instance into a problem class ("network calls bypass `apiClient`"), and check the ledger and `guardrails.yaml` for an existing guardrail or proposal first.
2. **Choose how the codebase changes.** Three options, equal in standing; the hardener picks whichever fits the problem and says in the PR why it beat the other two:
   1. A **new static rule** a script can check without running the code.
   2. A **stronger verification requirement**: a test, scenario or acceptance check that fails on the mistake.
   3. A **refactor** that eliminates the problem class (for example, one API that makes the mistake impossible). This is a first-class choice, not a fallback.

   Product intent is encoded as tests, types or rules, never as prose in `.factory/definition/`. The hardener may not edit the definition, and hardening never hardens on itself.
3. **Verify the check itself:** the new rule or test must fail on the original bad example and pass on the correct pattern.
4. **Fix existing violations** in the same PR if they fit (25 or fewer across 20 or fewer files); otherwise add a baseline and seed gardening items.
5. **Factory-clear,** then a **draft PR** with the rule in plain language, why it exists, proof it works, and its impact.

Hardening may add or tighten guardrails only; anything the weakening check flags still needs a trusted human.

## Definition changes

A `/practice` comment declares a practice. It becomes a definition change, and a person approves the pull request. The scheduled review does not change the definition. That path is [Self-Improvement](Self-Improvement.md).

## What the reviewer is checking

Every factory pull request is rendered by the runner from the roles' reports, so the reviewer judges it from the proof. The layout of that proof is in [Verification](Verification.md).

| Pipeline | Reviewer is checking | Evidence |
| --- | --- | --- |
| Product work | The requested behavior now works | Before/after screenshots and one screen recording of the acceptance checks. A change the spec marks `ui_change: true` cannot pass the pull-request report check without a video |
| Gardening | Behavior is unchanged and the code is cleaner | Before/after evidence on affected flows; rule counts before and after; list of what was cleaned |
| Hardening | This is a rule we want | The rule in plain language; why it exists, linked to the corrections; proof it catches the bad example and passes the good one; violations fixed or baselined |
| Definition | The context or model change is an improvement | The change in plain words; the practice it adds and where it came from |
| Conflict resolution | Both intents are preserved | Both specs side by side; how each conflict was resolved; fresh verification evidence |

## Escalation

When the factory can't finish work on its own, it stops and hands a human everything needed to decide.

**Escalates when:**

- a gate fails 3 times for the same work item;
- triage can't reproduce a bug, which it reports as an escalation;
- a conflict's two intents contradict;
- a run hits its time budget 3 times;
- the budget stop pauses product work.

**What happens:**

1. The work item becomes `escalated`; the PR (if any) gets the `factory:escalated` label and a comment.
2. The comment and the dashboard's review queue show: what was attempted, every gate failure with its output, the last diff, and the factory's best guess at what's blocking.
3. A human can **give guidance** (a comment that restarts the run with it as input, with a fresh retry count), **take over** (push to the branch themselves), or **close** it.
4. Every escalation is recorded and reviewed at the next scheduled review; repeated escalations of one kind become a hardening or definition problem.
