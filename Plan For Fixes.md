# Plan For Fixes

This plan addresses every issue captured in the live evidence (`Evidence_1.png`, `Evidence_2.png`, `Evidence_3_Taken_On_Phone.jpg`, `Evidence_Text_Comments.txt`) and upgrades the Chief of Staff chat experience with multi-round pipeline threads, full visual/file communication, sandboxed interactive JSX rendering, and fast direct factory-definition edits.

Every change adheres to `AGENTS.md`: **defined in code**, **100% repo-agnostic**, **secure by default**, **fast**, and **fixing root causes rather than symptoms**.

---

## Summary of Workstreams

| # | Workstream | Root Cause / Goal | Primary Areas |
|---|---|---|---|
| **1** | **Chat Layout, Mobile Drawer & Nav Badge Fixes** | Hardcoded `calc(100dvh - 58px)` + outer footer overflow causes header clipping; mobile sidebar stays open side-by-side; `needs` badge sits on `/` (`Chat`) instead of `/requests/`. | `dashboard/components/shell.tsx`, `dashboard/components/chat-workspace.tsx`, `dashboard/styles/globals.css` |
| **2** | **Remove `+ New request` & Pipeline Forms** | Redundant with Chief of Staff chat; clutters desktop and mobile headers. | `dashboard/components/shell.tsx`, `dashboard/components/app.tsx` |
| **3** | **Multi-Round Chief of Staff Threads** | `work-loop.ts` never writes pipeline results back to `chats/<chat_id>.json`; `PipelineRunCard` hardcodes `live={null}` and disappears once an item leaves `open_items`. | `runner/src/work/work-loop.ts`, `runner/src/chat/chief-of-staff.ts`, `dashboard/components/chat-workspace.tsx`, `schema/chat.json` |
| **4** | **Full Visual & File Communication (In + Out)** | Chief of Staff currently exchanges plain text only; cannot receive user files or return generated documents, images, videos, or arbitrary files. | `schema/chat.json`, `shared/src/types.ts`, `dashboard/lib/github.ts`, `dashboard/components/chat-workspace.tsx`, `runner/src/chat/chief-of-staff.ts`, `templates/prompts/chief-of-staff.md` |
| **5** | **Sandboxed Interactive JSX & Diagrams in Chat** | Enable Claude-Artifact-style interactive visualizations, charts, and diagrams in chat without ever exposing the user's GitHub token or page origin. | `dashboard/components/jsx-sandbox.tsx`, `dashboard/components/chat-workspace.tsx`, `dashboard/public/_headers`, `templates/prompts/chief-of-staff.md` |
| **6** | **Direct Factory Definition Edits (Fast Path)** | Simple `.factory/` tweaks currently require a full Builder + Verifier VM run; allow schema-validated, policy-checked direct edits from Chief of Staff while retaining the full `definition` pipeline for complex changes. | `runner/src/chat/chief-of-staff.ts`, `runner/src/guardrails/engine.ts`, `schema/chat.json`, `dashboard/components/chat-workspace.tsx`, `templates/prompts/chief-of-staff.md` |
| **7** | **Tests, Build, Deploy & Pilot Rollout** | Verify desktop + mobile (`390×844`), security boundaries, and live chat/pipeline round-trip; deploy dashboard and sync `ChampPhil/vibecoding-for-marketing`. | `runner/test/*`, `dashboard/test/*`, `v1.0.x` release, pilot repo |

---

## Workstream 1: Chat Layout, Mobile Drawer & Nav Badge Fixes

### Root Causes Observed in Live Evidence
1. **Desktop & mobile vertical clipping (`Evidence_1.png`, `Evidence_2.png`):**
   - `Shell` renders `<header className="top">` + `<div id="content">` + `<footer className="foot">`.
   - `.chat-shell` hardcodes `height: calc(100dvh - 58px)`. Because the header (~68px desktop, ~108px mobile) + `.chat-shell` + `.foot` (~70px) exceeds `100dvh`, the outer page scrolls and pushes `.chat-sidebar-top` ("New chat" + collapse button) and `.chat-open-sidebar` underneath the sticky `.top` header.
