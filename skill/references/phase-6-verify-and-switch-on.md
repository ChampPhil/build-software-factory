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
3. **Abundant active guardrails check:**
   Confirm `.factory/guardrails/guardrails.yaml` has a real, active suite covering static checks, seeded formal proofs, runtime behavioral contracts, and any remaining prose practices, and `.factory/guardrails/GUARDRAILS.md` is freshly synced.
4. **Real Cloud-Runner Harness & Sandbox Proof (`setup-proof`):**
   Push `factory/install` to GitHub. Pushing `factory/install` automatically triggers the `setup-proof` job in `.github/workflows/factory-check.yml` on the declared target GitHub Actions runner, which runs:
   - `./.factory/bin/bsf harness ensure && ./.factory/bin/bsf harness test` with the real GitHub secrets (`FACTORY_HARNESS_AUTH` / `GITHUB_TOKEN`), proving the CLI installs, resolves on `PATH`, authenticates, and executes a real model turn in the cloud.
   - `./.factory/bin/bsf doctor && ./.factory/bin/bsf sandbox prove`, proving the full universal sandbox end-to-end (services, seed, checks, and daemons) on the target runner.
   Wait until `setup-proof` finishes green (`gh run list --branch factory/install --workflow factory-check.yml`). If it fails (model slug, auth, permissions, or sandbox), diagnose the real error from the run logs, fix it, push, and wait until `setup-proof` is green.

**Hard stop rule:** If **any** of the above fails, timed out, or is missing, **DO NOT open the setup PR and DO NOT claim the factory is installed.** Diagnose and fix the root cause (or report the exact blocker if it requires user action) and wait until `bsf doctor --verify-remote` exits `0` and `setup-proof` is green.

---

## 2. Open the Setup Pull Request

Push `factory/install` and open a clean pull request to the default branch using `gh pr create`.

Write the PR description in **short, plain, everyday English**:
- **What is set up:** test environment, coding harness, summary of the active code rules (automatic checks, formal proofs, end-to-end runtime contracts, review rules), how many past corrections became rules, whether the factory keeps learning from local coding sessions, and any minimal tooling added.
- **Compliance fixes:** summarize any pre-existing violations fixed to bring the codebase to zero (listing any small per-rule cleanup PRs already merged cleanly, and clearly noting any observable behavior change if a rule required one).
- **Verified:** state plainly what ran and passed (sandbox proof locally or on the target cloud runner, seeded formal invariant proofs, static/runtime checks, and remote GitHub credential verification).
- **Next step:** merge this PR, then open the Dashboard.

---

## 3. Plain-English Closing Handoff

Deliver a crisp closing message in plain English covering:
1. The clickable setup **PR link** (and note that merging it switches the factory on).
2. Their clickable **Dashboard link**: `https://buildsoftwarefactory.com/?repo=<owner>/<name>` — where they can chat with their Chief of Staff, watch runs, check spend, and adjust settings.
3. What happens automatically once merged:
   - Scheduled gardening checks the codebase every couple of days and cleans up drift.
   - Scheduled hardening turns recurring PR and local corrections into permanent code rules.
   - **From now on, nothing the factory makes joins `main` without your approval** — every auto-merge switch starts off on the Dashboard's Factory page. (The only pull requests that merged themselves were setup's own cleanup pull requests, and only because they said yes to that at the start. Say so if any did.)
4. How to use it day to day, in one or two sentences: *"Keep brainstorming and planning with me here like always. When an idea is ready to build, I'll show you a short plan and ask if you want your cloud factory to build it."* (This is `references/sending-work.md`; do not explain how it works.)
5. *"Nothing else is waiting on you."*
