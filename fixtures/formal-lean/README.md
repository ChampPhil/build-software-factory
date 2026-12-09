# formal-lean

Build Software Factory fixture: a small repository with one formal guardrail,
proven in Lean 4.

The rule: handing out a workspace never takes the count past the limit.
`src/claims.js` is the code; the proof is in
`.factory/guardrails/formal/claim-limit/`.

- `Claims.lean` defines the same step as the code and proves it stays within the limit.
- `seeded/Claims.lean` is the seeded violation: the step forgets to check the
  limit, so the proof cannot be completed. Lean must reject it.

`setup.sh` installs elan (Lean's installer) and one pinned Lean toolchain into
the formal cache folder (`FACTORY_FORMAL_CACHE`) once. The toolchain is about
250 MB the first time, which is why the folder is cached between runs. The
`gates-on-fixtures` CI job runs `test/formal-fixtures.test.ts` against this
fixture with the real checker.
