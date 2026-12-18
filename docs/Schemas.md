# Schemas

Every file the skill, the runner and the dashboard share has a JSON Schema in `/schema`. The TypeScript types in `shared/src/types.ts` match them, and the runner checks a file against its schema when it reads or writes it.

## Conventions

- **Formats:** files a person may edit through the dashboard are YAML (`factory.yaml`, `policy.yaml`, `guardrails.yaml`). Machine-written files are JSON.
- **Every file carries `schema: <name>/<major>`**, for example `run/2`. A reader rejects a major version it does not know.
- **IDs:** work items `wi_<ULID>`, runs `run_<ULID>`, chats `chat_` plus 4 to 40 letters, digits, underscores or hyphens. A ULID is 26 characters and sorts by time.
- **Times:** ISO 8601 in UTC. **Money:** USD as a number. **Durations:** whole seconds.
- **Where files live:** the definition in `.factory/definition/`, the sandbox in `.factory/sandbox/`, the guardrails in `.factory/guardrails/`, and the prompts in `.factory/prompts/`. Records live on the data ref, `refs/factory/data`. Proof files, step records and saved sessions live on the media ref, `refs/factory/media`. Live status for a run lives on `refs/factory/live/<run-id>`.

| Schema file | Schema tag | What it describes |
| --- | --- | --- |
| `factory.json` | `factory/3` | The factory's settings |
| `policy.json` | `policy/1` | Who may ask, and which paths each pipeline may change |
| `sandbox.json` | `sandbox/2` | How to build, run and check the repository |
| `guardrails.json` | `guardrails/2` | The list of guardrails |
| `work-item.json` | `work-item/2` | One request |
| `run.json` | `run/2` | One run of the factory on a request |
| `state.json` | `state/1` | The summary the dashboard reads first |
| `chat.json` | `chat/1` | One Chief of Staff conversation |
| `live.json` | `live/2` | What a run or a chat is doing right now |
| `_common.json` | none | Shared pieces: IDs, pipeline names, the four gate verdicts |

## What is on the data ref

| Path | Holds |
| --- | --- |
| `state.json` | The summary (`state/1`) |
| `items/<work-item-id>.json` | One work item (`work-item/2`) |
| `runs/<run-id>.json` | One run (`run/2`) |
| `chats/<chat-id>.json` | One chat (`chat/1`) |
| `budget.json` | The month and what has been spent in it |
| `hooks/said.json` | Corrections captured for the next hardening pass, up to 200, newest last |
| `feedback/<work-item-id>.json` | The latest review text, read when a pull request is rebuilt |

## Factory settings (`.factory/definition/factory.yaml`, `factory/3`)

The agents cannot change this file. A person changes it through the dashboard, or through a pull request the Chief of Staff proposes.

```yaml
schema: factory/3
harness:                          # optional; written by `bsf connect`
  driver: claude-code             # claude-code | codex | copilot | antigravity | opencode
  auth: subscription              # subscription | api_key | github_token | self_hosted
  provider: anthropic             # optional; used with opencode
  base_url: null                  # optional
  max_ai_credits: null            # optional, 1 to 10000
models:                           # a model name for each use
  chief_of_staff: sonnet          # chat replies and the PR text
  builder: opus
  verifier: sonnet
  prose: sonnet                   # judging prose guardrails
budget:
  monthly_usd: 70
  per_item_usd: 20
  product_work_hard_stop_pct: 110 # 100 to 200: product work and conflict fixes may go this far past the monthly limit
pipelines:
  product_work: { auto_merge: false }
  gardening:    { auto_merge: false, schedule: "0 6 * * *" }
  hardening:    { auto_merge: false }
  definition:   { auto_merge: false }
  conflict:     { auto_merge: false }
limits:
  chat_thread_usd: 3
  chat_warm_minutes: 10           # 1 to 30
  max_attempts: 3                 # 1 to 5: tries at one request before it is blocked
  max_revisions: 3                # 1 to 5: rebuilds after review
  step_time_budget_sec: 3600      # 60 to 14400: one agent step
  concurrency: { max_runs: 5 }    # 1 to 20
  files_per_tidy_pr: 20           # 1 to 100
data:
  sessions: auto                  # auto | always | never
```

