# Plan To Beautify PRs For All Factory Work

## 1. Problem Diagnosis (Root Cause)

Inspecting live PRs `#195`, `#196`, and `#197` on `ChampPhil/vibecoding-for-marketing` and the PR assembly code in `runner/src/work/work-loop.ts` (lines 466–471) and `runner/src/chat/chief-of-staff.ts` (lines 285–293) reveals why factory PRs currently feel like raw agent logs rather than a polished presentation from a team:

1. **Raw string concatenation instead of presentation.** `work-loop.ts` directly pastes `lastAttempt.builder_report` and `lastAttempt.verifier_breakdown` under two static headings (`## What Changed`, `## Independent Verification`). Both are single-paragraph prose dumps written for the internal retry loop, not for a human reviewer.
2. **Attempt-delta voice leaks into the PR.** On multi-attempt runs (`#196`, `#197`), `lastAttempt.builder_report` narrates *what changed since the prior attempt* (*"I undid the attempt-2 edits..."*, *"The waitlist feature is unchanged... This attempt dealt with..."*) instead of presenting the whole PR cleanly.
3. **Blockers are buried and mislabeled.** When a run is blocked on owner setup (`#196`, `#197`), the required action is dumped inside `## Independent Verification` instead of a prominent top-of-PR callout explaining the real cause and the exact next step.
4. **Verification artifacts & visualizations are invisible.** Proof media (screenshots, SVGs, recordings, CLI/API transcripts) is already uploaded to `refs/factory/media`, yet the PR neither embeds static visual proof nor links to the Dashboard proof viewer. PR `#197` literally says *"Screenshots and transcripts are in the attempt-3 media folder, not in git."*
5. **No deep links to dense details & no interactive visualization path.** There are no links to the Dashboard run view, Chief of Staff chat thread, GitHub Actions run log, or session replay, and no way for a PR to surface interactive JSX visualizations via the Dashboard's sandboxed `JsxSandbox`.
6. **Direct definition edit PRs & settings PRs are bare.** `chief-of-staff.ts` (`applyDefinitionEdit`) and `dashboard/lib/apply-settings.ts` open minimal PRs without consistent status callouts, visual summaries, or deep links.

---

## 2. Design Principles (Aligned with `AGENTS.md`)

1. **Permissive structure — zero repo-kind assumptions.** Never force repo-specific templates (such as mandatory "Before / After" tables, "Desktop vs. Mobile" grids, or forced "Architecture Diagram" sections). The PR body adapts to the *actual* repo and change: a 1-file guardrail tweak stays crisp and short; a complex UI, API, CLI, compiler, or infrastructure change uses whatever combination of prose, bullets, tables, Mermaid diagrams, embedded proof images/GIFs, observed-output snippets, and interactive Dashboard visualizations best communicates *that* work.
2. **Minimal universal bookends + freehand middle.** The runner owns only the universal facts true for *every* PR in *every* repo (truthful top status banner + bottom Checks & Deep Links footer + collapsible dense details). A fast, well-prompted **PR Presenter** owns the entire middle freehand.
3. **Plain, bottoms-up English.** Every PR reads as if a strong engineering team worked in the background and is now handing you a clear, scannable, visually pleasing brief — with dense logs, transcripts, and attempt histories one click away via clean footer links.
4. **Secure by construction.** Every file produced by the PR Presenter (markdown and optional `.jsx` visualizations) is scanned with `scanDiffForSecrets` before being posted to GitHub or uploaded to `refs/factory/media`. Interactive `.jsx` visualizations render exclusively inside the Dashboard's opaque-origin `<iframe sandbox="allow-scripts">` (`JsxSandbox`) — never unguarded HTML/JS.
5. **Fast & resilient.** The PR Presenter is a single-turn, low-cost, bounded pass (strict budget and timeout cap). If it ever times out, errors, or is disabled, a clean deterministic fallback renderer produces a well-structured PR body so PR creation is never blocked.
6. **Defined in code.** The presenter prompt lives in `templates/prompts/pr-presenter.md` (synced into `.factory/prompts/pr-presenter.md` and bundled with the skill), so any repository can customize its PR voice in code.

