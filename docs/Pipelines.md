# Pipelines

A pipeline is one way work flows from a goal to a pull request. There are five. Each ends in a pull request that has passed the [clear loop](Verification.md), and each has its own rules in `policy.yaml` for which paths it may change.

| Pipeline | Started by | What it does |
|---|---|---|
| **Product work** | You, in chat or an issue; a failing check on the default branch | Builds a feature, fixes a bug, or repairs a broken check. |
| **Gardening** | The daily clock | Tidies recently changed code: dead code and drift from the guardrails. |
| **Hardening** | Every second day, when there is something new to learn from | Turns corrections and failed runs into guardrails so the same mistake is caught next time. |
| **Definition** | A change to the factory's own settings or guardrails | The only pipeline that may change the definition. A person merges its pull request. |
| **Conflict** | A push that makes an open factory pull request conflict | Merges the default branch into that same pull request and clears it again. |

## Product work

Talk it through with the Chief of Staff, agree on a goal, and press Approve & Start. The runner then builds it (builder), checks it (guardrails, then the blind verifier), and opens a pull request (PR presenter). A review comment on the pull request resumes the builder's session with the comment as input. See [Architecture](Architecture.md) for the steps.

## Gardening

Every day `bsf schedule` starts a gardening work item, unless one is already running. It tells the builder to look at up to `limits.files_per_tidy_pr` recently changed files and clean up dead code or guardrail drift safely. The result is a pull request that changes nothing a user would notice.

## Hardening

Every second day `bsf schedule` collects the new signals since the last pass: corrections people made (review comments, change requests, fixes they pushed, corrections said to a local coding tool), and recent failed or blocked runs. If there are none it does nothing. Otherwise it starts a hardening work item that asks the builder to turn the lessons that generalize into path-based guardrails in `.factory/guardrails/guardrails.yaml`. Hardening may add or tighten guardrails; it may not weaken them or edit the definition. Each signal is marked once it has been used.

## Definition changes

A change to `.factory/definition/**` or the guardrails by any pipeline other than definition is refused by the protected-files check. Definition pull requests wait for a person to merge them.

## Pipelines know about each other

Before a pipeline starts it looks at the work already open, so gardening does not start a second tidy while one runs, and hardening does not start while one is queued. Overlapping changes are handled by the conflict pipeline, not by locks. Work that is built on an unmerged pull request opens its own pull request against that branch (see [The Merge Queue](The%20Merge%20Queue.md)).