- `data.sessions` decides what is saved of the builder's session and thinking. On a public repository, `auto` encrypts the saved session and leaves thinking summaries out. `always` keeps both. `never` saves no session.
- Dollar limits stop work only on API-key billing. On a subscription or credits plan, the cost is an estimate.
- These keys are still accepted so old files load, and nothing reads them: `budget.monthly_actions_minutes`, `pipelines.hardening.schedule`, `limits.hardening_review_hours`, `sandbox.*`, `data.location`, `triggers.*`, `enforcement.mode` and `human_prs.run_gates`.

### Settings a person may change from the dashboard

The list is `dashboard/lib/settings.json` (`settings/1`). Each entry has an `id`, the dotted `path` in `factory.yaml`, a kind, bounds and the words the dashboard shows. A value's range comes from `schema/factory.json`.

| id | Path | Values |
| --- | --- | --- |
| `monthly_budget` | `budget.monthly_usd` | 1 to 100000 |
| `per_item_budget` | `budget.per_item_usd` | 1 to 100000 |
| `product_work_hard_stop_pct` | `budget.product_work_hard_stop_pct` | 100 to 200 |
| `auto_merge_product_work`, `auto_merge_gardening`, `auto_merge_hardening`, `auto_merge_definition_change`, `auto_merge_conflict_fix` | `pipelines.*.auto_merge` | on or off |
| `model_chief_of_staff`, `model_builder`, `model_verifier`, `model_prose` | `models.*` | a model name |
| `gardening_hour` | `pipelines.gardening.schedule` | a daily hour, 0 to 23 (UTC). It also moves the first time in `factory-schedule.yml` |

A settings change is a pull request on a `factory-settings/…` branch, labelled `factory:settings`.

## Policy (`.factory/definition/policy.yaml`, `policy/1`)

```yaml
schema: policy/1
trust:
  associations: [OWNER, MEMBER, COLLABORATOR]
paths:
  definition: [".factory/definition/**"]
  guardrails: [".factory/guardrails/**"]
  protected:  [".github/**", ".factory/definition/**"]
pipelines:
  product_work: { may_change: [code, tests] }
  gardening:    { may_change: [code, tests] }
  hardening:    { may_change: [code, tests, "guardrails:tighten"] }
  definition:   { may_change: [definition, guardrails, code, tests] }
  conflict:     { may_change: [code, tests] }
```

- `trust.associations` are the GitHub roles whose issues, comments and review requests the factory acts on. At least one is required.
- A change to a file matching `paths.definition` needs `definition`. A file matching `paths.guardrails` needs `guardrails` or `guardrails:tighten`. Any other file matching `paths.protected` is refused for every pipeline.
- The `policy` check runs this on pull requests from `factory/<pipeline>/…` branches, and the runner runs it before it pushes. See [Security](Security.md).
- Optional and unused: `paths.tests`, `sandbox_repairs`, `trust.accept_label`, `trust.require_write_access` and a pipeline's `requires`.

## Sandbox recipe (`.factory/sandbox/sandbox.json`, `sandbox/2`)

Required: `schema`, `runs_on`, `setup`, `services`, `daemons`, `checks`, `env`, `cache_inputs`, `caches`. Optional: `egress`, `seed`. See [The Sandbox](<The Sandbox.md>).

```json
{
  "schema": "sandbox/2",
  "runs_on": "ubuntu-latest",
  "setup": ["npm ci"],
  "services": [{ "name": "db", "image": "postgres:16", "port": 5432, "ready": "pg_isready", "env": {}, "timeout_sec": 60 }],
  "daemons": [{ "name": "app", "start": "npm start", "ready": "curl -f http://localhost:3000", "port": 3000, "cwd": ".", "env": {}, "timeout_sec": 60 }],
  "checks": [{ "name": "test", "command": "npm test", "cwd": ".", "timeout_sec": 600 }],
  "env": [{ "name": "DATABASE_URL", "value": "postgres://localhost/test", "why": "A throwaway test database" }],
  "egress": [],
  "cache_inputs": ["package-lock.json"],
  "caches": ["node_modules"],
  "seed": "npm run seed"
}
```

