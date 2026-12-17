# Changelog

## Unreleased

- **Usage limits pause the work.** A limit on Claude, Codex, Copilot or Antigravity now waits and resumes by itself (new hourly job, `mode: resume`), instead of blocking. Optional `paused` field on work items; run outcome `paused`.
- **Live sandbox steps.** One plain live line per recipe item, with retries and a heartbeat. "Test machine" is now "sandbox" everywhere.
- **Stacked pull requests.** Work built on an unmerged pull request opens against that branch and says so; it moves to the default branch when the lower one merges or closes.
- **Plain block reasons**, with the raw detail kept apart and redacted. PR text shows what really ran, and file counts come from the same diff GitHub shows. The factory's own checks never create "Fix failing CI check" work.

## 1.0.0 — Streamlined Universal Software Factory

- **Zero-dead-weight 4-workflow architecture:** Replaced 27 workflows and 8 `gh-aw` compiled `.lock.yml` files (`1.28 MB`) with 4 clean GitHub Actions workflows (`factory-chat.yml`, `factory-work.yml`, `factory-check.yml`, `factory-schedule.yml`) and 3 ~200-word freehand prompts in `.factory/prompts/`.
- **Chief of Staff Chat Front Door:** Replaced manual triage forms and issue templates with a sleek Claude/ChatGPT-style chat interface on `/` and `/chat/` (backed by `chats/<id>.json`, conflict-free `refs/factory/inbox/*` browser writes, 10-minute warm session keepalive, 1.5s streaming over `refs/factory/live/*`, inline **Proposed Spec Cards** with `1x / 2x Tournament` toggle, and **Live Pipeline Run Cards** with mid-flight **Steer** input and **Run X-Ray** trajectory drawer).
- **1-VM Autonomous Execution Supervisor (`bsf work`):** Runs sandbox setup, services, and daemons once per run, loops Freehand Builder (`claude --resume` across attempts 1..3 and PR review revisions) → Deterministic Gates (`policy`, `secret scan`, `static`, `formal`, standalone `prose`) → Structurally Isolated Blind Verifier, and pushes directly via Factory App token with zero 4 MB patch limit.
- **100% Repo- & Harness-Agnostic:** Universal `sandbox/2` (`runs_on`, `setup`, `services` `0..N`, `daemons` `0..N`, `checks`, `cache_inputs`), unified path-glob `guardrails/2` (`static`, `formal`, `runtime`, `prose`) with full untruncated `.factory/guardrails/GUARDRAILS.md` sync, GHCR sandbox image caching (`GITHUB_TOKEN`), `check_suite` universal CI failure detection, and a single `nicosuave/memex` local-hook engine covering all 21+ local coding harnesses without editing any agent's config files.
