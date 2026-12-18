# Decisions

These decisions are settled: build to them, don't reopen them. Each one below was checked against the code. Where an older decision no longer holds, the table says so and gives what the code does now. If you hit a question these docs don't answer, flag it to the maintainer with options instead of deciding it yourself.

- Read alongside [Principles](Principles.md), [Pipelines](Pipelines.md), and [Architecture](Architecture.md).
- If a decision here seems to block the work, stop and raise it; don't route around it.

## Key decisions and rationale

The factory is an open-source skill and CLI that build a factory into the user's own repository. It runs entirely on GitHub, with nothing hosted by the maintainer.

| Area | Decision | Why |
| --- | --- | --- |
| Reuse first | Every part of the factory reuses a mature open-source tool, GitHub feature or standard when one fits the hard constraints, and is built custom only when none does. The full map is in [Architecture](Architecture.md) | Less code to write, test and secure; users meet tools they already know |
| Product form | A pure-Markdown **skill** (`skill/`) tells the user's coding agent what to ask and run. A zero-dependency **CLI** (`npx build-software-factory`, `cli/`) does the work: it unpacks the files, creates the GitHub App and the data branches. The factory's **definition** (settings, policy, guardrails, sandbox recipe, prompts) is files in the user's repo. Its **runner** (`bsf`) is one packed file in `.factory/bin`. A daily job opens an upgrade pull request (branch `factory/update`) of files that are exactly what the newest release ships, and merges it once the checks pass | A skill can't be always-on, but a repo can. The factory stays defined in code, and the gate logic stays deterministic code that agents can't edit |
| Runtime | **GitHub Actions** listens for triggers and provides compute. Four workflows (`factory-chat`, `factory-check`, `factory-schedule`, `factory-work`) only call the runner, `bsf`. The runner runs the agents in its own isolation. The coding tool is the one the user picks. The factory acts on GitHub as its own GitHub App, created during setup | Zero servers for user or maintainer; any model, any tool |
| Data storage | A **`factory-data` ref** (`refs/factory/data`, outside the branch list). It holds `state.json` (the one summary the dashboard reads), `items/` and `runs/` (one file each), `chats/`, `budget.json`, `hooks/said.json` (captured corrections) and `feedback/` (review text for a rebuild) | Runs never collide. The dashboard reads one summary, not thousands of files. Refs outside `refs/heads/` don't trigger the team's `push` workflows, so factory writes never run their CI |
| Media storage | A **`factory-media` ref** (`refs/factory/media`) holds the proof files a run saves, the agents' step records and the saved builder session. The runner sets no size cap and no expiry on it. *(An earlier plan of two tiers with 12-month retention and a monthly squash is not in the code.)* | A run file must never depend on a workflow run still existing |
| No YAML for users | Every setting a person may change has a dashboard control. It opens a pull request on a `factory-settings/…` branch, labelled `factory:settings`, and the dashboard merges it as the signed-in person once the factory's required checks pass. Where GitHub cannot require checks, the person merges it. Anything without a control goes through the Chief of Staff, which proposes a definition edit as a pull request | The files stay as the stored, reviewable form; the person never needs to know their names |
| Routing requests | The Chief of Staff talks the request through with the person and starts the work only when they agree (`/approve`, or the dashboard's button). Trust is deterministic code (who may ask, in `policy.yaml`). The request text is data. Labels `factory:harden` and `factory:tidy` on an issue choose the hardening or gardening pipeline | A wrong guess has to be cheap to see and undo |
| Dashboard | A **static app** (Next.js static export) reading the GitHub API from the user's browser, with one small sign-in function on the dashboard's own address (`functions/api/auth`) | Free at any scale; user data never touches maintainer servers |
| Dashboard writes | Toggles and approvals **commit to the factory's config files** through pull requests | The UI is a view; the factory stays defined in code |
| Repo | **One public monorepo**: `/skill`, `/cli`, `/runner`, `/shared`, `/schema`, `/templates`, `/dashboard`, `/worker`, `/functions`, `/docs`; Apache-2.0 | Skill, runner and dashboard share the schema contract; one place for stars and issues |
| Pipelines | **Five pipelines**: product work, gardening, hardening, definition (changes to the factory's own definition) and conflict (rebuild after the default branch moved). *(Earlier docs said three.)* | Predictable, easy to reason about, safe to self-improve |
| Self-improvement | **Record everything; harden on a schedule.** The scheduled `harden` job runs every second day. It reads the corrections captured since the last pass and up to five failed or blocked runs, and opens one hardening item that turns the lessons into guardrails. The factory definition changes only through a person's request to the Chief of Staff. *(The scored review, `/practice` and benchmark comparisons are not in the code.)* | The factory can't rewrite its own process, and hardening has no loop that feeds itself |
| Hardening first | A lesson goes to hardening, which writes a guardrail. Guardrails come in four kinds, strongest first: static, formal, runtime, prose. The agent doing the hardening chooses the kind. Prose is the last resort ([Guardrails](Guardrails.md)) | Code checks are reproducible; prose piles up |
| Agents | Fixed roles with one prompt file each in `.factory/prompts/`: Chief of Staff, builder, verifier, PR presenter and sandbox repair. A prose-rule reviewer also runs on `models.prose`. Builder and verifier are always separate. Agents hold no GitHub token | One update reaches every agent. No agent grades its own work |
| Gates | Run **by the factory**, never trusted from the agent. In order: the path policy and a secret scan of the diff, then the sandbox's own checks and the static guardrails, then formal, then prose, then the blind verifier (which also covers runtime guardrails). A failure goes back to the builder, up to `limits.max_attempts` attempts (default 3). Results are recorded per run, and `Factory-Clear` reuses a pass for the same commit. *(Diff-coverage minimums, coverage floors, baselines and mutation testing are not enforced by any code today.)* | An agent reporting "tests pass" isn't evidence |
| Control point | One, everywhere: a **human approves the draft PR** by viewing verification artifacts. Auto-merge is a per-pipeline toggle, all off at first | The reviewer judges outcomes, not code |
| Enforcement | The factory adds two checks to each pull request, `policy` and `Factory-Clear`, and never removes the repo's rules. The `policy` check runs from the default branch's copy of its workflow and compares a factory branch's files with `policy.yaml`. There is no CODEOWNERS. Human pull requests are not held to the path policy. GitHub's own branch protection decides which checks are required. On a private repo on GitHub Free, GitHub cannot require checks | Nothing reaches the default branch from the factory without the gates. A pull request cannot rewrite the check that judges it |
| Merging | Per pipeline: a person merges (the default), or with `auto_merge` on, the runner squash-merges as soon as the run passed. There is no merge queue of the factory's own. A conflict with the default branch is fixed on the same pull request by a conflict run. A pull request stacked on another one waits for it ([The Merge Queue](<The Merge Queue.md>)) | Simple, and uses what GitHub already offers |
| Stacked work | Work built on top of an open pull request opens against that pull request's branch, and shows its own changes only. When the parent merges or closes, the factory moves it to the default branch (`runner/src/work/stack.ts`). It is not auto-merged while it waits for its parent | Follow-up work does not wait, and its diff stays readable |
| Setup | One session, front-loaded. All questions and browser clicks come first, then the rest runs by itself: connect, assess, sandbox, guardrails, bring the code to zero violations, prove, open one setup pull request ([Setup](Setup.md)). The pull request holds only the factory's files. Large cleanups land first as small pull requests | The user is needed for about two minutes, and the setup pull request stays reviewable |
| Correction mining | Setup reads, with permission, the user's past sessions with coding agents for this folder (through memex), and recent revert and fix history, and the rule files the repo already has. After setup, review feedback and local-hook captures are added | Past corrections become guardrails on day one |
| Local work | The local hook is a git `post-commit` hook the developer turns on for themselves. It reads their sessions, keeps what reads as a correction, redacts it and adds it to `hooks/said.json`. It refuses a public repository unless told otherwise. Nothing is captured without it. Every message is kept in a private file on that computer only | Capture only with the person's own consent, and never on a public branch by default |
| Schema | **Versioned and frozen**: `schema/SURFACE.json` records the shape of every schema, and `bsf schema-surface --check` fails a breaking change. Current versions: `factory/3`, `policy/1`, `sandbox/2`, `guardrails/2`, `work-item/2`, `run/2`, `state/1`, `live/2`, `chat/1` | Others will build on it |
| Routing of triggers | Triggers become one standard work item (a file on `factory-data`) mapped to a pipeline | Avoids over-engineering |
| Who can trigger | Agent work starts only from trusted people: owner, member or collaborator (`trust.associations`). Comments, issues and review requests from anyone else are ignored | In a public repo, anyone can open an issue. This prevents prompt injection and strangers burning the user's API budget |
| Trigger sources | GitHub-native triggers only: issues, issue comments, PR reviews that request changes, schedules, failed checks on the default branch, and the dashboard | Zero cost to the maintainer |
| Bot permissions | The factory's GitHub App has no `workflows` permission, so it cannot edit `.github/workflows`. Each job mints its own short token from the app's key. Agents hold no GitHub token, except Copilot's own when it is used on an organization repository | The bot cannot tamper with its own gates |
| Free private repos | Same factory, softer enforcement: GitHub cannot require the factory's checks, so the factory cannot stop a merge there. The dashboard says so and leaves merging to the person. *(The earlier post-push audit and revert pull request are not in the code.)* | Branch protection on private repos needs a paid plan |
| Data privacy | Records live on `refs/factory/data` of the same repository. The data-repo option is gone (`data.location` is accepted and ignored). On a public repo, thinking summaries are left out and saved builder sessions are encrypted, unless `data.sessions` is `always` | In a public repo, everything in the repo, the factory's data refs included, is public too |
| Cost reporting | Every Claude Code request is priced by the runner's local model server from the usage the model company reports, and added to the run and the month (`runner/src/proxy/anthropic-proxy.ts`, `runner/src/lib/prices.ts`). Subscription and credits plans show an estimate only | One figure, measured where the money is spent |
| Harness integration | The coding tool is chosen with `bsf connect` and run through a small driver per tool (`runner/src/harness/drivers/`): Claude Code, Codex, Copilot, Antigravity, and API providers through OpenCode. Only Claude Code goes through the local server that enforces the spending limit | Any tool, with the factory's own limit where the tool allows it |
| Usage limits | When a subscription tool reports its usage limit, the work item pauses with its session, branch and draft pull request kept. The hourly `resume` job carries on when the limit resets. When the tool does not say when, the waits grow (1, 2, 4, 8 hours). After 5 stops in a row with no progress, or more than a day, the item is blocked with one plain message | A usage limit is a pause, not a failure |
| Plain-words reasons | A reason shown to a person is one plain sentence with the real cause and one next step. Raw output is redacted and kept behind a details fold (`runner/src/work/reasons.ts`, `shared/src/plain-text.ts`) | A person should understand it on one read, and never see a command or a secret |
| Pull request text | Each factory pull request opens with an "Agent status" box (ready for review, action needed, needs guidance, or paused) followed by what was done and the proof (`runner/src/work/pr-body.ts`) | The reviewer sees the state before anything else |
| Orchestration | One job (`factory-work`) supervises a whole work item: builder, gates, verifier, PR presenter, in order. Results pass between steps as files in a scratch folder | Fewer moving parts and one place to read a run |
| Sandbox network | The sandbox has full network access. No list of allowed sites is kept or enforced (`egress` in the recipe is a note only) | A list nobody could keep right gave a false sense of safety and broke installs |
| Protected files | The `policy` check refuses a change to `.github/**` or `.factory/definition/**` from a factory branch unless that pipeline may change it. Exempt: files that are exactly what the factory's release ships, and protected files that are already identical on the default branch | An agent can never change the rules it runs under |
| Pipeline coordination | Open work items are listed in `state.json`. A conflict is handled as its own item on the same pull request, and a gardening or hardening pass is skipped while one is already queued or running. Nothing is locked | Prevents wasted, repeated work without serializing the factory |

## Non-goals

These are deliberately out of scope; don't build them, and don't design in ways that require them.

- **Platforms other than GitHub** (GitLab, Bitbucket) → keep adapter seams clean, but ship GitHub only.
- **A hosted backend** of any kind: no maintainer-run servers, databases or queues (beyond the sign-in function that runs on the dashboard's own free Pages site).
- **Capturing human IDE activity** (keystrokes, local edits) → the pull request is the human trace.
- **Broad formal verification** → only checks for critical logic, written as formal guardrails.
- **Enterprise features**: SSO, multi-org admin, audit exports, paid tiers.
- **A configurable everything** → the factory is opinionated; prefer one good default over options.
- **A public, sign-in-free dashboard** for watching a factory work → a later addition.

## Hard constraints

These can't be traded away for convenience or speed.

1. **Zero ongoing cost to the maintainer** → static hosting and free tiers only; nothing that scales cost with users.
2. **The user owns all their data** → code, records, proof and config live in the user's own GitHub; nothing passes through maintainer infrastructure.
3. **Secrets never leave the user's environment** → keys live in repo secrets; anything shown to an agent or stored is redacted first.
4. **The factory is defined in code, and users never touch it** → every setting, rule, role and toggle is a versioned file in the repo; the dashboard and the Chief of Staff make every change, as a pull request or commit with the person's name on it. A user is never told to open or edit a definition file.
5. **Nothing from the factory reaches the default branch without passing the gates.**
6. **Agents can't change the rules they run under** → the path policy blocks factory branches from `.github/**` and the definition. Guardrail files change only through hardening or a reviewed definition change, and a person reviews that pull request.
7. **Adapt, don't replace** → reuse the repo's existing tools (CI, linters, test frameworks, dev environment) before adding new ones.
8. **Harness- and model-agnostic** → no hard dependency on a single agent CLI or model provider.
9. **Open source** → skill, CLI, templates, schema and dashboard all public under a permissive license.
10. **Design around GitHub's limits** → scheduled workflows are disabled after 60 days of inactivity in public repos, and the app cannot edit workflow files.
11. **Local sessions are private by default** → a developer's agent transcripts are read only with their own consent and are never stored where the public can read them.

## Resolved questions

| Question | Decision |
| --- | --- |
| Retry cap | `limits.max_attempts`, 3 by default (1 to 5): attempts per work item before it is blocked with the full failure. `limits.max_revisions`, 3 by default: rebuilds after review |
| Agent CLIs | Claude Code, Codex, GitHub Copilot, Google Antigravity, and 16 or more API providers through OpenCode (`runner/src/harness/providers.ts`) |
| Languages | None is assumed. The factory reads the repo and the sandbox recipe says how to build and test it |
| Dashboard sign-in | "Sign in with GitHub" (a GitHub App, through a Pages Function on the dashboard's own address) is the main way. A pasted token is the fallback |
| Gardening schedule | Daily by default at 06:00 UTC (`pipelines.gardening.schedule`; the dashboard's Cleanup time moves it). One cleanup item looks at up to `limits.files_per_tidy_pr` (20) recently changed files |
| Hardening schedule | Every second day at 08:00 UTC, the second time in `factory-schedule.yml`. It does nothing when no new corrections or failures exist |
| Spend | The budget is a monthly dollar limit (`budget.monthly_usd`, 70 by default) and a per-item limit (`per_item_usd`, 20). Each agent run is given an allowance out of what is left, and the runner's local model server stops a Claude Code agent when it is spent. Product work and conflict fixes may use up to `product_work_hard_stop_pct` (110) of the monthly limit. The limits apply only to API-key billing. Actions minutes are left to GitHub's own spending limit |
| Monorepos | One factory per repo |
| Name | **Build Software Factory**; the skill is `build-software-factory` |
| Slack and Linear | There is no custom webhook receiver. A tool can start work only by creating a GitHub issue or comment as a trusted person. Issues and comments from bot accounts are not answered (`runner/src/chat/issue-event.ts`) |
| Live view | The runner writes a small `live/2` file to a per-run `refs/factory/live/<run-id>` ref at each step change (deleted at run end), including the sandbox's setup steps as they happen. The dashboard polls it |
| Session capture | Off until a developer runs `bsf local-hook --install` on their own computer. A public repository is refused unless `--allow-public` is given |
| Review cadence, benchmarks, `/practice` | Removed. There is no scored review and no benchmark comparison in the code |