- `runs_on` is a runner label, or a list of labels. `services` and `daemons` may be empty lists.
- A service has `image` or `command`. A daemon has `start`. Both need `ready`, a command that passes when it is up.
- An env entry has `value` (a safe literal) or `secret` (a name taken from the `FACTORY_SANDBOX_ENV` secret), and always a `why`.
- `egress` is a note of hosts the repository calls. Nothing enforces it.

## Guardrails (`.factory/guardrails/guardrails.yaml`, `guardrails/2`)

`{ schema: "guardrails/2", guardrails: [ … ] }`. Every entry has `id`, `kind`, `status` (`active`, `proposed` or `disabled`), `title`, `why` and `paths`, and may have `origin`. The rest depends on `kind`:

| Kind | Extra required fields | Optional |
| --- | --- | --- |
| `static` | `command`, `bad_example`, `good_example` | `count_command` |
| `formal` | `command`, `seeded_violation_command` | `time_limit_s` |
| `runtime` | `check` | |
| `prose` | `rule` | `bad_example`, `good_example` |

How each kind is checked is in [Guardrails](Guardrails.md). Setup also installs `baselines.json` (`baselines/1`) and `coverage.json` (`coverage/1`) next to it.

`baselines.json` is `{ schema: "baselines/1", rules: { <guardrail id>: { count, initial?, recorded_at?, by_file? } } }`. `by_file` maps a path to the number of old violations allowed there, and `count` is their sum. A rule with no `by_file` is held to the total. `initial` is the count when the rule was first recorded and never changes. The runner reads and lowers it, and `{ rules: {} }` is valid. `count_command` prints one violation per line as `path:line: message`. See [Guardrails](Guardrails.md).

`coverage.json` starts with zero floors and no runner command reads it.

## Work item (`items/<id>.json`, `work-item/2`)

One request, from the moment it is agreed to the moment it is merged or dropped.

```json
{
  "schema": "work-item/2",
  "id": "wi_01JD8Z...",
  "pipeline": "product_work",
  "status": "pr_open",
  "title": "Export button downloads an empty file",
  "chat_id": "chat_ab12",
  "issue": 142,
  "pr": 311,
  "branch": "factory/product_work/01jd8z...",
  "spec_markdown": "...",
  "spec_version": 1,
  "agreed_at": "2026-11-18T23:40:00Z",
  "attempts": 1,
  "spent_usd": 1.84,
  "blocked_reason": null,
  "waiting": null,
  "created_at": "...",
  "updated_at": "..."
}
```

- `status`: `proposed`, `queued`, `running`, `pr_open`, `merged`, `blocked`, `escalated` or `dropped`. A run that stopped without a result is `blocked`, `escalated` or `dropped`, and approving the plan again starts a new one.
- `blocked_reason` is one plain sentence. `blocked_detail` holds the redacted raw text, for a details fold only.
- `waiting` is a plain sentence while the request waits (for a free slot, a sandbox fix or a usage limit).
- `paused` is set while the work waits for a usage limit to reset: `until` (or null if the tool did not say), `reason_plain`, `hits` and `first_hit_at`. The item stays `queued` and keeps its session, branch and draft pull request. See the `resume` job in [Setup](Setup.md).
- `stacked_on` (`pr`, `branch`) is set when the work was built on another open pull request, so its pull request opens against that branch.
- `repair` (`state`: `fixing`, `fixed` or `gave_up`; `attempt`; `of`) is set when the sandbox failed under this request.
- Also optional: `candidates` (1 or 2, where 2 is the two-builder tournament), `revisions`, `dispatch_mode`, `latest_session_run_id`, `builder_session_id`.

## Run (`runs/<id>.json`, `run/2`)

One file per run, written when the run ends.

