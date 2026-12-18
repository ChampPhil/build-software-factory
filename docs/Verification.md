# Verification

A change is "cleared" when it has passed every check the factory has for it. The loop is the same for every pipeline.

## The loop

1. **Builder** makes the change in a scratch copy of the repository and runs the recipe's fast checks as it goes.
2. **Gates** run on the result, in order (`runner/src/guardrails/engine.ts`):
   - **Static**: commands that read the code without running the app. A rule passes when its command exits with 0. A rule that also has a `count_command` and an entry in `baselines.json` passes while no file has more violations than that entry allows, so old violations may stay and only new ones fail. The entries only ever go down; see [Guardrails](Guardrails.md). Setup brings every other rule to zero violations before the factory is switched on, so a failure is a new problem.
   - **Formal**: rules that run a specification or a stronger check, when the changed files are ones it covers.
   - **Prose**: written rules a model judges against the changed files.
   - **Runtime** rules are not run here. They are given to the verifier, which proves them by using the running app.
   - The recipe's own checks (`checks` in `sandbox.json`), and a scan for secrets in the diff.
3. **Verifier**: a second agent, in a fresh copy of the finished change, that has not seen the builder's reasoning. It starts the app on the sandbox and checks the goal as a user would, then passes or fails with evidence. The evidence (screenshots, video) goes into the pull request.
4. **On a failure** the builder gets the reasons and tries again, up to `limits.max_attempts`. After that the item is blocked and says why.

In tournament mode two builders work in parallel on the first attempt, the gates remove any that fail, and the verifier judges the rest.

## Checks on the pull request

`factory-check.yml` runs two checks on every pull request from this repository. **policy** refuses changes to protected files by an agent pipeline. A protected file that is byte for byte the same as on the default branch is not counted as a change, so a pull request that was started before the default branch moved is not stopped for files it did not touch. **Factory-Clear** runs the gates and the recipe's checks; a run the factory already cleared is not run twice. A person's own pull request runs the gates too when `human_prs.run_gates` is on.

## Guardrails

Guardrails are in `.factory/guardrails/guardrails.yaml`, with `GUARDRAILS.md` written from them for coding tools, and `./.factory/bin/bsf check-local` to run them before you push. See [Guardrails](Guardrails.md).
