# Roles

The factory uses five kinds of agent. Each one's instructions are a file in `.factory/prompts/`, so changing how a role behaves is a reviewed change to that file.

| Role | File | What it does |
|---|---|---|
| Chief of Staff | `chief-of-staff.md` | Talks with you on the dashboard or in an issue. It reads the repository and recent runs, helps you write a clear goal, and starts the work when you agree. It cannot change code itself. It can also do, for you, what the Requests and Runs pages let you do: stop a run, drop or retry a request, run failed checks again, comment, ask for changes on a pull request, approve one and merge one. Your browser carries each one out with your own sign-in. Comments and notes go out at once; anything that cannot be undone waits for your tap. |
| Builder | `builder.md` | Makes the change in a scratch copy of the repository and runs the checks as it goes. |
| Verifier | `verifier.md` | Tests the finished change as a user would, without having seen the builder's reasoning, and gives a pass or fail with evidence. |
| PR presenter | `pr-presenter.md` | Writes the pull request in plain words, with the screenshots and video that prove it. |
| Sandbox repair | `sandbox-repair.md` | Fixes the sandbox's recipe when the machine will not start. |

## What every role gets and never gets

- With Claude Code it gets the model through the runner's local server, with a spending allowance. The other tools are given their own login and nothing else (see [Security](Security.md)).
- It never gets a GitHub token or any of your app's secret values. With Claude Code it never gets the model key either. The runner pushes and opens pull requests after the work is checked. See [Security](Security.md).
- The verifier works on a fresh copy of the change, apart from the builder's files.

The coding tool each role runs on is the one you connected with `bsf connect`. The model for each role is a setting (`models.chief_of_staff`, `builder`, `verifier`, `prose`).
