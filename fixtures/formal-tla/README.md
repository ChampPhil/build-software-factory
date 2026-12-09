# formal-tla

Build Software Factory fixture: a small repository with one formal guardrail,
checked by TLA+'s model checker (TLC).

The rule: never more than three workspaces are claimed, even when several
sign-ups happen at once. `src/claims.js` is the code; the proof is in
`.factory/guardrails/formal/claim-limit/`.

- `ClaimLimit.tla` claims in one step (check and claim together), so the limit holds.
- `seeded/ClaimLimit.tla` is the seeded violation: it checks first and claims
  later, so four people can all see room and all claim. TLC must reject it.

`setup.sh` installs the checker into the formal cache folder
(`FACTORY_FORMAL_CACHE`) once, pinned by checksum. It needs Java on the machine.
The `gates-on-fixtures` CI job runs `test/formal-fixtures.test.ts` against this
fixture with the real checker.
