# Changelog

## Unreleased

- **Usage limits pause the work.** A limit on Claude, Codex, Copilot or Antigravity now waits and resumes by itself (new hourly job, `mode: resume`), instead of blocking. Optional `paused` field on work items; run outcome `paused`.
- **Live sandbox steps.** One plain live line per recipe item, with retries and a heartbeat. "Test machine" is now "sandbox" everywhere.
- **Stacked pull requests.** Work built on an unmerged pull request opens against that branch and says so; it moves to the default branch when the lower one merges or closes.
- **Plain block reasons**, with the raw detail kept apart and redacted. PR text shows what really ran, and file counts come from the same diff GitHub shows. The factory's own checks never create "Fix failing CI check" work.
- **Thinking summaries show up.** Claude Code leaves the text of its thinking empty unless it is started with `--thinking-display summarized`, so the factory now passes it (not for a run that keeps thinking private). The proxy also asks for summaries on requests that carry their own "omitted" and never records an empty thinking block. The live feed shows one growing thinking line.
- **Run cards say what ran.** A run shows *What ran* (Build, Check and the guardrail checks) and *What the agents did*, a section per try with a row per agent that opens its full trail, in place of the old four-check list.
- **"Agent status", not a tip.** The factory's box in a pull request is headed *Agent status* on GitHub and on the dashboard, coloured by its status word.
- **Upgrades no longer turn red on stale branches.** The policy check ignores protected files that are identical to the default branch's copy, so a branch that was started before the default branch moved is not stopped for files it did not touch.
- **Old stored block reasons read plainly.** The dashboard runs every stored reason through the same plain-words check the runner uses (`plainStoredReason`), so a raw command or a password in an old record is never shown.
- **The dashboard allows the host's visitor counter, and nothing else.** Its content security policy lists exactly Cloudflare's counter script and its report address.
- **Fewer GitHub calls.** The dashboard stops asking for records that are gone and backs off after "not found", and the live feed replaces a growing line instead of repeating it.

## 1.0.0 — Streamlined Universal Software Factory

- **Zero-dead-weight 4-workflow architecture:** Replaced 27 workflows and 8 `gh-aw` compiled `.lock.yml` files (`1.28 MB`) with 4 clean GitHub Actions workflows (`factory-chat.yml`, `factory-work.yml`, `factory-check.yml`, `factory-schedule.yml`) and 3 ~200-word freehand prompts in `.factory/prompts/`.
- **Chief of Staff Chat Front Door:** Replaced manual triage forms and issue templates with a sleek Claude/ChatGPT-style chat interface on `/` and `/chat/` (backed by `chats/<id>.json`, conflict-free `refs/factory/inbox/*` browser writes, 10-minute warm session keepalive, 1.5s streaming over `refs/factory/live/*`, inline **Proposed Spec Cards** with `1x / 2x Tournament` toggle, and **Live Pipeline Run Cards** with mid-flight **Steer** input and **Run X-Ray** trajectory drawer).
- **1-VM Autonomous Execution Supervisor (`bsf work`):** Runs sandbox setup, services, and daemons once per run, loops Freehand Builder (`claude --resume` across attempts 1..3 and PR review revisions) → Deterministic Gates (`policy`, `secret scan`, `static`, `formal`, standalone `prose`) → Structurally Isolated Blind Verifier, and pushes directly via Factory App token with zero 4 MB patch limit.
- **100% Repo- & Harness-Agnostic:** Universal `sandbox/2` (`runs_on`, `setup`, `services` `0..N`, `daemons` `0..N`, `checks`, `cache_inputs`), unified path-glob `guardrails/2` (`static`, `formal`, `runtime`, `prose`) with full untruncated `.factory/guardrails/GUARDRAILS.md` sync, GHCR sandbox image caching (`GITHUB_TOKEN`), `check_suite` universal CI failure detection, and a single `nicosuave/memex` local-hook engine covering all 21+ local coding harnesses without editing any agent's config files.
