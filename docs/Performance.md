# Performance

Slowness is a bug. This file is where measured slow spots are written down, so the next person starts from what was found, not from a guess.

Each entry has four parts: the slow spot, the evidence, the fix, and the result. An entry with no fix yet says so. The time until the first visible reaction to a request is how new slow spots are noticed.

## Speed-ups that are in the code today

These are the things the factory already does to avoid waiting. Each one is there because a wait was found. Check the file named before you change it.

- **Caches for the sandbox.** `bsf sandbox plan` reads the recipe from the default branch (never from the change being checked) and gives the job its runner, cache folders and a cache key built from `cache_inputs`. `factory-check.yml`, `factory-work.yml` and `factory-schedule.yml` restore the caches before the sandbox starts (`runner/src/sandbox/plan.ts`).
- **The coding tool is cached.** The workflows keep the installed tool in a cache keyed on the runner version and `factory.yaml`, so `bsf harness ensure` usually finds it already there.
- **A passed commit is not checked twice.** `Factory-Clear` reuses the result when a factory run already passed on the same commit (`runCheckPrClear` in `runner/src/commands/check-pr.ts`).
- **Follow-up chat answers do not wait for a new machine.** `factory-chat.yml` has a `fast-event` job for each message and a `warm-daemon` job that stays up for `limits.chat_warm_minutes` (default 10) so follow-up messages are answered by a machine that is already running.
- **A rebuild keeps the builder's session.** A pull request revision or a resume after a usage limit carries on the saved builder session and branch instead of starting over (`runner/src/work/work-loop.ts`).
- **Requests wait for a slot, they are not dropped.** At most `limits.concurrency.max_runs` runs go at once (default 5). Extra requests are held, say so, and start by themselves when a run ends (`runner/src/work/dispatch.ts`).
- **A broken sandbox is repaired, not retried blind.** When the sandbox will not start, a repair run fixes the recipe once, and a daily sandbox check finds the same break before work does (`runner/src/sandbox/repair-run.ts`, `factory-schedule.yml`).
- **A stuck container engine fails fast.** Setup checks one with a probe of about 5 seconds instead of waiting.
- **The hourly resume job ends in seconds** when nothing is waiting for a usage limit: it reads the factory's state once and stops (`runner/src/work/resume.ts`).

## Fixed earlier, and why it no longer applies

The first version of this file recorded three fixes to a different design: a 15-second wait after every write to the data branch, intake as two jobs in a row, and a chat job that quit on comments with no open request. That design is gone. There is no intake job and no separate talk job in the workflows now. Those entries were removed because they describe code that no longer exists.

## Not measured yet

No slow spot is open on record for the current workflows. The earlier open entries, a 23 to 31 second browser install and a 252 second sandbox start, were measured on the old design and have not been measured again. Measure again on a real run before you fix either. To read step times for a run:

```bash
gh api repos/<owner>/<repo>/actions/runs/<run-id>/jobs
```

When you find a slow spot, add an entry here with its evidence before you fix it.
