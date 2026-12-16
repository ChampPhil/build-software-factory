---
name: build-software-factory
description: Turn any GitHub repository into a repo-agnostic autonomous software factory — universal sandbox/2, 4-kind guardrails, Chief of Staff chat UI, 4 GitHub Actions workflows, and any coding harness.
---

# Build Software Factory

Use this skill to install, upgrade, repair, or uninstall the Software Factory on **any** GitHub repository (web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo).

All executable machinery lives in the standalone zero-dependency npm CLI (`npx build-software-factory`); this skill contains pure Markdown instructions only.

---

## Communication Style (Always Follow)

- Talk to the user in **short, plain, everyday English** — easy to read once on a phone or laptop and immediately understand.
- **Never** expose internal schema names, phase numbers, or plumbing jargon (`sandbox/2`, `guardrails/2`, `factory/3`, `refs/factory/data`, `memex`, `Phase 3`) to the user. Name things by what the person sees and gets (e.g., "the test environment", "the code rules", "learning from your local coding sessions").
- **Batch your questions into at most 2 human checkpoints:**
  - **Checkpoint 1 (after silent prep):** Summarize what you found, propose the starter code rules, and ask all setup decisions in **one** concise numbered message.
  - **Checkpoint 2 (only if a browser click is needed):** Tell the user the exact browser action needed (e.g., authorizing their coding harness or clicking "Create GitHub App") and **wait** until it completes.
- **Zero-caveat rule:** Never open the setup PR or tell the user "the factory is installed" with missing credentials, an unproved test environment, or empty code rules.

---

## 1. Detect Whether a Factory Is Already Installed

Check **only** for `.factory/definition/factory.yaml` in the repository root. Never guess from `AGENTS.md` or `CLAUDE.md`.

- **If `.factory/definition/factory.yaml` already exists:** Ask the user in plain English whether they want to:
  1. Work on their task locally right now,
  2. Hand it to their Cloud Factory Dashboard (`https://buildsoftwarefactory.com`),
  3. Upgrade or repair the factory (see `references/repair.md`), or
  4. Uninstall the factory (see `references/uninstalling.md`).
- **If it does not exist:** Run the full 6-phase setup below, reading each reference file before executing that phase.

---

## 2. Full 6-Phase Setup Flow

Run Phases 1–3 silently first so you come to the user with real findings and real starter code rules in **Checkpoint 1**, then finish Phases 4–6 cleanly after they approve.

| Phase | Reference | What you do |
| --- | --- | --- |
| **0. Install files** | *(below)* | Run `npx --yes build-software-factory init` to create `factory/install` and unpack `.factory/bin/`, templates, prompts, and workflows. |
| **1. Assess** | `references/phase-1-assess.md` | Survey languages, tooling, CI, dominant patterns, real external integrations, and past local corrections across 21+ harnesses. |
| **2. Sandbox** | `references/phase-2-sandbox.md` | Write `.factory/sandbox/sandbox.json` and `how-to-verify.md`. Prove it for real locally — or on the target GitHub Actions runner if the local machine cannot run the declared environment. |
| **3. Guardrails** | `references/phase-3-guardrails.md` | Draft and prove a real starter set across **all 4 kinds** (`static`, `formal` with seeded-violation proof, `runtime`, `prose`). Never leave `guardrails.yaml` empty. |
| **→ Checkpoint 1** | *(one batched message)* | Present your plain-English summary + proposed starter rules and ask all needed choices in one message (harness, starter rules, local learning hook, test-only secrets if any, budget for API plans only). |
| **4. Comply** | `references/phase-4-comply.md` | Bring the codebase into compliance with all approved rules **before** switching on, in clean commit(s) separate from the factory installation commit. |
| **5. Connect** | `references/phase-5-connect.md` | Initialize hidden data/media refs (`init-data-refs`), connect the chosen harness (`bsf connect`), create the GitHub App if missing (`setup-app`), upload test-only secrets if needed (`env-screen`), and install the local learning hook if approved. |
| **→ Checkpoint 2** | *(only if browser auth needed)* | Wait until any browser click (harness sign-in or GitHub App creation) finishes and is verified on GitHub. |
| **6. Verify & Switch On** | `references/phase-6-verify-and-switch-on.md` | Pass the hard readiness gate (`bsf doctor --verify-remote` + `bsf check-local` + active guardrails check), open the setup PR, and hand off the Dashboard link. |

### Phase 0 — Install the Factory Files

Run from the repository root:

```bash
npx --yes build-software-factory init
```

This checks Node 22+ and `gh auth status`, creates the `factory/install` branch off the default branch, and copies `.factory/bin/bsf`, `.factory/definition/factory.yaml`, `.factory/guardrails/guardrails.yaml`, `.factory/prompts/`, and `.github/workflows/factory-*.yml`.

---

## 3. Maintenance & Removal References

- **Upgrade or repair an existing factory:** read `references/repair.md`.
- **Completely uninstall a factory (local + GitHub):** read `references/uninstalling.md`.
