# Contributing

Read [AGENTS.md](AGENTS.md) first. Every change must keep the factory's three properties:

1. **Defined in code.** Behaviour lives in code and definition files, reviewed like any other change. Nothing is hidden in a dashboard setting or a manual step.
2. **Integrable.** It works with any repository. Never write a repository's name, a product's name or a stack's quirks into the factory.
3. **Secure.** Agents work in a sandbox with only the access a step needs. No secret is ever readable by an agent or written into a log, a comment, a pull request or a file.

Fix the root cause, not the one case that was reported. A fix is good when the same kind of failure can no longer happen in a case nobody has reported yet.

Everything the factory says to a person (comments, status lines, pull request text, the dashboard, errors) is written in plain, simple English: say what the thing is, what happened, why it matters and the one next step.

## Where things live

| Folder | What it is |
|---|---|
| `runner/` | The runner, `bsf` (TypeScript). The work loop is `runner/src/work`, the guardrails `runner/src/guardrails`, the sandbox `runner/src/sandbox`, the agent tools `runner/src/harness`, the local server that prices and records every model request `runner/src/proxy`. |
| `shared/` | The shapes of stored records and the functions the runner and the dashboard both use. |
| `schema/` | The JSON schemas of those records, frozen at their major version. |
| `templates/` | The files installed into a repository: the four workflows, the definition, the guardrails, the five prompts. |
| `cli/` | The built runner, the installer and the bundled templates that `npx build-software-factory` installs. Generated. |
| `skill/` | The thin setup skill for coding agents. Pure Markdown. |
| `dashboard/` | The dashboard (a static Next.js site). |
| `functions/`, `worker/` | The sign-in function. |
| `fixtures/`, `tests/` | Sample repositories and the tests that run the gates and the sandbox on them. |

## Making a change

```bash
npm ci
npm run typecheck
npm run lint
npm test
```

CI runs the whole suite (typecheck, lint, tests, the schema check, the Windows tests, the dashboard's browser tests, the guardrail and sandbox runs on the fixtures, and the CLI install check). You do not need to run all of it on your own machine; run the test for the part you changed and let CI run the rest.

**After you change the runner or anything in `templates/`, rebuild the installed copy:**

```bash
npm -w @bsf/shared run build   # if shared changed, or its build is stale
npm -w @bsf/runner run bundle
npm run bundle:cli
```

CI fails ("the vendored runner matches the source", "the CLI bundled files match the templates") if you forget. `CHANGELOG.md` is also bundled, so changing it needs `npm run bundle:cli` too.

## Adding a harness adapter

A harness is a coding tool the factory can run, such as Claude Code or Codex. Each is a driver in `runner/src/harness/drivers/`, and the existing five (`claude-code`, `codex`, `copilot`, `antigravity`, `opencode`) are the examples.

A driver implements `HarnessDriver` (`runner/src/harness/types.ts`):

- `runSession` runs one agent step and returns its exit code, session id, final text, spend, trajectory and, when a plan's usage limit stopped it, a typed `limit` (see `runner/src/harness/limits.ts`).
- `runOneShot` runs a single question and answer.

Then register it: add its id to the shared driver ids, add it to `DRIVERS` in `runner/src/harness/index.ts`, teach `detect.ts` how to see that it is installed and signed in, and add its providers to `providers.ts`.

**The bar, checked by tests and by reading the code:**

1. **Every model request goes through the runner's local server** (`runner/src/proxy`). That is how the spending limit is enforced, how the agent's trail is recorded, and why the agent never holds the real key. A tool whose requests cannot be sent through it cannot be a harness.
2. **The agent's environment is clean.** It gets a proxy address and a token that only works there. It never gets a GitHub token, a model key or any app secret (`assertCleanAgentEnv`).
3. **A usage limit is reported in the same shape for every tool.** Read the tool's own docs or source for its "limit reached, resets at X" message and fill `limit` from that, not from word matching.
4. **Cost is measurable.** The models have prices the runner knows, or the run is marked as included in a subscription.

## Guardrails

Guardrails are `static`, `formal`, `runtime` or `prose` entries in `.factory/guardrails/guardrails.yaml` (`guardrails/2`; the engine is `runner/src/guardrails/engine.ts`, the shapes are in `shared/src/types.ts`). A rule must carry what proves it: a static rule is a command that fails on a bad example and passes on a good one. If you add a rule, add a test that shows both.

## Live proofs

Two scripts run the factory for real on a private test repository. They cost real money and take a long time, so they are not part of `npm test`, and you should read the header of each before running one:

- `node tests/live/setup/run.mjs` runs a full setup on a synthetic app (`fixtures/ledgerly`).
- `node tests/live/requests/run.mjs <scenario> --repo OWNER/REPO --out FILE.json` runs a request's whole life. It can carry on from a stopped run with `--resume`.

Slowness is a bug. When a run drags, find the bottleneck and fix it before you run it again. Reproduce a failure in a unit or integration test first, and re-run only the step that changed.