2. **Mobile sidebar overlaps & pushes chat off-screen (`Evidence_3_Taken_On_Phone.jpg`):**
   - `sidebarOpen` defaults to `true` even on phones (`<= 760px`).
   - `.chat-shell` lacks `position: relative`, so `.chat-sidebar.open { position: absolute; top: 0; bottom: 0; left: 0; }` anchors to the document root behind the 2-row mobile header and covers the left 268px of the viewport with no backdrop or tap-outside dismiss.
3. **Wrong nav badge (`Chat 9` / `Chat 8` in `Evidence_1.png`, `Evidence_2.png`):**
   - `dashboard/components/shell.tsx` attaches the `needs` counter (open work items / PRs / proposed guardrails waiting on the owner) to `n.href === "/"` — a leftover from when Briefing lived at `/`.

### Planned Changes
- **`dashboard/components/shell.tsx` & `dashboard/styles/globals.css`:**
  - Detect when the active route is Chat (`here === "/"`). Apply a dedicated full-viewport shell class (`.app-chat-frame`) using `display: flex; flex-direction: column; height: 100dvh; overflow: hidden;` so the outer document never scrolls on the Chat route.
  - Inside `.app-chat-frame`, make `#content` `flex: 1; min-height: 0; display: flex; flex-direction: column;`, and change `.chat-shell` from `height: calc(100dvh - 58px)` to `flex: 1; min-height: 0; width: 100%; position: relative;`.
  - Hide the outer `<footer className="foot">` on the Chat route and place a compact `BuildStamp` + credit link inside `.chat-sidebar-foot` so no vertical space is wasted below the composer.
  - Move the `needs` count badge from `n.href === "/"` (`Chat`) to `n.href === "/requests/"` (`Requests`).
- **`dashboard/components/chat-workspace.tsx`:**
  - Initialize `sidebarOpen` responsively: `true` on desktop (`> 760px`), `false` on mobile (`<= 760px`), updating cleanly on resize only when crossing the breakpoint.
  - Add a sticky/flex top utility strip inside `.chat-main` (when sidebar is closed on desktop, or always on mobile) containing the sidebar toggle button (`PanelLeft`), active thread title, and quick `+ New chat` icon so it can never be clipped or overlap messages.
  - On mobile (`<= 760px`), render a translucent `.chat-backdrop` behind `.chat-sidebar.open`; tapping the backdrop, selecting a thread, or tapping `+ New chat` closes the drawer automatically.

---

## Workstream 2: Remove `+ New request` & Pipeline Forms

### Root Cause (`Evidence_Text_Comments.txt` #1)
With Chief of Staff handling scoping, Q&A, and pipeline delegation conversationally, the `+ New request` header button and modal pipeline form (`RequestForm`) are obsolete and add visual clutter—especially on mobile.

### Planned Changes
- **`dashboard/components/shell.tsx`:**
  - Remove the `+ New request` button from `TopBar` (lines 673–676).
  - Remove the `RequestForm` modal dialog (`composing` state and `<Dialog title="New request">`) from `Shell`.
  - In the command palette (`Palette`, triggered by `/` or `Ctrl+K`), replace `{ label: "New request", ... }` with `{ label: "New chat", hint: "Talk to Chief of Staff", run: go("/?new=1") }`.
- **Keep `/requests/` intact** as the clean list/detail view for tracking active and historical work items and PRs.
- Clean up unused `RequestForm` imports/references in `shell.tsx` and update any dashboard unit/E2E tests that asserted the old `+ New request` header button.

---

## Workstream 3: Multi-Round Chief of Staff Threads (Closed-Loop Pipeline Callbacks)

### Root Cause (`Evidence_Text_Comments.txt` #2)
- `runner/src/work/work-loop.ts` updates `work_items/<id>.json`, `runs/<id>.json`, and GitHub Check Runs when a pipeline finishes, but **never appends a completion update to `chats/<chat_id>.json`**.
- `dashboard/components/chat-workspace.tsx` only looks up `launched_work_item` inside `state?.open_items` (so completed/merged items vanish from the thread) and hardcodes `live={null}` (so in-flight runs never stream live inside chat).

