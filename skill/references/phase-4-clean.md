# Phase 4 — Make the codebase comply

These are your notes. The person does not hear a phase number, a file name, the
word freeze, or the word tier. Everything you say to them comes from
`references/what-to-say.md`.

Compliance is part of setup, and it happens **before the factory is switched
on**. Do not postpone it. Do not ask the person whether to finish it. Do not
offer to stop after the private copy. Gardening afterwards only keeps a codebase
that setup left pristine that way; it is not where setup's cleanup happens.

All four kinds are complied with here, each by the means that fits it:

- **Static and formal**: the tools run, and you fix to zero.
- **Prose**: you read every file in each rule's scope against the rule, and fix
  what breaks it. It is a model reading code, and you are one. Nothing about this
  needs the cloud.
- **Runtime**: the boot walks through every runtime check on every part of the
  product, and you fix what is broken and boot again.

## 1. Show the estimate first

```
node ../scripts/estimate-spend.mjs --repo <owner/name> --compliance
```

It sizes the whole pass, kind by kind, from the guardrail list and the repo:
static and formal cost Actions minutes only (a ceiling from the time limits the
formal checks declare); prose is files and reads in your own session, so none of
the factory's budget; runtime is the boot runs the answers need, how long a boot
takes from the boots already run here, and the most one may spend from the cap in
its workflow. It gives no figure that was not measured or declared. Say
`estimate` with its real numbers, then the `money-question` in the same turn, and
wait for the answer. If they want another monthly limit, set it as in phase 6 §4.
Say `start-cleanup` before the first change.

## 2. Static and formal, by the tools, to zero

`baselines.json` holds the count of violations for each static rule. A cleanup
pull request lowers at least one count and raises none. Keep going until every
count is zero. `bsf guardrails require-zero` fails while any count is above zero,
and an empty counts file while violations remain means setup is not finished.
Formal checks must pass on the code as it is: run `bsf guardrails prove` and each
spec's own command, and fix the code or the spec (never the seeded violation).

- **Format is its own commit.** It is exempt from the 20-file cap and listed in
  `.git-blame-ignore-revs` so blame stays useful. It is never mixed into lint
  fixes.
- **Lint fixes are the next** commit or pull request: run the tools' autofixes
  after the format commit.
- **Then one class at a time.** One rule or one feature folder per pull request,
  biggest rule first so the count the dashboard shows drops soonest, at most 20
  files per pull request outside the format commit. If one pull request would be
  unreviewable, name the sequence in one line first, then open them in that order.
- **Name the flows the verifier should compare** before and after. Cleanup
  changes no behaviour, and the evidence is a before-and-after of the flows the
  touched code serves.
- Each pull request is opened with `cleanup-pr` told to the person.

## 3. Prose, read and fixed by you

For each active prose rule, read **every file in its scope** against the rule.
Work through the rules one at a time and keep a list of the files you read.

- A file that breaks the rule is fixed in a pull request of **one rule and at
  most 20 files**, behaving as before **except for what the rule requires**. If
  the rule makes a behaviour change (it says every form validates on the server;
  one form does not, so the fix rejects bad input it used to accept), that is
  still compliance: the person agreed to the rule. Say in the pull request, in
  plain words, what now behaves differently.
- If there are two ways to comply and they give different results, ask the one
  question in plain words, with what happens in each, and wait.
- A file you are unsure about is read again by a second look at the rule's `bad`
  and `good` examples, and then decided. A rule you cannot apply to any file in
  its scope is a rule with a scope that is too wide: fix the scope in the list.
- Keep the list of files read and the list's version for the audit record (§5).

## 4. Runtime, through the boot

Runtime checks are answered by the GitHub boot, the same one that proved the
private copy (`SKILL.md`, "Local-first authoring and the GitHub boot"). Bring the
setup branch up to date with the default branch so the boot walks the cleaned
code, push, and run `bsf setup boot`.

For every part of the product, its walkthrough agent does each runtime check and
answers `holds`, `broken` or `not_checked`, in its report. The gate judges the
report like the rest of the walkthrough, and `bsf setup boot` prints every answer
that is not `holds`. When the boot is not clean:

- **Broken**: say `runtime-broken` to the person (what they would see go wrong,
  never the check's name), fix the code on the setup branch, push, and boot
  again. A fix that changes behaviour is told to them in plain words.
- **Not checked**: the agent could not do it. If the recipe lists the reason
  under `capabilities.not_exercised`, the boot reports it and goes on. Any other
  reason is a gap in the recipe or the check: fix it and boot again.
  A check that was not checked for a declared reason must not become a rule
  nobody can test. In `.factory/guardrails/guardrails.yaml`, write that check
  with `status: proposed`, not `active`. It then waits for the person on the
  dashboard, exactly like any other proposed rule, and it is turned on only
  after the sandbox can do it. `bsf setup boot` reminds you whenever an answer
  was not checked for a declared reason. A check that holds is `active`.

**The private copy is not finished until every runtime check holds.** A repo with
no runtime check, or no part a walkthrough can drive (a library, or a repo with no
server), has nothing for this step, and the verifier answers its checks on the
first request instead. Say so in the setup record.

## 5. Record the audit state

When all four kinds hold, run `bsf garden record-audit`. It writes the audit record
on the data ref (`garden/audit.json`): the commit checked, the guardrail list's
version, a hash and list version for each file read against the written rules, and
the commit each part of the product was last checked at. Gardening starts from
"everything checked", and afterwards only reads what changed. Then say
`cleanup-done`. Phases 5 to 7 then switch the factory on, unchanged.

## What to watch for

- **Do not fold a behaviour change into cleanup unannounced.** A change a rule
  requires is told to the person. A file that cannot be brought under a rule
  without a product decision is that one question, asked once.
- **Do not weaken a rule to finish.** A rule that cannot be satisfied is a
  finding to report, not something to switch off. Removing or loosening a
  guardrail needs the person.
- **The verification bar stays in the instructions the builder and the verifier
  read on every change.** Moving it to a side document so a size check passes is a
  failed check. A new markdown file the request did not name fails.