---

## 3. Target PR Anatomy (Permissive Structure)

Every factory PR (across all 5 pipelines: `product_work`, `hardening`, `gardening`, `definition`, and `conflict`, including `pr-revision` updates, plus Chief of Staff direct edits and Dashboard settings PRs) follows this lightweight 3-part frame:

### Part A — Minimal Universal Top Banner (Runner-Generated)
One GitHub Alert reflecting the truthful run outcome:
- **Passed:**
  ```markdown
  > [!TIP]
  > **Ready for review** · `product_work` · 2 attempts · 6m 14s · 7 files (`+214` / `-31`)
  ```
- **Blocked (needs owner action):**
  ```markdown
  > [!WARNING]
  > **Action needed before this can pass** · `product_work`
  >
  > <Plain-English root cause & exact next step from owner_setup_needed>
  ```
- **Escalated / Failed:**
  ```markdown
  > [!CAUTION]
  > **Needs your guidance** · `product_work` · 3 attempts
  >
  > <Concise statement of what blocked completion>
  ```

### Part B — Freehand Team Brief (PR Presenter Output)
Authored freehand by the PR Presenter in `templates/prompts/pr-presenter.md`. The presenter decides the right sections, depth, and visuals for *this* specific PR:
- **Concise narrative & key points** describing the *whole* PR from a human reviewer's perspective.
- **Static visualizations (native in GitHub PRs):**
  - Native ```` ```mermaid ```` diagrams (flowcharts, sequence diagrams, state diagrams, ER diagrams, XY charts) whenever a visual clarifies how pieces fit together.
  - Inline proof images / SVGs / animated GIFs from `refs/factory/media` using the verified commit-SHA blob URL (`https://github.com/<owner>/<repo>/blob/<mediaCommitSha>/<path>?raw=true`).
    - *Verified on private repo `ChampPhil/vibecoding-for-marketing` (`refs/factory/media` SHA `0948416e4dd737a61222649ffd9fea7ff3a35c51`):* GitHub's Contents API resolves orphan-ref commit SHAs cleanly and GitHub's GFM renderer (`POST /markdown`) preserves `blob/<sha>/<path>?raw=true` directly (no unauthenticated Camo rewrite), so signed-in viewers on `github.com` see images inline on **both public and private repos** via GitHub's session-backed 302 redirect to a signed `raw.githubusercontent.com` token URL. The Dashboard Proof Gallery footer link provides an OAuth-authenticated viewer fallback for external IDE/mobile clients that do not forward `github.com` cookies.
  - Compact observed-output code blocks (CLI transcripts, API responses, test/benchmark summaries) when the proof is textual.
- **Dynamic / interactive visualizations (via Dashboard `JsxSandbox`):**
  - Because GitHub's Markdown sanitizer strips `<script>` and `<iframe>`, interactive visualizations cannot execute inside GitHub itself.
  - Whenever an interactive visualization genuinely illuminates the PR (e.g., interactive state/flow explorer, interactive chart, live before/after parameter comparison, architecture dependency explorer), the Builder, Verifier, or PR Presenter writes a self-contained `.jsx` artifact to `$BSF_OUT_DIR/media/<name>.jsx`.
  - The PR embeds a static preview (Mermaid diagram or captured screenshot, if present) paired with a prominent deep link: **`Open interactive visualization in Dashboard →`** pointing directly to `/runs/?id=<runId>&artifact=<name>.jsx` where `JsxSandbox` renders it live.

### Part C — Minimal Universal Footer (Runner-Generated)
1. **Checks & Verification Table** (compact, human-readable — explaining *why* a check was skipped, e.g., *"Skipped — no matching files"* vs *"Not reached — stopped at static gate"*).
2. **Deep Links Bar** (only links that exist for this run — no bloated `<details>` log dumps in the PR body):
   - **Full Run, Attempt History & Verifier Breakdown** (`<dashboardUrl>/runs/?id=<runId>`)
   - **Interactive Visualizations** (if any `.jsx` artifacts were uploaded, linked directly to `/runs/?id=<runId>&artifact=<name>`)
   - **Chief of Staff Thread** (`<dashboardUrl>/chat/?id=<chatId>`, when launched from chat)
   - **GitHub Actions Log** (`https://github.com/<repo>/actions/runs/<actionsRunId>`)
   - **Linked Issue** (`Closes #<issue>`)