### Planned Changes
- **Schema (`schema/chat.json`, `shared/src/types.ts`):**
  - Add an optional `pipeline_result` object on `ChatTurn`:
    ```ts
    export interface PipelineResultCard {
      readonly work_item_id: string;
      readonly run_id: string;
      readonly pipeline: Pipeline;
      readonly title: string;
      readonly outcome: "passed" | "failed" | "blocked" | "escalated";
      readonly pr?: number | null;
      readonly gates: GateSummary;
      readonly cost_usd: number;
      readonly duration_sec: number;
      readonly summary: string;
      readonly media?: readonly ProofMedia[];
    }
    ```
  - Keep `schema: "chat/1"` backward-compatible (all new fields optional).
- **Pipeline Completion Callback (`runner/src/work/work-loop.ts`):**
  - At the end of `runWorkSupervisor`, whenever `item.chat_id` is set:
    1. Read `chats/<item.chat_id>.json` from `FactoryStore`.
    2. Append a structured `assistant` turn with `actor: "factory-pipeline"`, a plain-English summary of what happened (PR number, gate badges, cost, builder summary, verifier verdict/reason), and `pipeline_result` populated (including any proof screenshots/videos uploaded to `refs/factory/media`).
    3. Save the updated `ChatDoc` (also updating `chat.updated_at` and `chat.spent_usd` or keeping pipeline cost clearly separated on the card so chat budget isn't eaten by pipeline runs).
    4. Optionally dispatch `factory-chat` in `mode: "turn"` with a lightweight `pipeline_completed` system note when the pipeline finishes blocked/escalated or when auto-debrief is enabled, so Chief of Staff can immediately synthesize what happened and propose the next step in the same thread.
  - When Chief of Staff runs a subsequent turn in that thread (`handleChatTurn`), include all prior `launched_work_item` and `pipeline_result` summaries in the conversation history so Chief of Staff has full memory of Round 1, Round 2, etc., and can launch follow-up pipelines (e.g., Product Work → Hardening → Gardening → PR revision) in the same thread!
- **Dashboard (`dashboard/components/chat-workspace.tsx`):**
  - Upgrade `PipelineRunCard`:
    - Resolve work items from `state.open_items`, `state.recent_runs`, or on-demand `work_items/<id>.json` so cards persist across completed/merged rounds.
    - Pass the active `LiveDoc` stream (via `useLiveStream` for the active run) instead of `live={null}`, so live stage, attempt number, last activity line, spend, and mid-flight steering work directly inside the chat thread.
  - Render `turn.pipeline_result` as a rich completion card (status badge, gate badges, PR link, cost/duration, inline proof media thumbnails, X-Ray button, and quick-reply chips like *"Revise this PR"* / *"Add a guardrail for this"*).

---

## Workstream 4: Full Visual & File Communication (Files In + Files Out)

### Architecture (Freehand Harness + Host-Only Security)
Following freehand harness principles, Chief of Staff should never be restricted to a rigid list of file types. Instead, it receives user files in `$BSF_IN_DIR` and emits any generated files into `$BSF_OUT_DIR/artifacts/`, while all binary transport flows securely through `refs/factory/media` (so private repos stay private and GitHub stays the single source of truth).

### A. Receiving Files from the User (Files In)
- **Schema (`schema/chat.json`, `shared/src/types.ts`):**
  - Add optional `attachments?: ChatAttachment[]` (`{ name, mime, size, path, kind }`) to `ChatTurn` and `InboxEnvelope` (`kind: "chat_turn"`).
- **Dashboard (`dashboard/lib/github.ts`, `dashboard/components/chat-workspace.tsx`):**
  - Add `uploadMediaFiles(files: { path: string; bytes: Uint8Array }[], message: string)` to `GitHubClient` (creates blobs + tree + commit on `refs/factory/media`, matching `runner/src/state/store.ts`).
  - Upgrade the composer:
    - Paperclip button to pick any file(s), drag-and-drop overlay onto the chat pane, and clipboard paste (`onPaste`) for screenshots/images.
    - Preview chips above the textarea with thumbnail (for images), filename, size, and remove (`×`) button.
    - Enforce safe client-side limits (e.g., 10 MB per file, 25 MB total per message, clear plain-English error if exceeded).
  - On send: upload files to `refs/factory/media` at `chats/<chat_id>/uploads/<turn_id>/<sanitized_name>`, then write the `InboxEnvelope` referencing those paths.
  - Render user attachments cleanly inside the user's message bubble (inline image thumbnails with lightbox; file chips for PDFs, CSVs, videos, code, etc.).
- **Runner (`runner/src/chat/chief-of-staff.ts`):**
  - Before invoking `runAgentSession`, create `inDir = join(scratchDir, "in")`, download every attachment from the current turn (and recent turns in the thread) from `refs/factory/media` into `inDir`, pass `BSF_IN_DIR` in `extraEnv`, and list the attached files (name, MIME type, size, absolute path) in the prompt.
  - Claude Code's native tools read images and PDFs directly and can inspect any other format via Python/Node/shell.

### B. Creating & Returning Any File (Files Out)
- **Schema (`schema/chat.json`, `shared/src/types.ts`):**
  - Add optional `artifacts?: ChatAttachment[]` (`{ name, mime, size, path, kind, title? }`) to `ChatTurn`.
- **Runner (`runner/src/chat/chief-of-staff.ts`, `templates/prompts/chief-of-staff.md`):**
  - Create `artifactsDir = join(outDir, "artifacts")` before running Chief of Staff and document `$BSF_OUT_DIR/artifacts/` in `chief-of-staff.md`:
    - Chief of Staff can create **any file** there freehand: PDFs, DOCX, XLSX, CSV, Markdown, PNG/JPG/SVG charts & diagrams, MP4/WebM videos (e.g. via `ffmpeg` / Playwright), audio, ZIPs, etc.
    - *Optional AI image/video generation without leaking keys:* If the repository owner configures optional media-generation keys in Actions secrets (e.g. `GEMINI_API_KEY` or `OPENAI_API_KEY`), expose a host-only local proxy route (alongside `AnthropicProxy`) with a per-turn spend/count cap so Chief of Staff can call image/video generation via `curl` to `http://127.0.0.1:<port>/media/...` without ever seeing the raw API key. With zero extra keys configured, Chief of Staff still generates rich SVGs, charts, PDFs, spreadsheets, slides, and Playwright/ffmpeg recordings freehand.
  - After `runAgentSession` completes:
    - Walk `$BSF_OUT_DIR/artifacts/` (enforcing a sensible cap, e.g. 25 MB per file / 50 MB per turn).
    - Scan text/code/SVG/JSON artifacts with `scanDiffForSecrets` to ensure zero secrets ever escape into `refs/factory/media`.
    - Upload all artifacts to `refs/factory/media` under `chats/<chat_id>/artifacts/<turn_id>/<filename>` and record their metadata in `assistantTurn.artifacts`.
- **Dashboard (`dashboard/components/chat-workspace.tsx`):**
  - Add an authenticated media fetcher hook (`useMediaBlobUrl(client, path, mime)`) that fetches from `refs/factory/media` via `GitHubClient` and creates a cached `URL.createObjectURL(blob)` (revoked on unmount) so private repos render media seamlessly.
  - Render `turn.artifacts` inline by kind:
    - **Images / SVGs:** crisp inline preview, click-to-expand lightbox, and Download button.
    - **Video / Audio:** native `<video controls>` / `<audio controls>` player + Download button.
    - **PDF / Documents / Spreadsheets / Code / Archives:** rich artifact card with file-type icon, filename, human-readable size, inline preview toggle (for Markdown/CSV/JSON/text/PDF), and 1-click Download.

---

## Workstream 5: Sandboxed Interactive JSX Visualizations & Diagrams in Chat

### Security Model (Zero Trust, Zero Token Exposure)
Because the dashboard holds the user's GitHub OAuth token in `localStorage` and can talk to `api.github.com`, LLM-generated JSX **must never** execute in the main page's JS context or origin.

### Architecture
- **Syntax in Chat:**
  - Support fenced ```` ```jsx-artifact ```` (or ```` ```tsx-artifact ```` / ```` ```react ````) code blocks in Chief of Staff replies, as well as `.jsx` artifact files.
  - Also wire fenced ```` ```mermaid ```` blocks in `chat-workspace.tsx` directly to the existing `dashboard/components/diagram.tsx` component for instant lightweight diagrams.
- **Sandboxed Runtime (`dashboard/components/jsx-sandbox.tsx`):**
  - Render each JSX artifact inside `<iframe sandbox="allow-scripts" ... />` — explicitly **omitting** `allow-same-origin`, `allow-top-navigation`, `allow-popups`, and `allow-forms`.
  - This puts the iframe in a **unique opaque `null` origin**: it cannot read `parent.localStorage`, cookies, DOM, or the GitHub token.
  - Inside the iframe's `srcDoc`, include a strict meta CSP:
    ```html
    <meta http-equiv="Content-Security-Policy"
          content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">
    ```
    Notice `connect-src` falls back to `default-src 'none'`, so the iframe **cannot make any network requests at all**.
  - **Self-contained JS runtime:** Bundle a small, pre-built static runtime script in `dashboard/public/sandbox-runtime.js` (built at dashboard build time via `esbuild` containing `react`, `react-dom/client`, `sucrase` for ultra-fast JSX-to-JS transform, and a tiny set of SVG/chart/layout helpers — zero external CDN calls!). When mounting the iframe, fetch `/sandbox-runtime.js` once as text in the parent and inject it into the `srcDoc` (or pass via `srcDoc` script block), so the iframe works 100% offline/air-gapped under `default-src 'none'`.
  - **Parent ↔ Iframe Bridge (`postMessage` only):**
    - Iframe posts `{ type: "bsf-jsx-height", id, height }` via `ResizeObserver` so the widget auto-sizes cleanly with no double scrollbars.
    - Iframe posts `{ type: "bsf-jsx-error", id, message }` if the component throws, rendering a clean fallback error banner + "Show code" toggle.
    - Parent passes current light/dark theme tokens (`--paper`, `--sheet`, `--ink`, `--ink-2`, `--rule`, `--you`) so interactive charts/widgets match the dashboard's light/dark theme automatically.
  - **Widget Card Chrome:**
    - Header bar with title, **Preview / Code** toggle, **Copy**, and **Expand (Fullscreen modal)** button — matching the polish of Claude Artifacts / ChatGPT Canvas.
- **Parent CSP (`dashboard/public/_headers`):**
  - Parent `script-src`, `connect-src`, and `frame-ancestors` remain untouched and strict! Add only `frame-src 'none'`? No — `srcDoc` iframes inherit `child-src`/`frame-src` or are allowed under `default-src 'self'` depending on browser; verify in Playwright Chromium E2E that `<iframe sandbox="allow-scripts" srcDoc={...}>` renders cleanly under the exact `_headers` CSP (adding `frame-src 'self' data: blob:` only if needed, never weakening `script-src` or `connect-src`).

---

## Workstream 6: Direct Factory Definition Edits from Chief of Staff (Fast Path)

### Goal
When the user asks for a simple factory adjustment — e.g. *"raise our monthly budget to $50"*, *"change the gardening schedule to weekly"*, *"add a prose guardrail that forbids `console.log` in `src/`"*, or *"update the verifier prompt to check mobile viewports"* — Chief of Staff shouldn't have to spin up a full 10-minute Builder + Blind Verifier VM just to edit 5 lines of YAML/Markdown. At the same time, complex definition changes (workflow rewrites, sandbox Docker/service overhauls) should still use the full `definition` pipeline.

### Security & Policy Boundary
- Chief of Staff's agent process keeps `readOnly: true` on `/workspace` — it **never** has direct git push credentials or write access to app code.
- Instead, Chief of Staff emits a structured action:
  ```json
  {
    "action": "edit_factory_definition",
    "summary": "Raise monthly budget from $30 to $50 in .factory/factory.yaml",
    "edits": [
      { "path": ".factory/factory.yaml", "content": "..." }
    ],
    "auto_apply": true,
    "reply": "I've prepared the budget update..."
  }
  ```
- **Host-side Validation Gate (`runner/src/chat/chief-of-staff.ts`):**
  1. **Path Allowlist:** Every edited path must match `policy.paths.definition` or `policy.paths.guardrails` (and must **never** match `policy.paths.protected` or `.github/workflows/**` — workflow edits always go through the full `definition` pipeline!).
  2. **Schema Validation:** Every `.factory/factory.yaml`, `.factory/policy.yaml`, `.factory/sandbox.json`, and `.factory/guardrails/guardrails.yaml` edit is parsed and validated with `assertValid(...)` before anything is proposed or applied. If `guardrails.yaml` is edited, automatically regenerate `.factory/GUARDRAILS.md` via `syncGuardrailsDoc()`.
  3. **Secret Scan:** Run `scanDiffForSecrets` on the diff against all host secrets.
  4. **Apply Mode:**
     - **Fast Auto-Apply** (when `config.pipelines.definition.auto_merge === true` AND the edit is strictly within safe config/prompt/guardrail files AND passes all schema/secret checks, OR when the user clicks **Apply Edit** on the diff card in chat):
       - Create a branch `factory/definition/chat-<short-id>` via the GitHub API (using the Factory App token), commit the validated files, and open a PR (or fast-forward / squash-merge if repo rules allow; if branch protection requires CI checks, enable auto-merge on the PR and post the PR link + exact diff right in chat).
     - **1-Click Confirmation Card** (when `config.pipelines.definition.auto_merge === false` or the user asked to review first):
       - Save `proposed_definition_edit` on the `ChatTurn` (`schema/chat.json`), render a clean unified diff card in chat with an **Apply Edit** button (and **Run Full Definition Pipeline Instead** fallback), which dispatches an `apply_definition_edit` inbox envelope handled in seconds by the warm Chief of Staff daemon!
- **Retaining the Full Pipeline:** Update `templates/prompts/chief-of-staff.md` with clear guidance:
  - Use `edit_factory_definition` for small, self-contained edits to `.factory/factory.yaml`, `.factory/prompts/*.md`, `.factory/guardrails/guardrails.yaml`, or simple `.factory/sandbox.json` fields.
  - Use `propose_spec` / `start_definition_change` for anything touching `.github/workflows/**`, complex sandbox setup/services/daemons that need live verification, or multi-file structural changes.

---

## Workstream 7: Tests, Verification, Deployment & Pilot Repo Rollout

### 1. Automated Verification
- **Schema & Typecheck:**
  - `npm run schema-check` (confirm `chat/1` backward compatibility and update `schema/SURFACE.json` if required).
  - `npm run typecheck` and `npm run lint` across `shared`, `runner`, and `dashboard`.
- **Runner Unit Tests (`runner/test/`):**
  - Multi-round callback: verify `work-loop.ts` appends `pipeline_result` turn to `chats/<chat_id>.json` and preserves prior turns.
  - Attachments in + artifacts out: verify `$BSF_IN_DIR` materialization, `$BSF_OUT_DIR/artifacts/` collection, size caps, and secret-scan rejection on leaked tokens.
  - Direct definition edits: verify path allowlist (blocks app code & `.github/workflows/**`), JSON/YAML schema rejection on invalid edits, automatic `GUARDRAILS.md` sync, and clean PR/commit creation.
- **Dashboard Unit & Playwright E2E Tests (`dashboard/test/`):**
  - Desktop (`1440×900`) and Mobile (`390×844`) Chat layout tests: assert zero outer page vertical overflow (`document.documentElement.scrollHeight <= window.innerHeight`), sidebar header & collapse button fully visible below `.top` (`rect.top >= topBar.bottom`), sidebar closed by default on mobile, drawer opens/closes cleanly on mobile.
  - Nav badge test: assert `needs` count renders on `Requests`, not `Chat`.
  - `+ New request` removed from `TopBar` and `Palette`.
  - JSX Sandbox security test: verify `<iframe sandbox="allow-scripts">` omits `allow-same-origin`, renders an interactive React component cleanly under `_headers` CSP, auto-resizes, and throws `SecurityError` if the JSX tries to read `window.parent.localStorage`.
  - File attachment preview & artifact download rendering tests.

### 2. Ship & Live Rollout
1. Open PR on `ChampPhil/build-software-factory`, pass all 8/8 CI checks (`checks`, `gates-on-fixtures`, `dashboard-e2e`), squash-merge to `main`.
2. Verify Cloudflare Pages auto-deploy on `https://buildsoftwarefactory.com/chat/` (both desktop and mobile viewport).
3. Update `v1.0.0` (or cut `v1.1.0`) and run `npx --yes skills update -g`.
4. Sync updated workflows, prompts, and runner binary to `ChampPhil/vibecoding-for-marketing` and verify `bsf doctor` passes.
