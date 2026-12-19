# Triggers

Work starts in one of a few ways. Every way ends up as one **work item** (a saved record of what to do and why) before anything runs, so the rest of the factory sees the work and not where it came from.

The four workflows in `.github/workflows/` listen for these events. Each one only starts the factory's runner (`bsf`); the real logic is in the runner (`runner/src`), so most upgrades never change a workflow file.

## What starts work

| Trigger | Workflow | What happens |
|---|---|---|
| You write to the Chief of Staff on the dashboard | `factory-chat.yml` | A chat turn. When you press Approve & Start, the chat saves a work item and starts `factory-work.yml`. |
| Your local coding agent sends a plan you approved | `factory-chat.yml` | `bsf send-to-factory` saves the plan as a chat and writes the same `approve` message into the inbox that Approve & Start writes, then starts the chat workflow, which launches the work item. It uses your own `gh` sign-in. |
| A new issue or comment from a trusted person | `factory-chat.yml` | The Chief of Staff answers it the same way. Bots and people who are not trusted get no answer. |
| A trusted person asks for a change on a factory pull request | `factory-check.yml` | The builder's session resumes with the review text (`bsf check-pr review`). One request is rebuilt this way at most `limits.max_revisions` times. |
| A check fails on the default branch | `factory-check.yml` | `bsf check-pr ci-failure` names the workflow that failed and starts a repair work item. The factory's own workflows are skipped. |
| A push to the default branch | `factory-work.yml` | `bsf check-pr on-push` marks merged pull requests done and starts a conflict fix for any open factory pull request that now conflicts. |
| A time on the clock | `factory-schedule.yml` | See below. |
| The sandbox will not start | `factory-schedule.yml`, `factory-work.yml` | A repair run starts by itself. |

## The clock

`factory-schedule.yml` has five times. Each runs its own job, found by its position in the file, so moving a time on the dashboard never changes which job runs:

1. Tidy (gardening), daily.
2. Hardening, every second day. It only starts when there is something new to learn from: a correction, or a failed run.
3. Upgrade check, daily. It looks for a newer release of the factory and upgrades the factory by itself (see [Setup](Setup.md)). The same tick refreshes the model price list the spending cap uses (see [Budget](Budget.md)).
4. Sandbox check, daily, and on any push that changes the recipe or a file its caches are built from.
5. Usage-limit resume, hourly. It ends in seconds when nothing is waiting. See below.

Running the workflow by hand with a job name runs that job; with no name it runs tidy, hardening, the upgrade check and the resume check.

### When a usage limit is reached

When the coding tool says your plan has run out for now, the factory does not call that a failure. The work waits. It keeps its branch, its draft pull request and its saved session, and the item shows one plain line such as "Claude's usage limit was reached. The factory carries on by itself when it resets (around 3 pm)." Each hour the resume job looks for waiting items that are due and starts them again where they stopped. If the tool gave no reset time, it tries again after 1, 2, 4, then 8 hours. After 5 stops with no progress, or after more than a day of waiting, the item is blocked with one plain message and one next step.

**Continue now.** The dashboard can skip the wait. It starts `factory-work.yml` with `work_item` set to the item, `pipeline` set to its pipeline, and `mode` set to `resume`. Resume mode ignores the waiting time and carries on from the saved session.

## Who may start work

Only people the policy trusts (`.factory/definition/policy.yaml`: owner, member, collaborator, with write access). Everyone else's issues and comments are ignored, and a pull request from a copy of the repository is never run next to the factory's secrets.

## Work items and the queue

A work item has a pipeline (product work, gardening, hardening, definition, or conflict), a goal, and a status. At most `limits.concurrency.max_runs` run at once. The rest wait in the queue and start as runs finish. How a pipeline runs is in [Pipelines](Pipelines.md).
