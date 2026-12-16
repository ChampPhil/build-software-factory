# Phase 6 — Hard Readiness Gate and Switch On

Never ship a half-configured factory. Every check below must pass with **zero caveats** before you open the setup PR or tell the user the factory is ready.

---

## 1. Hard Readiness Gate (Mandatory)

Run all three checks:

1. **Full config + GitHub remote verification:**
   ```bash
   ./.factory/bin/bsf doctor --verify-remote
   ```
   This verifies:
   - `.factory/definition/factory.yaml`, `.factory/sandbox/sandbox.json`, and `.factory/guardrails/guardrails.yaml` are valid.
   - GitHub has `FACTORY_APP_ID`, `FACTORY_APP_PRIVATE_KEY`, and `FACTORY_HARNESS_AUTH` (or `GITHUB_TOKEN` for Copilot / `ANTHROPIC_API_KEY` legacy) configured.
2. **Local check & guardrail pass:**
   ```bash
   ./.factory/bin/bsf check-local
   ```
   *(If the local machine cannot run the declared target runner environment or services, confirm your Phase 2 cloud-runner proof on `factory/install` is green for the latest commit.)*
3. **Active guardrails check:**
   Confirm `.factory/guardrails/guardrails.yaml` has active rules covering the repo (unless the user explicitly opted out) and `.factory/guardrails/GUARDRAILS.md` is freshly synced.

**Hard stop rule:** If **any** of the above fails, timed out, or is missing, **DO NOT open the setup PR and DO NOT claim the factory is installed.** Tell the user in plain English the exact one thing that is blocking completion and wait until it is resolved and `bsf doctor --verify-remote` exits `0`.

---

## 2. Open the Setup Pull Request

Push `factory/install` and open a clean pull request to the default branch using `gh pr create`.

Write the PR description in **short, plain, everyday English**:
- **What is set up:** test environment, coding harness, active code rules (brief plain-English list), local learning hook status, and any minimal tooling added.
- **Compliance fixes:** summarize any pre-existing violations fixed to bring the codebase to zero (and clearly note any observable behavior change if a rule required one).
- **Verified:** state plainly what ran and passed (local checks, seeded formal invariant proof, cloud-runner proof if used, and remote GitHub credential verification).
- **Next step:** merge the PR, then open the Dashboard.

---

## 3. Closing Handoff

Give the user:
1. The clickable setup **PR link**,
2. Their clickable **Dashboard link**: `https://buildsoftwarefactory.com/?repo=<owner>/<name>`, and
3. A short, plain-English note that once they merge the PR, they can open the Dashboard and start chatting with their Chief of Staff immediately.