---

## 4. Prompt Engineering Blueprint for `templates/prompts/pr-presenter.md`

Per modern prompting handbooks (Anthropic Claude Prompt Engineering Guide & OpenAI Prompting Guide), the PR Presenter prompt will be crafted around six high-leverage design patterns:

1. **Clear Role, Audience & Goal Up Front**
   - Define the persona precisely: an engineering lead presenting a team's completed (or blocked) background work to a busy repository owner on GitHub.
   - Explicit success criterion: after one fast read, the reviewer has a clear mental model of *what* changed, *why* it matters, *how* it was verified, and *what to look at next* — with zero retry-loop noise.

2. **XML-Delimited Input Context (Prompt-Injection Resilient & Cleanly Scoped)**
   - Feed all dynamic run data inside explicit XML tags so instructions and repo content never blur:
     - `<run_meta>` (pipeline, outcome, attempts, branch, base, diff stats)
     - `<spec>` (the plaintext spec / request goal)
     - `<diff_summary>` (`git diff --stat` + bounded excerpt of the final diff against base)
     - `<gate_results>` (static, formal, prose, verifier verdicts and summaries)
     - `<builder_notes>` (condensed builder reports across attempts — explicitly marked as internal working notes, *not* to be echoed verbatim)
     - `<verifier_observations>` (what the independent blind verifier actually exercised and observed)
     - `<proof_artifacts>` (structured manifest of every uploaded media file: filename, kind, role, inline GitHub URL, Dashboard URL, and short text excerpt for small text/transcript files)
     - `<owner_blocker>` (present only when blocked/escalated)

3. **Permissive Structure & Proportional Calibration**
   - Explicitly instruct the model to **choose the structure and length proportional to the change**:
     - Small/single-file config, guardrail, or typo PR → 1–2 short sections, no unnecessary diagrams or padding.
     - Feature, refactor, bug fix, or multi-component PR → clear overview, grouped key changes, and whichever visual/proof artifacts genuinely help explain and prove the change.
   - Explicitly forbid forcing repo-specific templates (never invent "Before/After" or "Mobile/Desktop" sections unless that evidence actually exists and fits).

