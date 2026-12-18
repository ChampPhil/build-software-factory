# Phase 3 — Write and Prove an Abundant 4-Kind Guardrail Suite

Guardrails are the engineering immune system of an autonomous software factory. **Never ship an empty or token `.factory/guardrails/guardrails.yaml`.**

---

## Core Philosophy: Aim for the Stars (Abundance + Determinism)

1. **With autonomous agents, the old human cost ceiling on guardrails is gone.** Humans stop at 3–5 linters because writing and maintaining 20 architectural boundary scripts and 8 formal invariant proofs takes weeks of tedious labor. Agents can write, prove, and maintain them in minutes. **Be genuinely ambitious and abundant** — encode every meaningful architectural boundary, dominant pattern, critical invariant, and behavioral contract in this repository.
2. **Never lazily copy a thin historical list.** Even if git history contains an earlier `guardrails.yaml`, never resurrect it wholesale — treat past ideas only as inspiration and do a fresh, deep architectural pass over the current codebase.
3. **Push every rule as far left as possible (Determinism Hierarchy):**
   > **`static` > `formal` > `runtime` > `prose`**
   - If a rule can be checked by a deterministic script, AST/grep check, or linter rule, make it **`static`** — never leave it as `prose`.
   - If a rule expresses a mathematical, state-machine, security, isolation, idempotency, or contract invariant over real code, make it **`formal`** (with a seeded-violation proof) — never leave it as `prose`.
   - Reserve **`prose`** strictly as the last resort for nuanced judgment calls that deterministic code genuinely cannot check. A great guardrail suite is **heavily weighted toward `static` and `formal`**, not a wall of prose.

---

## 0. Minimum Toolchain Check

If Phase 1 found that the repository has no linter or formatter at all, include the smallest standard toolchain for its primary language in the setup PR (e.g., `eslint`/`prettier` for JS/TS, `ruff` for Python, `gofmt`/`go vet` for Go, `rustfmt`/`clippy` for Rust) and disclose it clearly in the setup PR summary.

---

## 1. The 4 Guardrail Kinds (`guardrails/2`)

Avoid duplicating checks that are already verbatim in `sandbox.json` `checks[]` — instead, use guardrails for architectural boundaries, dominant-pattern enforcement, executable invariants, end-to-end behavioral contracts, and nuanced engineering practices.

### A. Static (`kind: "static"`) — Make These Abundant
Deterministic rules checked by code without running the app. Write small, fast, self-contained check scripts under `.factory/guardrails/checks/` whenever existing linters don't cover a rule:
- **Module, layer, and vendor boundaries:** every package/layer/integration boundary (e.g., third-party SDKs only imported inside their adapter package; UI never imports DB internals; route handlers never bypass service layers).
- **Dominant pattern enforcement:** single config loader, single HTTP/LLM/DB client, structured logging, typed error envelopes, consistent date/money/serialization helpers.
- **Safety & hygiene:** zero blanket lint/type suppressions (`eslint-disable`, `# noqa`, `@ts-ignore`, `// nolint`), banned dangerous calls (`eval`, raw unparameterized SQL, hardcoded secrets/URLs), no dead/legacy paths, schema/doc/README completeness, public API export boundaries, file-size/complexity budgets.
- **Required fields:** `id`, `kind: "static"`, `status: "active"`, `title`, `why`, `paths` (glob array), `command`, `bad_example`, `good_example`.
- **Optional `count_command`:** a command that prints one violation per line as `path:line: message` (the `:line` is optional; exit 0 or 1 are both normal). Add it to a rule the code already breaks in many places, so the old violations can be recorded and only new ones fail (see Phase 4). Most linters can print this with a "compact" or "unix" output format. A rule without `count_command` stays strict: its `command` must exit 0.

### B. Formal (`kind: "formal"`) — Prove Every Critical Invariant
Executable invariant proofs (property-based tests, fuzz/model checks, exhaustive state-machine verifiers, contract/round-trip proofs, isolation proofs) covering **every critical invariant** in the repository — not just one token check:
- Look for: state-machine legality (illegal transitions impossible), auth/tenant/permission isolation, ID/key/hash determinism, billing/quota/rate-limit/math invariants, idempotency of retries/webhooks/jobs, parser/serializer round-trips, schema compatibility, concurrency/locking safety, and ordering/monotonicity guarantees.
- **Required fields:** `id`, `kind: "formal"`, `status: "active"`, `title`, `why`, `paths`, `command`, `seeded_violation_command`, optional `time_limit_s`.
- **Mandatory Seeded-Violation Proof:** Every `formal` guardrail **MUST** define a real `seeded_violation_command` that temporarily injects a known bug and proves `command` catches it (exits non-zero). A formal check that cannot catch a seeded bug does not count.
- Prove every formal guardrail right now:
  ```bash
  ./.factory/bin/bsf guardrails run-formal
  ```

### C. Runtime (`kind: "runtime"`) — Repo-Agnostic Behavioral Contracts
Real end-to-end behaviors the Blind Verifier must exercise on the built/booted artifact:
- **100% repo-agnostic:** never frame runtime checks as "web app journeys" by default. Match what this software actually does:
  - **CLI / compiler / tool:** real commands, flags, exit codes, stdout/stderr, generated files.
  - **Library / SDK:** real consumer calls, edge inputs, error contracts, invariants.
  - **Backend / API / worker:** real requests, auth rejection vs acceptance, background job execution, persistence across restarts/queries, webhook/queue handling.
  - **Interactive UI (web/mobile/desktop):** real end-to-end flows crossing UI → backend/state → persistence → observable result.
- **No trivial or cosmetic filler:** never waste runtime guardrails on shallow checks like *"page opens"* or *"loading screens match loaded pages"* when real end-to-end behavioral contracts exist.
- **Required fields:** `id`, `kind: "runtime"`, `status: "active"`, `title`, `why`, `paths`, `check` (clear, observable end-to-end assertion).

### D. Prose (`kind: "prose"`) — Only What Code Truly Cannot Check
Concrete engineering practices from `AGENTS.md`, `CLAUDE.md`, mined local corrections, or codebase conventions that cannot be expressed as `static` or `formal`:
- Before adding any prose rule, ask: *"Can I write a 20-line static script or a formal invariant test for this instead?"* If yes, move it to `static` or `formal`.
- Must be specific enough that a reviewer reading a diff can clearly decide pass vs fail.
- **Required fields:** `id`, `kind: "prose"`, `status: "active"`, `title`, `why`, `paths`, `rule`, optional `bad_example`, `good_example`.

---

## 2. Sync & Count Violations

1. Run:
   ```bash
   ./.factory/bin/bsf guardrails sync
   ./.factory/bin/bsf doctor
   ```
   This validates every entry against `guardrails/2` and generates `.factory/guardrails/GUARDRAILS.md`.
2. Run a dry check of your static and formal guardrails to see every existing violation to fix in Phase 4:
   ```bash
   ./.factory/bin/bsf guardrails run-static
   ./.factory/bin/bsf guardrails run-formal
   ```
3. **Only pause here if the user explicitly opted out of autonomous mode** in the upfront intake and asked to review the guardrail list before cleanup. Otherwise proceed straight to `references/phase-4-comply.md`.
