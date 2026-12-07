# Performance

Slowness is a bug. This file is where the measured slow spots are written down, so the next person starts from what was found, not from a guess.

Each entry has four parts: the slow spot, the evidence, the fix, and the result. An entry with no fix yet says so. New slow spots go at the end of their section as they are found. The "time until the first visible reaction" that the factory measures on every request is the way new ones are noticed.

## Fixed

### The 15-second wait after every write

- **Slow spot.** Every job that wrote the factory's data waited up to 15 seconds before it ended, to check that no write had been dropped.
- **Evidence.** On the intake run for #120 (run 47783355614), the "record" job finished its work in 6.5 s and then sat idle for 15 s. The "process" job finished in 12 s and then sat idle for 11 s. The wait was the delays `[5 s, 15 s]` run by the end-of-command write check.
- **Fix.** Writes to the factory's data are now made only if nobody else wrote since they were read, so a write either lands or fails on the spot. There is nothing left to double-check, so the wait and the check were deleted (fix 4, part C).
- **Result.** Every job in every pipeline ends up to 15 s sooner.

### Intake as two jobs, one after the other

- **Slow spot.** Intake ran as two jobs in turn. The second could not start until the first had finished and been scheduled.
- **Evidence.** The split existed because GitHub used to cancel waiting runs in a queue. GitHub's `queue: max` setting keeps up to 100 waiting runs, in order, which removes the reason for two jobs.
- **Fix.** Intake is one job in one concurrency group with `queue: max` (fix 4, part B).
- **Result.** One job's start-up time is gone from every request, and no waiting run is dropped.

### The talk job quitting on comments when no request is open

- **Slow spot.** A comment on an issue with no open request, such as `/retry` on a finished one, made the talk job quit with "no request is open for this issue". The reply then waited for intake's jobs to start the talk job again.
- **Evidence.** In `talk-agent.ts`, the talk job returned early in that case, so everything waited on intake.
- **Fix.** The talk job answers any trusted comment that starts or restarts a conversation straight away, and creates the request itself through the one shared "create request" function, keyed on the issue (fix 4, part A).
- **Result.** The first reply no longer waits on bookkeeping.

## Not fixed yet

These two were measured on 2026-12-07 from the step times of #120's build (run 47784617512) and #130's verify (run 47795291944), using `gh api repos/<owner>/<repo>/actions/runs/<id>/jobs`. Both happen in every build and every verify.

### Installing the Playwright browsers

- **Slow spot.** The "Install Playwright browsers" step (Chromium) takes 23 to 31 s in every builder job and every verifier job.
- **Evidence.** The step times of the two runs above.
- **Fix.** None yet. To diagnose: whether the browser can be cached between runs, or installed in the background while the sandbox starts.
- **Result.** Open.

### Starting the sandbox

- **Slow spot.** "Start the sandbox" took 252 s in the builder: about 4 of its 26 minutes.
- **Evidence.** The step times of run 47784617512.
- **Fix.** None yet. To diagnose: which part of the start is slow (install, build, services, seed), and what the command cache already saves.
- **Result.** Open.
