# Phase 3 — Write the guardrails

These are your notes. The person does not hear a phase number, a file name,
the word freeze, or the word tier. Everything you say to them comes from
`references/what-to-say.md`.

The aim is a vast set. Together, the four kinds let only high-quality code
through. Each kind is as broad as it can usefully be. Every example in this
page is an example and never a limit: if a property, a pattern or a rule is
there to be checked, check it.

**One list holds all four kinds:** `.factory/guardrails/guardrails.yaml`
(`schema/guardrails.json` is its shape; `bsf guardrails check` tells you when an
entry is malformed). One sequence fills it. Each step below writes its entries
into that list and then runs `bsf guardrails prove`. Do not move to the next
kind while the last one has an entry that does not prove.

1. Read (phase 1 already did).
2. Static.
3. Formal.
4. Runtime.
5. Prose.
6. Show the estimate, then comply with all four kinds
   (`references/phase-4-clean.md`).
7. Record the audit state.

Say `start-guardrails` and then `guardrail-intro` before the first entry. When
all four kinds are written and proved, say `guardrails-built`.

**Integrate if possible, innovate if not.** Use the tool the repo already runs
for a job. If it has none, add the best one for the job. Never add a second tool
for a job one already does. A low-quality repo is raised to the bar, not left at
its level. A note in the repo that says to add no tools does not cancel this.

**Never contradict the repo's own prose.** A rule you would write that goes
against what `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` or a style guide says is
a clash. Do not decide a clash: say `clash` with both texts quoted, ask the one
question, and write what the person decides. Write nothing for that rule until
they have.

## 0. When the repo has no tools at all

"Extend what is there" has nothing to extend in a repo with no linter, no
formatter and no test runner: a hand-written page with its libraries on a CDN is
a common thing to find. The first live install was exactly this, and the result
was a factory with no rules. The gates passed because they had nothing to check,
and every change went through on an agent's word. That is worse than no
guardrails, because it looks like guardrails.

So when the dominant language has no tool present, install a minimum one in the
setup pull request, and say in it that you did and why:

- **JavaScript or TypeScript**: a `package.json` if there is none, with eslint
  and prettier as devDependencies and `lint` and `format` scripts.
- **Python**: ruff, with `lint` and `format` entry points.
- **Anything else**: the standard formatter and linter for that language. If
  there is genuinely none, say so in the setup pull request.

Keep it to the smallest thing that makes the checks mean something. The setup
pull request says plainly that it was added and that removing it leaves the
checks empty. A repo with tools but no tests is a different case: that is §6.

## 1. Read

Phase 1 gathered what this step builds from: the repo's prose, its dominant
patterns, how it is laid out, its surfaces, and the mined corrections. Read
them again with one question: what must always be true here that nothing checks
yet?

**Mined corrections** become guardrails only when they clear the promotion bar.
A correction is an **instruction** (it tells an agent what to do or not do, not
a remark or a question), it is **specific** (a checker or a reader could tell a
pass from a fail), it is **scoped** (it says where it applies), and it
**repeats** (at least twice) **or the person confirmed it**. One that clears the
bar is written as an active entry of the kind that fits it. One that does not is
written with `status: proposed`; it waits for the person on the dashboard and is
not part of the compliance pass. A proposed entry never keeps setup from
finishing.

**When a list already exists** (setup run again, or a factory from before this
list), fold what it holds into the list and do not duplicate it. Never delete an
existing entry silently. If one would not clear the bar today, list it once for
the person, with the words that put it there, and let them keep or remove it.

## 2. Static

A static guardrail is any check that tells right from wrong without running the
app. It is enforced by code on every pull request, counted per rule and per file:
any rise fails. The set is the **preset pack for each language the repo uses**
(`rules/<language>.yaml`: formatter, type strictness, dependency cycles,
suppression control, security patterns) plus **many custom rules for this repo**.
Everything below is a source of custom rules. None of it is a limit:

- the repo's **dominant patterns**: for each recurring concern (network calls,
  errors, logging, data access, dates, money), ban the minority pattern and
  enforce the dominant one ("network calls only through the one client");
- its **structure**: the folder shape the repo already has, one folder per
  feature where the code leans that way, and **dependency boundaries** between
  those folders. Imposing a shape the repo does not have is a refactor, not a
  guardrail;
- its **public API**: only what a package exports may be imported from outside it;
- **complexity and duplication** limits, banned calls, banned imports,
  **security patterns**, naming, file size, test conventions, suppression
  control, type strictness;
- every part of the repo's **prose** that code can check. Every do-not, must,
  never and always the prose states, which a tool can tell apart, is a static
  rule. Where only part of a prose sentence can be checked by code, write that
  part here and the rest in §5.

