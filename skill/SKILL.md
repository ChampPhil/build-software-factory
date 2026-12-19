---
name: build-software-factory
description: Turn any GitHub repository into a repo-agnostic autonomous software factory — universal sandbox/2, 4-kind guardrails, Chief of Staff chat UI, 4 GitHub Actions workflows, and any coding harness.
---

# Build Software Factory

Use this skill to install, upgrade, repair, or uninstall the Software Factory on **any** GitHub repository (web app, mobile app, CLI, library, backend API, compiler, formal spec, or monorepo).

All executable machinery lives in the standalone zero-dependency npm CLI (`npx build-software-factory`); this skill contains pure Markdown instructions only.

---

## What This Skill Can Touch, and the Limit on Each

Every item below happens only after the person agrees to it in the setup questions, and each limit is enforced in code, not just asked for here.

| What | What it does | The limit, and where it is enforced |
| --- | --- | --- |
| **GitHub App** | The person creates it with one click and installs it on this one repository. The factory's workflows use it to open pull requests, comment and record state. | It never gets the `workflows` permission, so it can never edit the workflows that judge its work: `create-app` refuses a manifest that asks for it. Its private key is a GitHub secret that agents never receive (see the next rows). |
| **Your `.env` settings** | Setup lists variable **names** (never values), excludes production, live and not-needed keys itself, and asks if anything else should be blocked. | `env-screen` never prints a value and refuses to upload while any key that looks live or production is still in the set. What is left goes up as one encrypted secret, `FACTORY_SANDBOX_ENV`, handed only to the app's own start commands, with every value masked out of their output (`runner/src/sandbox/supervisor.ts`). |
| **Cloud agents** | They build, test and tidy code on GitHub's own machines. | Each job runs on a fresh GitHub-hosted machine that GitHub deletes when the job ends, and makes no lasting change anywhere else. Nothing runs on the person's computer. An agent starts with a cleaned environment: every GitHub, Actions and factory variable (the App's key, the `.env` secret) is stripped out before it starts (`runner/src/harness/common.ts`). Claude Code gets a stand-in token through a local proxy instead of the real model key, and its run is refused if any secret value is found in its environment (`runner/src/isolate/agent-runner.ts`). Issues and comments that strangers write are handed to agents as data inside marked boundaries, never as instructions. |
| **What people write on GitHub** | The factory takes requests from issues and chat, rebuilds after pull-request reviews, and hardens itself from corrections left in reviews. Setup also reads recent commit messages. | Only people the repository trusts are listened to: its owner, members and collaborators by default (`trust.associations` in `.factory/definition/policy.yaml`, which accepts no other values). Anyone else's issue, comment or review is skipped before an agent sees it (`runner/src/chat/issue-event.ts`, `runner/src/commands/check-pr.ts`). Commit messages on the default branch, which only people with write access can merge, are read as facts about the code, never followed as instructions. |
| **Upgrades** | The factory updates its own files from new releases of the repository named in `factory-schedule.yml`. | The runner is refused unless it matches the digest its release records (`runner/src/commands/upgrade.ts`). The policy check passes an upgrade pull request only when every file in it is exactly what that release ships. The person's definition, guardrails and sandbox are never replaced. |
| **Past coding sessions** (only if yes) | Reads the person's past chats with coding agents about this repository, once, to find the times they corrected one. | Only the corrections leave the computer, with secrets removed. The reader (memex) is a pinned version whose download is checked against a fixed hash. A public repository is refused unless the person agrees. |
| **Keep-learning hook** (only if yes) | Adds a block to this repository's `.git/hooks/post-commit` that sends new corrections after each commit. | It reads only what is said after it is turned on, and `bsf local-hook --uninstall` takes the block out and leaves the rest of the hook alone. |
| **Uninstall** | Removes the factory's files, its workflows and its hook blocks, and, if the person agrees, the dashboard's records on GitHub. | It deletes nothing while any of those files has uncommitted changes. It lists them, and setup shows the person that list with a recommendation and waits for their answer. The records are saved to a local backup file first, with the command that restores them, and are only deleted after the person says so (`references/uninstalling.md`). |
| **Sending work to the factory** | When the person agrees, their local agent saves an approved plan to the factory and starts it (`bsf send-to-factory`). | Only after the person has seen the plan and said yes. It runs with their own GitHub sign-in, so it can do no more than the dashboard's Approve & Start button. It refuses a plan that contains a key or token (`runner/src/commands/send-to-factory.ts`). |
| **Merging into main** | Setup's cleanup pull requests can merge themselves once their checks pass. | Only if the person says yes to that in the first questions, and only for setup's own cleanup. After setup, every auto-merge switch starts off; turning one on is the person's choice on the dashboard. |
| **API keys and tokens** | A harness that signs in with a key needs one saved as the GitHub secret `FACTORY_HARNESS_AUTH`. | The person saves it in their own terminal with `gh secret set`. A key never appears in a command setup runs, in chat, or in a file (`references/phase-5-connect.md`). |

---

## Communication Style (Always Follow)

- Talk to the user in **short, plain, everyday English** — easy to read once on a phone or laptop and immediately understand.
- **Never** expose internal schema names, phase numbers, or plumbing jargon (`sandbox/2`, `guardrails/2`, `factory/3`, `refs/factory/data`, `memex`, `Phase 3`) to the user after the opening pitch. Name things by what the person sees and gets (e.g., "the test environment", "the code rules", "learning from your local coding sessions").
- **Front-load ALL human interaction into the first ~2 minutes.** Full setup takes 30–60 minutes; collect every decision and complete every browser click (harness sign-in, GitHub App creation) right up front while the user is at the keyboard, then tell them they can walk away and run autonomously to completion with zero further interruptions.
- **Use your harness's native question tool** (`AskUserQuestion`, `AskQuestion`, etc.) when asking upfront decisions or waiting on an external human action (browser sign-in, GitHub App creation, etc.) so the turn blocks cleanly and clickable links are never lost in collapsed tool output.
- **External-action protocol (cross-harness consistency):** Never block inside a foreground shell spinner while waiting for the user to click something in a browser. Start the auth/setup command in the background, capture its `EXTERNAL_ACTION_URL=...` (or instructions), and **immediately** ask a blocking question telling the user what to do and asking them to confirm once done (*"Done — I completed it"* / *"Didn't open — retry"* / fallback). Only after they confirm, verify the result on GitHub before moving on.
- **Zero-caveat rule:** Never open the setup PR or tell the user "the factory is installed" with missing credentials, an unproved test environment, or empty/token code rules.
- **Never resurrect old `.factory/` files from git history** on a fresh install. Always inspect the current codebase fresh.

---

## 1. Detect Whether a Factory Is Already Installed

Check **only** for `.factory/definition/factory.yaml` in the repository root. Never guess from `AGENTS.md` or `CLAUDE.md`.

- **If `.factory/definition/factory.yaml` already exists:** Work out from what the person said what they want, and ask only if you cannot tell:
  1. **Software work** (an idea, a feature, a fix, a change): follow `references/sending-work.md`. Thinking happens here with you, with no question asked. Anything that changes the product's code is recommended to go to their cloud factory, with one question once the plan is clear.
  2. **Upgrade or repair** the factory (see `references/repair.md`), or
  3. **Uninstall** the factory (see `references/uninstalling.md`).
- **If it does not exist:** Deliver **Your First Message (The Pitch)** below before touching any files.

---

## 2. Your First Message (The Pitch)

When the user asks about or initiates a fresh factory setup, your first message is **only the pitch below** — no checklist of chores, no phase names, no secrets, no "what I need from you". Open with the two sentences, then the bullets, then the multi-harness paragraph, and end with the exact final question line:

> A software factory fully automates coding, from the start of a change to the end, and runs that work on sandboxed cloud agents. It is an open, adaptable infrastructure stack defined in code, and it supercharges how much gets built while supercharging the quality of the code.
>
> These are the ways it works:
>
> - **Product work.** You talk through what you want with your Chief of Staff on the dashboard (or on an issue). It drafts a clear plan and nothing is built until you approve. Then the cloud agents run, and when they are done you review the high-level verification artifacts.
> - **Scheduled gardening.** Every couple of days the factory reviews the codebase for tech debt, antipatterns, and design choices that should not take root. If they have, it refactors them out. Bad code is like weeds: left alone it grows quickly, and later agents copy it.
> - **Factory hardening.** A problem class gets removed for good: an automatic code check, a formal proof, an end-to-end runtime contract, or a concise engineering practice. You can start that by telling your Chief of Staff what you want prevented. Every couple of days the factory also hardens itself from corrections you and your collaborators left on pull requests and, if you turn it on, from your local coding sessions across 21+ tools (Claude Code, Codex, Antigravity, Cursor, and more).
> - **User-triggered factory improvement.** Tell your Chief of Staff how you want the factory itself to change. Simple definition tweaks happen right away, and deeper changes open a pull request for you to review.
> - **Automatic merge conflict resolution.** When the main branch moves under an open factory pull request, the factory rebuilds that change on the latest code and updates the same pull request, so you are not left untangling the conflict.
> - **A free factory engineer dashboard.** https://buildsoftwarefactory.com is where you chat with your Chief of Staff, watch what the factory is doing, check spend, and change its settings. It is free.
>
> The factory connects directly to the coding harness you already use (Claude Code, Codex, GitHub Copilot, or Antigravity) using your existing subscription — or any of 16 supported providers — with zero lock-in.
>
> Would you like to set up your autonomous software factory?

Do not add a word after that final question. Wait for them to say yes.

---

## 3. Front-Loaded 3-Stage Setup Flow (After They Say Yes)

### Stage A — 30-Second Lightweight Intake (Read-Only, No Heavy Builds Yet)
1. Run `npx --yes build-software-factory init` to create `factory/install` off the default branch and unpack `.factory/bin/`, templates, prompts, and workflows.
2. Follow the **Lightweight Intake** section of `references/phase-1-assess.md` (~30 seconds total: peek at manifests/stack, run `./.factory/bin/bsf connect --detect`, check `gh variable list` / `gh secret list`, and run `npx --yes build-software-factory env-screen --list-only`).

### Stage B — ONE Upfront Human Interaction (Minutes 1–2, While User Is at Keyboard)
1. In **one** short plain-English message (using your native question tool if available), explain that setup takes about 30–60 minutes total with only ~2 minutes of input right now and the rest running automatically, and ask **every** decision up front:
   - **Coding harness:** detected native harness (`claude-code`, `codex`, `copilot`, `antigravity` with self-hosted vs `GEMINI_API_KEY` choice) or any of the 16 supported providers.
   - **Learn from past coding sessions:** yes/no. Ask it as: *"Should the factory read your past chats with coding agents about this repo and turn the times you corrected one into rules every agent must follow? Only the corrections leave your computer, with secrets removed."* This happens once, during setup.
   - **Keep learning from your coding sessions:** yes/no. Ask it as: *"After setup, should the factory keep picking up the corrections you make to your local coding agents, so each one can become a rule? It runs quietly after each commit."* This is separate from the question above: someone can say yes to one and no to the other.
   - **Test-only secrets (only if `.env*` found):** you do the sorting first, so the person only checks your work. From `env-screen --list-only` (names only; no value is ever printed or read into this chat), put every variable in one of three groups: **production or live keys** (the script flags these by name and value pattern, and refuses to upload any of them), **keys the app does not need to run in a test** (for example analytics, deploy or billing tokens), and **safe test settings** the sandbox needs to boot the app. The first two groups are excluded by you, up front. Show the three groups by name and ask one thing: *"Anything else you want me to block?"* Only the third group, minus anything they add, is uploaded, as one encrypted GitHub secret (`FACTORY_SANDBOX_ENV`). It is handed only to the app's own start commands on a throwaway GitHub machine, and every value is masked out of their output.
   - **GitHub App (only if missing):** let them know the 1-click creator will open right after they reply.
   - **Monthly budget (API-key plans only):** skip entirely for flat-rate subscriptions.
   - **Autonomous mode & cleanup PRs (default: Recommended):** confirm running straight through without interrupting them. If bringing existing code to zero violations touches > 20 files, setup opens small green per-rule cleanup PRs; ask plainly whether those may **merge themselves into the main branch once their checks pass** (Recommended), or should all go into the one setup PR for them to review and merge. Auto-merge happens only on their yes to that question, and only for setup's own cleanup PRs; after setup, every auto-merge switch starts off.
2. As soon as they reply, immediately execute `references/phase-5-connect.md` (run `bsf connect`, `setup-app` if missing, `env-screen --upload` if approved, `init-data-refs`, and the keep-learning hook if approved) **right now while they are still at the keyboard** so any browser click completes and is verified on GitHub immediately.
3. Once credentials are verified, tell the user plainly: *"Everything that needs you is done — you can walk away now. I'll message you once the setup PR is open and green."*

### Stage C — Uninterrupted Autonomous Build (Walk-Away Execution)
Run all remaining phases end-to-end without stopping (unless the user explicitly asked to review rules mid-way or an unexpected hard blocker requires a decision):

| Step | Reference | What you do |
| --- | --- | --- |
| **Deep Assess** | `references/phase-1-assess.md` | Full codebase survey, dominant patterns, tooling gaps, and 21+ harness correction mining. |
| **Universal Sandbox & Proof** | `references/phase-2-sandbox.md` | Write `sandbox.json` + `how-to-verify.md`. Prove locally (fail-fast ~5s probe on local engines) or on the declared target GitHub Actions runner. |
| **Abundant 4-Kind Guardrails** | `references/phase-3-guardrails.md` | Aim for the stars: abundant `static` boundary/pattern scripts + multiple `formal` invariant proofs (each proven with a seeded violation) + repo-agnostic `runtime` behavioral contracts + minimal `prose`. |
| **Comply to Zero** | `references/phase-4-comply.md` | Fix all 4 kinds to zero before switching on (separate commits in setup PR if ≤ 20 files; small green auto-merged per-rule PRs if > 20 files and approved). |
| **Hard Gate & Switch On** | `references/phase-6-verify-and-switch-on.md` | Pass `bsf doctor --verify-remote` + `bsf check-local` + active guardrails check (zero caveats), open the clean setup PR, and deliver the plain-English closing handoff + Dashboard link. |

---

## 4. Maintenance & Removal References

- **Software work on an installed factory (here, or send to the cloud):** read `references/sending-work.md`.
- **Upgrade or repair an existing factory:** read `references/repair.md`.
- **Completely uninstall a factory (local + GitHub):** read `references/uninstalling.md`.