4. **Visual & Artifact Decision Rules**
   - **Mermaid diagrams:** Include a ```` ```mermaid ```` diagram (flowchart, sequence, state, ER, or XY chart) *only* when a visual genuinely clarifies a flow, interaction, or architecture change. Follow GitHub Mermaid hygiene (quote labels with special characters, avoid HTML tags, keep diagrams readable with ≤ 12–15 nodes).
   - **Inline proof images/GIFs/SVGs:** Embed the most informative proof images from `<proof_artifacts>` using their exact provided URLs with clear captions. Never invent or alter URLs.
   - **Textual proof (CLI/API/test output):** Show a brief, high-signal excerpt (≤ 20 lines) when it proves behavior better than prose, and let the Dashboard footer link carry the full transcript.
   - **Optional interactive `.jsx` visualizations:** If an interactive visual (such as a clickable flow explorer, interactive data chart, or state simulator) would meaningfully help the reviewer inspect the change, write a clean self-contained React component (default export, no external imports beyond React) to `$BSF_OUT_DIR/media/<slug>.jsx` and reference its Dashboard link in the PR brief. Skip `.jsx` generation when static visuals or prose already tell the whole story cleanly.

5. **Strict Grounding, Honesty & Voice Rules**
   - **Truthfulness:** Every claim, file path, test count, and check status must come directly from the XML inputs. Never claim a check passed if `<gate_results>` says `fail` or `skip`. Never fabricate URLs or artifact names.
   - **Whole-PR voice:** Write about the final diff as a single cohesive change. Never write *"In attempt 3 I undid attempt 2..."* or reference internal retry mechanics in the main brief.
   - **Bottoms-up plain English (from `AGENTS.md`):** Say what the thing is before what changed; short ordinary words; one idea per sentence; name things by what a person sees; no internal factory jargon.
   - **Blocked/escalated clarity:** When `<run_meta>` outcome is `blocked` or `failed`, lead with what works so far, the real root cause of the blocker, and the single clearest action the owner can take.

6. **Compact Anti-Pattern / Contrast Examples (Without Locking Layout)**
   - Include 2 short "Avoid vs. Prefer" snippets illustrating:
     - *Attempt-delta scratchpad dump* vs. *cohesive whole-PR summary*.
     - *Wall of unformatted prose* vs. *scannable key points + embedded proof + deep link*.
   - Output contract:
     - Write the final freehand Markdown directly to `$BSF_OUT_DIR/pr-brief.md` (no brittle JSON-escaping of Markdown).
     - Optionally write `$BSF_OUT_DIR/pr-meta.json` with `{ "suggested_title": string | null, "revision_note": string | null }`:
       - `suggested_title`: populated **only** when the existing work-item title is a generic scheduled label (e.g., `"Scheduled codebase tidy"`, `"Scheduled hardening guardrail pass"`), upgrading it to a specific, human-readable PR title (explicit user-authored titles are always preserved unchanged).
       - `revision_note`: populated **only** when updating an existing PR (`mode === "pr-revision"` or `pipeline === "conflict"` on an existing PR) — a crisp 2–3 line summary of what changed in this revision, posted as a PR comment so the reviewer gets a clean update without cluttering the whole-PR description.

---

## 5. Implementation Workstreams

### Workstream 1 — Schema & Shared Types (`shared/`, `schema/`)
- **`shared/src/types.ts` & `schema/run.json`:**
  - Extend `ProofMediaKind` with `"jsx"` (`"video" | "image" | "text" | "json" | "svg" | "cast" | "jsx"`).
  - Extend `ProofMedia.role` with `"presenter"` (`"builder" | "verifier" | "presenter"`).
  - Add optional `media_commit_sha?: string | null` on `RunDoc` (so Dashboard and PR links know the exact `refs/factory/media` commit).
- Verify backward compatibility with `npm run schema-check`.

### Workstream 2 — Media Commit SHA & Artifact Collection (`runner/src/state/store.ts`, `runner/src/work/work-loop.ts`)
- **`runner/src/state/store.ts`:**
  - Update `uploadMediaFiles` to return `Promise<string | null>` (returning the commit SHA already produced by `this.media.commitWithRetry(...)`, or `null` when `files.length === 0`).
- **`runner/src/work/work-loop.ts`:**
  - Teach `collectMediaFiles` to recognize `.jsx` / `.tsx` files as `kind: "jsx"` and allow `role: "builder" | "verifier" | "presenter"`.
  - Scan all text-like media artifacts (including `.jsx`, `.svg`, `.md`, `.txt`, `.json`) with `scanDiffForSecrets` before upload so no secret ever reaches `refs/factory/media`.
  - Upload builder + verifier proof media **before** running the PR Presenter pass so the presenter receives the exact `mediaCommitSha` and real embeddable GitHub URLs (if the presenter emits any new `.jsx` or `.svg` visualization, upload those in a second lightweight commit and update the URLs in the rendered PR body).

### Workstream 3 — PR Presenter Prompt & Runner Module (`templates/prompts/pr-presenter.md`, `runner/src/work/pr-presenter.ts`, `runner/src/work/pr-body.ts`)
- **`templates/prompts/pr-presenter.md`:**
  - Author the carefully engineered presenter prompt per Section 4.
- **`runner/src/work/pr-presenter.ts`:**
  - Build the XML-delimited context payload (`<run_meta>`, `<spec>`, `<diff_summary>`, `<gate_results>`, `<builder_notes>`, `<verifier_observations>`, `<proof_artifacts>`, `<owner_blocker>`).
  - Run a fast, single-turn presenter pass using the **fast model tier** (`config.models.chief_of_staff`, bounded to `maxTurns: 3` and a tight cost cap so it takes ~5–10s and a few cents rather than builder-tier latency/cost; read-only against the repo).
  - Read `$BSF_OUT_DIR/pr-brief.md`, optional `$BSF_OUT_DIR/pr-meta.json` (`suggested_title`, `revision_note`), and any optional presenter-generated `.jsx`/`.svg` visualizations in `$BSF_OUT_DIR/media/`.
  - Validate & sanitize: run `scanDiffForSecrets` on the generated Markdown, metadata, and `.jsx` files; strip any accidental top-level duplicate status banner; verify any embedded URLs belong to the known artifact manifest or repo.
  - On any failure/timeout/low-credit condition, return `null` cleanly so `pr-body.ts` falls back gracefully.
- **`runner/src/work/pr-body.ts`:**
  - Pure, unit-tested renderer `renderPrBody(input)` that assembles:
    1. **Top Status Banner** (`[!TIP]` / `[!WARNING]` / `[!CAUTION]`) with plain-English outcome, pipeline, attempt count, duration, and diff scope (`N files · +X / -Y`).
    2. **Freehand Team Brief** from `pr-presenter.ts` (or a clean, structured deterministic fallback using bulleted summary + embedded image proof + verifier summary if the presenter was skipped/failed).
    3. **Bottom Footer**:
       - Human-readable **Checks & Verification** table (translating `skip` into meaningful context like *"Skipped — no matching files"* or *"Not reached"*).
       - **Deep Links** bar (Full Run / Attempt History / Verifier Breakdown & Proof Media in Dashboard, Interactive Visualizations if present, Chief of Staff thread, Actions log).
       - `Closes #<issue>` when linked.
  - Also export a lightweight `renderDefinitionEditPrBody(...)` helper so **Chief of Staff direct definition edit PRs** (`runner/src/chat/chief-of-staff.ts`) share the exact same crisp, visually polished aesthetic (status callout, plain-English summary, file diff table, deep link to the Chief of Staff chat thread).