Each entry needs a `tool` (which tool and which rule id), a `scope`, and `bad`
and `good` examples. A rule a tool does not already have as a ready-made rule
pack needs no pack: give the `tool` a `command` instead, with `{file}` for the
example and `{root}` for the repository (the examples are proved in a scratch
folder, so a command that needs the repository's own config uses `{root}`).
The command must exit non-zero on the bad example and 0 on the good one. A rule no named tool runs has the tool `script`: the factory runs its command on every file in the rule's scope on every change, and a file it fails on counts as one violation. A `script` rule with no command is an error, because nothing would run it. Write the rule into the tool's own config. Extend the tool
the repo already runs. For a rule no tool has, write a small check under
`.factory/guardrails/checks/` that reports in the tool format the gates read,
or a semgrep rule under `.factory/guardrails/semgrep/`. Write the pack's
`base_config` for each tool before merging a rule's fragment, or `no-undef`
fires on `module` in a CommonJS repo.

**Every rule must fail on its bad example and pass on its good one before it
counts as written.** `bsf guardrails prove` runs each one with this machine's
tools. A rule that fires on both would block correct code, and one that fires on
neither is decoration. If a rule does not discriminate, fix it or leave it out and
say why. A guardrail in an existing tool's config (`pyproject.toml#tool.ruff`)
must be listed in `policy.yaml` as a guardrail path, or nothing stops a product
pull request editing it.

## 3. Formal

A formal guardrail is any property of the code or its design that a machine
checker can prove. Look for every one: invariants ("never more than N claimed
workspaces, even with two sign-ups at once"), protocols, state machines, data
rules, algorithms, limits, money and permission rules, ordering and concurrency.
Choose the tool that fits **each property**, and do not prefer one tool over
another for its own sake. TLA+ and Lean are examples of provers, not the list: a
model checker, a SAT or SMT solver, a type-level proof, or a property-based
checker is right where it fits. If the repo already runs a checker for the
property, use it.

For each property:

1. Write the spec in `.factory/guardrails/formal/<id>/`.
2. Write a **seeded violation** in a folder inside it: the same layout, holding
   only the files that break the property.
3. Write the entry: `spec`, `covers` (the code paths the spec is about, kept
   honest by the builder's briefing), `command` (how the checker runs from the
   spec folder), `time_limit_s` (every formal check has one), and
   `seeded_violation`.
4. Run `bsf guardrails prove --id <id>`. The checker must pass the spec, and fail
   on a copy of the spec with the seeded violation laid over it, inside the time
   limit.

Keep each spec small enough to run inside its limit, and the install cached: a
pull request only runs the specs whose `covers` it touches. A property no checker
can prove is not formal: it is a prose rule (§5) or a runtime check (§4). A repo
with nothing to prove, such as a static page, writes none and says so in the
setup record. Do not claim a proof of the whole program.

## 4. Runtime

A runtime guardrail is one required instruction to the verifier for **one part of
the product**: what to do in the private copy and what must be true afterwards.
The verifier answers it on every run that touches that part. Code only confirms
each got an answer; how well it was checked is the verifier's work.

Take the parts from `bsf surfaces discover` (phase 1), by the names it gave them.
For each part, write **every check the verifier must always do there**: sign-in
still works, the main journey completes, a saved change survives a reload, an
error shows a message and not a blank page, a page works at its smallest size, a
command exits non-zero on bad input. Each entry has `scope` (the part's name),
`steps` (what to do) and `must_be_true` (what must hold). Write them so the
verifier can tell a pass from a fail by looking.

These same entries are what the boot's walkthrough answers during compliance
(`references/phase-4-clean.md`). A check the private copy cannot do (a part that
needs something the recipe lists under `capabilities.not_exercised`) is still
written; the boot reports it and the recipe's own list excuses it.

## 5. Prose

A prose guardrail is any **general rule the code must live by**, written in
words. It is the factory's own collection, drawn from the repo's prose and from
what the code shows, and it never contradicts the repo's prose. It is given to
every builder, and a model reads the code against it, now and on every gardening
run.

Write a prose rule for everything a person would flag in review that a tool
cannot tell apart: every form validates on the server; every user-facing error
says what to do next; money is never a float; a new feature has a test. Take them
from:

- every rule-like sentence in the repo's prose that no static or formal check
  covers (skip tool-written blocks marked `BEGIN:`/`END:`);
- the patterns the code follows consistently with no tool enforcing them;
- the corrections that cleared the bar in §1.

Each entry has a `scope` (path globs that say where it applies, as tight as the
rule allows, because each file in scope is read), and `bad` and `good` examples
that show the rule. `bsf guardrails prove` has a model read the two examples once
to confirm they show it. Where part of a rule is also checkable by code, that
part is a static or formal entry too.

## 6. Coverage

The test command is the repository's own suite. Deselecting or ignoring tests to
go green means this part is not done. Record the current total as the high mark.
The floor is the coverage the suite measured: when that number is above zero, set
the floor one point below it. Set the diff minimum to 80%, and count existing
skips. With no tests at all: floor 0%, and gardening is told to add tests per
feature folder; diff coverage still applies, so say that to the person in
everyday words. If tests exist, a floor of 0 means this part is not done.

## 7. Write it down, and prove it

`bsf guardrails brief` writes `.factory/guardrails/GUARDRAILS.md`, the whole list
in plain words, for people and local agents. Commit it. Run these until they are
clean:

- `bsf guardrails check`: the list and the tools' configs agree, and every entry is
  well formed. A static entry with no rule in any tool, or a tool rule missing
  from the list, is an error.
- `bsf guardrails prove`: every entry does what it says.

`baselines.json` has one job: the violations of a newly added rule that gardening
has not cleared yet. Setup ends with it empty. Do not hide violations in
`eslint-suppressions.json`, and do not loosen a rule to make a count look better.

## What to watch for

- **An enormous violation count is a finding, not a problem to hide.** Record it
  and clear it in `references/phase-4-clean.md`. Do not loosen the rule.
- **Do not add a rule the repo's dominant pattern violates** unless the cleanup
  will bring the whole repo to that rule. You would be enforcing your taste over
  their codebase, and every pull request would fail.
- **The verification bar stays in the instructions the builder and the verifier
  read.** Moving it to a side document so a size check passes is a failed check.
  A new markdown file the request did not name fails.
- **Say nothing in a message that comes from this page.** The person hears the
  messages in `references/what-to-say.md`, and only those.
