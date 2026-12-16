# Phase 2 — Build and Prove the Universal Sandbox

Write `.factory/sandbox/sandbox.json` (`schema: "sandbox/2"`) and `.factory/sandbox/how-to-verify.md`, then **prove for real** that the sandbox installs, boots any required services/daemons, and passes every declared check.

---

## 1. Write `.factory/sandbox/sandbox.json`

Follow `sandbox/2` strictly (all required fields must be present):

- `schema`: `"sandbox/2"`
- `runs_on`: target GitHub Actions runner matching what this repo actually needs (e.g., `"ubuntu-latest"`, `"macos-latest"`, `"windows-latest"`, or a label array for self-hosted/GPU runners).
- `setup`: ordered shell commands that install dependencies and build tools on a fresh runner.
- `services`: `0..N` supporting services (databases, caches, queues, emulators) with `name`, `ready`, and either `image` or `command` plus optional `port`, `env`, `timeout_sec`. Use `[]` if the repo needs none.
- `daemons`: `0..N` app processes to boot for live verification (`name`, `start`, `ready`, optional `port`, `cwd`, `env`, `timeout_sec`). Use `[]` for libraries, CLIs, compilers, or formal specs that have no long-running server.
- `checks`: ordered list of `{ name, command, cwd?, timeout_sec? }` covering the repo's real lint, format, typecheck, build, and test commands.
- `env`: list of `{ name, why, value? | secret? }`.
  - Use literal safe test values (`value`) for throwaway local services (e.g., local test DB URL).
  - Use `secret` references (drawn from `FACTORY_SANDBOX_ENV`) only for real test-mode third-party credentials. Never put production keys here.
- `egress` *(optional, informational)*: hostnames the repo is known to call (package registries, test API hosts). Nothing enforces it: the test machine can reach the internet. Leave it out or `[]` if unsure; never present it as a network limit.
- `cache_inputs`: lockfiles/manifests that key dependency caches (e.g., `["package-lock.json"]`, `["pyproject.toml", "uv.lock"]`, `["Cargo.lock"]`).
- `caches`: directories to cache across runs (e.g., `["node_modules"]`, `[".venv"]`, `["target"]`).
- `seed` *(optional)*: command to seed test fixtures/data after services start.

---

## 2. Write `.factory/sandbox/how-to-verify.md`

Write a concise, concrete, **100% repo-agnostic** guide telling the Blind Verifier how to prove a real change in this specific repository:
- How to build, start, or invoke the artifact (CLI command, library test harness, API endpoint, background worker, mobile/desktop binary, or browser URL).
- What real end-to-end **behavioral contracts** to exercise (input → real processing/state change → observable output).
- What evidence to capture (CLI transcripts, HTTP/API responses, DB/state assertions, test output, diagrams, or screenshots when the repo has a visual UI).
- **Never** assume the repo is a web app or invent browser/UI steps for a non-web repo.

---

## 3. Prove the Sandbox for Real (Zero Caveats)

Validate the schema and run the sandbox locally first — using a **fast ~5-second liveness probe** for any required local service engine (such as Docker) so an unresponsive daemon fails fast instead of stalling setup:

```bash
./.factory/bin/bsf doctor
./.factory/bin/bsf sandbox prove
```

If any check fails, diagnose and fix the recipe or test setup immediately — do not skip failing checks or mask them with fake-pass stubs.

### Repo-Agnostic Cloud-Runner Proof (When Local Cannot Run Target Environment)

Whenever the local machine cannot faithfully execute the repository's declared target runner environment or services — for example:
- OS mismatch between the local machine and `runs_on` (e.g., Windows/macOS laptop configuring a Linux runner, or Linux machine configuring a macOS/Windows runner),
- A required runtime, container engine, or system service declared in `sandbox.json` is unavailable or unresponsive on the local machine, or
- A local port or already-running local service conflicts with the sandbox's throwaway service,

**do NOT shrug and leave a caveat ("it failed locally, hope it passes in CI")**:
1. Commit the draft sandbox recipe on `factory/install` and push the branch.
2. Run a real verification on the declared target GitHub Actions runner (`factory-check.yml` / workflow run on `factory/install`) so the target runner actually executes `bsf sandbox setup` and `bsf sandbox checks`.
3. **Repeated-failure circuit breaker:** if two consecutive proofs fail with the same error fingerprint, stop pushing blind tweaks — download/read the full error log and the failing source/config file, diagnose the real root cause, and fix it before retrying.
4. Iterate until every check passes green on the target runner.

Only proceed to `references/phase-3-guardrails.md` once the sandbox is proved.