### Workstream 4 — Wire Into All Factory PR Call Sites
- **`runner/src/work/work-loop.ts`:**
  - Replace the 6-line raw concatenation at lines 466–471 with the PR Presenter + `renderPrBody(...)` pipeline.
  - Works identically for **all 5 pipelines** (`product_work`, `hardening`, `gardening`, `definition`, and `conflict`), both initial PR creation (`POST`) and PR revision updates (`PATCH`), and both single-candidate and tournament runs.
  - **Specific titles for scheduled runs:** When the work-item title is a generic scheduled label and the presenter returns `suggested_title`, use it as the PR title (always preserving explicit user-authored titles).
  - **Clean revision comments:** When updating an existing PR (`PATCH` on `pr-revision` or `conflict`), keep the PR body as a cohesive whole-PR brief AND post a concise 2–3 line comment (`revision_note`) summarizing what changed in this update.
  - Pass `dashboardUrl` (from `factory.json` if set, defaulting to `https://buildsoftwarefactory.com`), `actionsRunId`, `chatId`, `diffStat`, `mediaCommitSha`, and all collected `ProofMedia`.
  - Also pass the presenter's concise summary (when available) into the Chief of Staff `pipeline_result` card so the chat thread and PR speak with the same crisp voice!
- **`runner/src/cli.ts` (`bsf preview-pr`):**
  - Add a lightweight local dry-run command (`bsf preview-pr [--base main] [--spec <file>] [--no-llm]`) that runs the PR Presenter + `renderPrBody` against the current repo diff (or a fixture) and prints the rendered Markdown in seconds — enabling rapid prompt tuning without waiting for a full build+verify loop.
- **`runner/src/chat/chief-of-staff.ts`:**
  - Update `applyDefinitionEdit` to use `renderDefinitionEditPrBody(...)` instead of the bare 6-line string.
- **`dashboard/lib/apply-settings.ts`:**
  - Polish the settings-save PR body to use the same clean GitHub Alert + summary + deep link style.
- **`templates/prompts/builder.md` & `templates/prompts/verifier.md`:**
  - Add one light sentence noting they may also save helpful visual proof (screenshots, SVGs, diagrams, transcripts, or optional `.jsx` interactive visualizations) into `$BSF_OUT_DIR/media/` when it genuinely proves their work — keeping both prompts short and freehand.

