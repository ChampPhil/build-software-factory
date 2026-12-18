# Merging

A pull request from the factory reaches the default branch in one of two ways, chosen per pipeline by the `auto_merge` setting in `factory.yaml`.

## A person merges (the default)

The factory opens the pull request and shows it in the dashboard with its proof. You read it and merge it, on GitHub or from the dashboard. A pipeline merges by itself only when you turn on its `auto_merge`. The definition pipeline ships with it off.

## The factory merges

With `auto_merge: true` for a pipeline, the runner merges the pull request itself (squash) as soon as its run passed (`runner/src/work/work-loop.ts`). If GitHub refuses, for example because a required check is still running, the pull request stays open for GitHub or you.

## What checks a pull request

- `factory-check.yml` runs the protected-files check on every pull request and the Factory-Clear check (guardrails and the recipe's checks) on pull requests from this repository. A pull request from a fork is never run next to the factory's secrets.
- GitHub's own branch protection or merge queue decides whether those checks are required. The factory does not run a merge queue of its own. On a private repository on GitHub Free, GitHub cannot require checks.

## When main moves

On every push to the default branch the factory marks finished pull requests done and looks at each open factory pull request. If GitHub says one now conflicts (it asks again a few times while GitHub is still working it out), the factory starts a conflict run on that same pull request. The run merges the default branch into it, resolves the conflicts keeping the intent of both sides, and checks it again. It does not open a new pull request.

## Stacked pull requests

When new work is built on top of a pull request that has not merged, the new pull request opens against that pull request's branch and says "This builds on #N and will move to the main branch when #N merges" (with the real branch name). When the factory merges the lower pull request itself (`auto_merge`), it moves every pull request built on it to the default branch right away. When a person merges it, GitHub moves them when the merged branch is deleted, which is what GitHub does for any stacked pull request.

A stacked pull request is checked by the copy of the factory on its base branch. After the factory is upgraded, a stacked branch that was started earlier may need one update from the default branch. New stacked work starts current.

## A failure on the default branch

When a check fails on the default branch, the factory finds which workflow failed from the check suite's workflow runs, ignores its own workflows, and starts a repair for it unless one is already open.
