# Guardrails

A guardrail is one written rule about the code that the factory checks on every change. A change that breaks one does not pass. This page says what a guardrail is, the four kinds, and how each is checked.

All guardrails live in one list: `.factory/guardrails/guardrails.yaml` (schema `guardrails/2`). `bsf guardrails sync` checks the list against its schema and writes a readable copy, `.factory/guardrails/GUARDRAILS.md`, which the agents read.

## What every guardrail has

| Field | Meaning |
| --- | --- |
| `id` | A short unique name. |
| `kind` | `static`, `formal`, `runtime` or `prose`. |
| `status` | `active` (checked), `proposed` (waiting for a person, not checked) or `disabled`. |
| `title` and `why` | What the rule is, and why it exists, in plain words. |
| `paths` | Globs. The rule only runs when a changed file matches one. (If no list of changed files is given, every active rule runs.) |
| `origin` | Optional. Where the rule came from, for example a mined correction. |

## The four kinds

They are listed from strongest to weakest. A rule should use the strongest kind that can check it.

1. **Static** (`kind: static`). A command checks the code without running the app. Extra fields: `command`, `bad_example`, `good_example`, and an optional `count_command` (see "Old violations" below). The command passes with exit code 0 and fails with anything else. Each command may run for 5 minutes. Use it for boundaries between modules, one way of doing a job, banned calls, and hygiene rules.
2. **Formal** (`kind: formal`). A command proves a rule that must always hold, such as a state that can never be reached or a round trip that must give back the same value. Extra fields: `command`, `seeded_violation_command`, optional `time_limit_s` (default 300). The runner runs `command` and it must pass. It then runs `seeded_violation_command`, which plants a known bug and must **fail**. If the planted bug is not caught, the guardrail fails. A proof that cannot catch a bug does not count.
3. **Runtime** (`kind: runtime`). A real behavior that the verifier must see on the running result. Extra field: `check`, a clear and observable statement. The blind verifier reads the runtime guardrails that match the changed files and exercises them. Runtime rules fit the repository: a command line tool gets commands and exit codes, a library gets real calls, a service gets real requests.
4. **Prose** (`kind: prose`). A written rule that code cannot check, judged by a model. Extra field: `rule`, optional `bad_example` and `good_example`. The runner reads up to 30 changed files (4,000 characters of each, 64,000 in all) and asks the model named in `models.prose` for clear violations. If the answer cannot be read, even after one retry, the check fails. It is never counted as a pass.

Prose is the last resort. If a rule can be a short script, make it static. If it is an invariant, make it formal.

### What a static rule can check

A static rule is any check that gives the same answer every time and reads only the codebase. The factory has one kind for all of them, `static`, because what matters is the command, not the technique. From shallowest to deepest, a command can look at:

1. **Text patterns.** A pattern in raw text, with no understanding of the code (a banned word, a secret-shaped string).
2. **Config against a schema.** JSON, YAML or TOML files checked against a schema.
3. **The syntax tree.** A pattern in the parsed structure of the code (a banned call, a required wrapper).
4. **Formatting.** Does the code equal its formatted version?
5. **Types.** What every name and expression actually is.
6. **The import graph.** Which modules import which: cycles, layers, forbidden imports.
7. **The call graph.** Which functions call which: dead code, things that can never be reached.
8. **Control flow.** The paths through a function: complexity limits.
9. **Data flow.** Where a value came from, not just what a line says. `exec(command)` is fine; `exec(command)` where `command` was built from a web request is not.
10. **Duplicated code.**
11. **Two files that must agree.** An API description and its handlers, or migrations and models, where each is fine alone.
12. **Suppressions.** Every disable comment, such as a lint or type-check ignore, needs a written reason.

Higher-level rules are built from these: a file layout is paths plus the import graph, banned APIs are the syntax tree plus types, dead code is the import and call graphs, secrets are text patterns.

Two habits keep a static rule honest. Give it a `bad_example` it must fail on and a `good_example` it must pass. And for a data-flow rule, the good example must still call the dangerous function. If the safe version simply never calls it, the rule has only been shown to ban a useful function, not to follow the data.

## When they run

- **On every factory change.** After the builder finishes, the runner runs the sandbox's own checks, then the static, formal and prose guardrails whose paths match the changed files, then the verifier (which also covers runtime guardrails). The result is four verdicts on the run: static, formal, prose and verifier.
- **On every pull request.** The `Factory-Clear` check runs the sandbox's checks and the static, formal and prose guardrails on the pull request's head commit. It does not run the verifier, so runtime guardrails are not checked there. If a factory run already passed on that exact commit, the check reuses that result.
- **On your machine.** `bsf check-local` runs the sandbox checks, static and formal guardrails for the files you changed. Add `--prose` to run prose rules too. `bsf guardrails run-static`, `run-formal` and `run-prose` run one kind.
- **Before a push, if you want.** `bsf local-hook --install --with-checks` adds a git pre-push hook that runs `bsf check-local`.

## Who may change them

Guardrail files are protected by the path policy in `.factory/definition/policy.yaml`. Product work and gardening may not change `.factory/guardrails/**`. Hardening may (it is allowed `guardrails:tighten`), and so may a reviewed change to the factory's own definition. The one exception is `baselines.json`, which the policy check reads by its contents: any work may lower it, hardening may also add a new rule's old violations, and only the definition path may raise a number that is already there. The check does not compare old and new rules, so a person reviewing a hardening pull request is what makes sure a rule only got stricter.

## Where new rules come from

- **Setup** writes the first set from what it finds in the repository. See [Setup](Setup.md).
- **Hardening** turns corrections and failed runs into new rules. See [Self-Improvement](Self-Improvement.md).
- **You** can ask the Chief of Staff for a rule. It proposes the edit and you review it. An entry with status `proposed` waits for a person to turn it `active` (the dashboard has a button for this).

## Old violations (the ratchet)

A new rule is sometimes broken by code that already exists. Instead of blocking everything, a static rule can say how to count its violations, and the old ones are written down.

- **`count_command`** (optional, static rules only). It prints one violation per line as `path:line: message`. The `:line` is optional, and the shape `grep -n` prints (`path:line:text`) works too. A line that names no file still counts as one violation (under "(unreadable lines)"), so nothing a counter prints can slip past the gate. Exit code 0 (none found) and 1 (found some) are both normal. Any other exit code means the counter itself broke, and the rule fails rather than reading as clean. It runs from the repository root.
- **`.factory/guardrails/baselines.json`** (`baselines/1`) holds, per rule id and per file, how many violations are allowed for now: `{ "rules": { "no-console": { "count": 5, "initial": 9, "recorded_at": "...", "by_file": { "src/a.ts": 3, "src/b.ts": 2 } } } }`. An empty `{ "rules": {} }` means nothing is recorded, and every rule is strict.
- **The gate.** A rule that has both a `count_command` and an entry in `baselines.json` is counted instead of run for pass/fail. It fails when any file has more violations than its entry allows, or a file that is not listed has any. A rule without an entry is strict, exactly as before.
- **Counts only go down.** When a factory run lowers a count, the same change lowers the entry. When a rule reaches zero its entry is removed and the rule is strict from then on. `Factory-Clear` on a pull request that cleared some old violations passes and says how to lock the gain in with `bsf baseline --lower`. Nothing ever raises an entry automatically.
- **Writing it down.** `bsf baseline RULE...` (or `--all`) counts now and records the result. Setup uses it for rules the code already breaks, and hardening uses it for the rules it adds. `bsf baseline --lower` only ever lowers.

`coverage.json` is also installed. It starts with zero floors and no runner command reads it, so no coverage floor is enforced from it.