### Workstream 5 — Dashboard Proof Gallery & Interactive `.jsx` Viewer on Runs Page (`dashboard/`)
- **`dashboard/app/runs/page.tsx` & `dashboard/components/run-proof-gallery.tsx`:**
  - Read the `attempts[].media` entries from `RunDoc` (`run/2`) and render a clean **Proof & Visualizations** section right on `/runs/?id=<runId>`:
    - **Interactive Visualizations (`.jsx`):** Rendered live inside the existing sandboxed `JsxSandbox` (`dashboard/components/jsx-sandbox.tsx`), with support for `?artifact=<filename>` deep-linking/auto-scrolling straight from the GitHub PR!
    - **Visual Proof (`.png`, `.jpg`, `.webp`, `.gif`, `.svg`):** Authenticated fetch from `refs/factory/media` with crisp grid + click-to-zoom lightbox.
    - **Recordings (`.mp4`, `.webm`):** Inline `<video controls>` player.
    - **Transcripts & Logs (`.txt`, `.json`, `.cast`):** Expandable code viewer + download button.
- Ensure `dashboard/lib/github.ts` methods used for media fetching stay compliant with `dashboard/test/github-no-store.test.ts`.

### Workstream 6 — Skill Bundling, Tests, Verification & Rollout
- **Unit & Integration Tests:**
  - `runner/test/pr-body.test.ts`: Test `renderPrBody` across all outcomes (`passed`, `blocked`, `failed`), single vs. multi-attempt, presenter output vs. deterministic fallback, private/public media URL generation, secret redaction, `.jsx` interactive deep links, and `renderDefinitionEditPrBody`.
  - `runner/test/pr-presenter.test.ts`: Test XML context construction, URL allowlist/sanitization, secret scanning of generated markdown & `.jsx` files, and graceful fallback on timeout/error.
  - `dashboard/test/run-proof-gallery.test.ts`: Verify `.jsx`, image, video, and transcript media classification and deep-link handling.
- **Build & Bundle Pipeline (in exact required order):**
  1. `npm run schema-check`
  2. `npm run typecheck`
  3. `npm run lint`
  4. `npm test` (runner + dashboard)
  5. `npm run build`
  6. `npm -w @bsf/runner run bundle`
  7. `npm run bundle:skill` (after runner bundle so `skill/assets/MANIFEST` hashes match)
- **Live Proof & Rollout:**
  - Open PR on `ChampPhil/build-software-factory`, verify all CI checks pass, merge to `main`, and tag a new release.
  - Update global skill via `npx skills update -g`.
  - Sync `ChampPhil/vibecoding-for-marketing` (`.factory/bin/*`, `.factory/prompts/pr-presenter.md`, updated `builder.md`/`verifier.md`) and verify with `bsf doctor`.
  - Run a real live PR proof (or preview against a live work item) to confirm the rendered GitHub PR — including Mermaid diagrams, inline proof media, deep links, and interactive `.jsx` view on `https://buildsoftwarefactory.com` — looks genuinely great.

---

## 6. Files Affected Summary

| Area | Files |
| :--- | :--- |
| Schemas & Types | `shared/src/types.ts`, `schema/run.json` |
| Prompts | `templates/prompts/pr-presenter.md` *(new)*, `templates/prompts/builder.md`, `templates/prompts/verifier.md` |
| Runner | `runner/src/state/store.ts`, `runner/src/work/pr-presenter.ts` *(new)*, `runner/src/work/pr-body.ts` *(new)*, `runner/src/work/work-loop.ts`, `runner/src/chat/chief-of-staff.ts`, `runner/src/cli.ts` |
| Dashboard | `dashboard/components/run-proof-gallery.tsx` *(new)*, `dashboard/app/runs/page.tsx`, `dashboard/lib/apply-settings.ts` |
| Tests | `runner/test/pr-body.test.ts` *(new)*, `runner/test/pr-presenter.test.ts` *(new)*, `dashboard/test/run-proof-gallery.test.ts` *(new)* |
| Bundles & Skill | `skill/runner/*`, `skill/assets/*` (via `bundle` + `bundle:skill`) |
