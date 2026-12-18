# Architecture

The factory is a set of files that live in your own repository, plus a small command-line program (`bsf`, the runner) that GitHub Actions runs. Nothing runs on a server of ours. You watch and steer it from a static website, the dashboard.

## The pieces

```
 your repo                                         your browser
+----------------------------------------+        +----------------+
| code                                   |  reads |  dashboard     |
| .factory/  definition, guardrails,     | <----- |  (static site) |
|            sandbox, prompts, bin/bsf   |        +----------------+
| .github/workflows/factory-*.yml (4)    | -----> writes pull requests, comments
| refs/factory/data   records (hidden)   |
+----------------------------------------+
        ^ GitHub Actions runs `bsf` on each event
```

- **The definition** says what the factory does: `.factory/definition/factory.yaml` (settings, budget, limits), `policy.yaml` (who may ask, which paths each pipeline may change), the guardrails, and the sandbox recipe `.factory/sandbox/sandbox.json`. A person changes behaviour by changing these files, and a change is reviewed like any other.
- **The runner** (`.factory/bin`) is the program. It is packed as one file plus its schemas, and every workflow runs it as `./.factory/bin/bsf <command>`.
- **The prompts** (`.factory/prompts/`) are the instructions given to the five kinds of agent: Chief of Staff, builder, verifier, PR presenter and sandbox repair.
- **The four workflows** are thin: they choose when to run and call `bsf`. `factory-chat` answers the dashboard and issues. `factory-work` builds a work item. `factory-check` checks pull requests and failures. `factory-schedule` does the daily upkeep and upgrades.
- **The data branch** `refs/factory/data` holds the records the dashboard reads: work items, runs, chats and `state.json`. A second ref holds screenshots and video for pull requests.
- **The dashboard** (`dashboard/`) is a static website. The browser reads and writes your repository with your own GitHub sign-in. A tiny sign-in function (`functions/`, `worker/`) exchanges the sign-in code for a token and stores nothing.

## A change, start to finish

1. A request reaches the Chief of Staff (dashboard chat or an issue). Once you agree, a work item is saved and `factory-work` starts.
2. The runner prepares the sandbox from the recipe, then runs the **builder** agent in a scratch copy of the repository.
3. The runner checks the result with the **guardrails** (static, formal and prose rules, run by the runner) and the recipe's checks. The fourth kind, runtime rules, is handed to the verifier to prove on the running app.
4. A second agent, the **verifier**, which has not seen the builder's reasoning, tests the finished change and passes or fails it. On a failure the builder tries again, up to `limits.max_attempts`.
5. The **PR presenter** writes the pull request in plain words with proof (screenshots, video). The runner pushes the branch and opens it.
6. `factory-check` runs the protected-files check and the Factory-Clear check on the pull request. With `auto_merge` on for that pipeline the runner merges it; otherwise a person does.

If the new work was built on top of a pull request that has not merged yet (a stacked change), its pull request opens against that branch and says so. When the lower one merges, the new one moves to the default branch: the factory does this itself when it merges, and GitHub does it when a person merges and the branch is deleted (`runner/src/work/stack.ts`).

A tournament mode runs two builders in parallel and lets the verifier pick the better one.

## What the agents run on

Agents run through the coding tool you connected with `bsf connect`: Claude Code, Codex, Copilot, Antigravity, or any of twelve more providers through OpenCode (`runner/src/harness/`). They run inside the runner's isolation (see [Security](Security.md)), and the model key stays with the runner. On an API key, every model request from every coding tool goes through a small local server the runner starts (`runner/src/proxy/llm-proxy.ts`: one server, with one adapter per model protocol in `runner/src/proxy/adapters/`). It holds the real key, prices each request from a price list kept in the code, stops the run at its spending allowance and records the agent's trail for the dashboard. A model with no price, or a provider the factory cannot count, does not run on an API key. The runner also starts Claude Code with `--thinking-display summarized`, because the tool leaves the text of its thinking out otherwise, so the dashboard can show short summaries. On a subscription there is no per-request price, so the agent's process is given that one login and nothing else (see [Security](Security.md)).

## Upgrading

The runner and prompts come from the factory's own repository, named once in `factory-schedule.yml`. A daily job compares the installed version with the newest release and, when there is a newer one, opens an upgrade pull request that passes the protected-files check because every file in it is exactly what the release ships. GitHub does not let the factory's app change workflow files, so when a release changes those, the upgrade does everything else and the dashboard shows one Update button that finishes it with your own sign-in. Your times for the daily jobs, your settings, guardrails and recipe are kept.

## The repository layout

| Folder | What it is |
|---|---|
| `runner/` | The runner's source (TypeScript). |
| `shared/` | The shapes of the stored records and the functions both the runner and the dashboard use. |
| `schema/` | The JSON schemas of those records. They are frozen at their major version (`bsf schema-surface --check`). |
| `templates/` | The files installed into a repository: workflows, definition, guardrails, prompts. |
| `cli/` | The built runner, the installer script and the bundled templates that `npx build-software-factory` installs. |
| `skill/` | The setup skill for coding agents. |
| `dashboard/` | The dashboard website. |
| `functions/`, `worker/` | The sign-in function. |
