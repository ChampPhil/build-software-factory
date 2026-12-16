# Triggers

Work starts in one of a few ways. Every way ends up as one **work item** (a saved record of what to do and why) before anything runs, so the rest of the factory sees the work and not where it came from.

The four workflows in `.github/workflows/` listen for these events. Each one only starts the factory's runner (`bsf`); the real logic is in the runner (`runner/src`), so most upgrades never change a workflow file.

## What starts work

| Trigger | Workflow | What happens |
|---|---|---|
| You write to the Chief of Staff on the dashboard | `factory-chat.yml` | A chat turn. When you press Approve & Start, the chat saves a work item and starts `factory-work.yml`. |
| A new issue or comment from a trusted person | `factory-chat.yml` | The Chief of Staff answers it the same way. Bots and people who are not trusted get no answer. |
| A trusted person asks for a change on a factory pull request | `factory-check.yml` | The builder's session resumes with the review text (`bsf check-pr review`). One request is rebuilt this way at most `limits.max_revisions` times. |
| A check fails on the default branch | `factory-check.yml` | `bsf check-pr ci-failure` names the workflow that failed and starts a repair work item. The factory's own workflows are skipped. |
| A push to the default branch | `factory-work.yml` | `bsf check-pr on-push` marks merged pull requests done and starts a conflict fix for any open factory pull request that now conflicts. |
| A time on the clock | `factory-schedule.yml` | See below. |
| The test machine will not start | `factory-schedule.yml`, `factory-work.yml` | A repair run starts by itself. |

## The clock

`factory-schedule.yml` has four times. Each runs its own job, found by its position in the file, so moving a time on the dashboard never changes which job runs:

1. Tidy (gardening), daily.
2. Hardening, every second day. It only starts when there is something new to learn from: a correction, or a failed run.
3. Upgrade check, daily. It looks for a newer release of the factory and upgrades the factory by itself (see [Setup](Setup.md)).
4. Test machine check, daily, and on any push that changes the recipe or a file its caches are built from.

Running the workflow by hand with a job name runs that job; with no name it runs tidy, hardening and the upgrade check.

## Who may start work

Only people the policy trusts (`.factory/definition/policy.yaml`: owner, member, collaborator, with write access). Everyone else's issues and comments are ignored, and a pull request from a copy of the repository is never run next to the factory's secrets.

## Work items and the queue

A work item has a pipeline (product work, gardening, hardening, definition, or conflict), a goal, and a status. At most `limits.concurrency.max_runs` run at once. The rest wait in the queue and start as runs finish. How a pipeline runs is in [Pipelines](Pipelines.md).