- Required: `id`, `work_item`, `pipeline`, `pr`, `issue`, `head_sha`, `actions_run_id`, `started_at`, `ended_at`, `duration_sec`, `cost_usd`, `outcome`, `gates`, `attempts`, `sandbox_edits`.
- `outcome`: `passed`, `failed`, `blocked`, `running`, `cancelled` or `paused`.
- `mode`: `standard`, `tournament`, `pr-revision`, `setup-trial`, `sandbox-repair` or `resume`.
- `gates` holds four verdicts: `static`, `formal`, `prose` and `verifier`, each `pass`, `fail`, `skip` or `blocked`.
- Each entry in `attempts` has the builder's report, whether it said it was complete, that attempt's `gates`, `verifier_verdict` and `verifier_breakdown`, the proof `media` (each with `name`, `kind`, `path`, `role`), paths to the `trajectories`, `cost_usd` and `duration_sec`.
- Also optional: `winner_candidate` (`A` or `B`), `media_commit_sha`, `harness_driver` and `billing_mode` (`api`, `subscription` or `credits`).

## State (`state.json`, `state/1`)

The one file the dashboard loads first. The runner rewrites it with each work item, run and chat change.

- `recent_chats`, `open_items` (work items), `recent_runs` (short run summaries), `merge_queue` (pull request numbers), `warm_chat` and `metrics` (runs, merged, merged without edits, cost and average duration over 30 days).
- `workflow_update` is set while an upgrade waits for a person to press Update on the dashboard, because it changes workflow files the factory's app may not write. It has `version`, `upstream`, `ref`, `files` and `noticed_at`.

## Live status (`live/2`)

While a run or chat is going, the runner writes one small file to `refs/factory/live/<id>` at each step. It deletes the ref when the run ends. The dashboard polls it.

- `kind` is `chat` or `work`. `stage` is a plain sentence. For a work run, `step` is `sandbox`, `build` or `check`.
- `lines` is the feed. Each line has `at`, `kind` (`stage`, `tool`, `thinking`, `text`, `steer`, `gate` or `error`) and `text`. The sandbox's setup steps appear as `stage` lines while they run.
- Also: `spent_usd`, `budget_usd`, `attempt`, `max_attempts`, and `actions_run_id` and `check_run_id` for linking.

## Chat (`chats/<id>.json`, `chat/1`)

A conversation: `id`, `title`, optional `issue`, `created_at`, `updated_at`, `spent_usd` and `turns`. A turn has `id`, `role` (`user` or `assistant`), `actor`, `at` and `text`. It may carry a `proposed_spec` (`version`, `pipeline`, `title`, `spec_markdown`, optional `candidates`), a `proposed_definition_edit`, a `launched_work_item`, attachments and a `pipeline_result` card.

Messages sent by the dashboard to a running chat or run travel as short-lived envelopes on `refs/factory/inbox/…` refs. Their kinds are `chat_turn`, `steer`, `approve`, `apply_definition_edit` and `drop`.

## Versioning

Schemas change only in additive steps inside a major version, so a repository's data stays readable.

1. **Additive changes** (a new optional field) keep the major version. Readers ignore fields they don't know.
2. **Breaking changes** need a new major release of the factory, with the schema's tag raised (`run/2` to `run/3`).
3. **Config changes** arrive as a pull request. Runner upgrades arrive as the daily upgrade's pull request (branch `factory/update`), which changes only the factory's own files. The runner version a repository uses is in `.factory/bin/VERSION`, and the repository releases come from is `FACTORY_REPOSITORY` in `factory-schedule.yml`.

### How this is enforced

`schema/SURFACE.json` records the shape of every schema at the frozen major (now 2, frozen on 2026-12-15): each node's type, property names, required list, `additionalProperties`, enum members, pattern, `$ref` and bounds.

`bsf schema-surface --check` compares the live schemas with that file and prints each breaking difference. It fails if there is one that is not covered by a raised major. Differences are of three kinds:

| | Example | Result |
|---|---|---|
| additive | a new optional property; a required field becoming optional; a bound loosening | allowed |
| widening | a new enum member | allowed, but called out: a reader ignores unknown fields, and rejects unknown values of a field it knows |
| breaking | a property removed; an optional field becoming required; a type, pattern, const or `$ref` change; an enum member removed; `additionalProperties` closing; a bound tightening | **fails** unless the schema's major was raised |

`bsf schema-surface --freeze` rewrites the file once the change is allowed.
