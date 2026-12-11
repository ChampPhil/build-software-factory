/**
 * Demo mode: a made-up factory, so the dashboard can be tried before anything
 * is installed.
 *
 * It is a stand-in for GitHub's API, handed to the same client every page
 * already uses. So the pages run their real code on sample records, and nothing
 * here knows about any page. It reads nothing from the network and writes
 * nothing anywhere: every write is refused with a plain sentence.
 *
 * The sign-in the demo uses is a sentinel, not a credential: it is never sent
 * to GitHub, because the client given this fetch cannot reach GitHub.
 */

export const DEMO_TOKEN = "demo-mode-no-token";
export const DEMO_REPO = "demo/storefront";

export function isDemo(token: string | null | undefined, repo?: string | null): boolean {
  return token === DEMO_TOKEN && (repo === undefined || repo === null || repo === DEMO_REPO);
}

export const DEMO_REFUSAL = "This is the demo, so nothing is saved. Connect a repository to do this for real.";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function b64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

const SHA = "a".repeat(40);
const SHA59 = "5f3e9c2d1b0a8f7e6d5c4b3a29180f7e6d5c4b3a";
// Three draft pull requests that show the acceptance judge and the factory's waiting note: said no, working, parked.
const SHA62 = "62".repeat(20);
const SHA63 = "63".repeat(20);
const SHA64 = "64".repeat(20);
const BOT = { login: "software-factory[bot]", type: "Bot" };
const ME = { login: "maya", type: "User" };

const SAMPLE_SETTINGS = `schema: factory/1
harness: claude-code
pipelines:
  product_work:
    auto_merge: false
  gardening:
    auto_merge: true
    schedule: "0 6 * * *"
  hardening:
    auto_merge: false
budget:
  monthly_usd: 35
  shares:
    product_work: 60
    gardening: 25
    review_and_benchmarks: 15
limits:
  brainstorm_usd: 1
`;

/**
 * The conversation about the date filter, in the comment format the runner
 * writes. The last message is written while you watch: what it reads, then
 * what it says, then a second version of the summary.
 */
const WRITTEN_AFTER = 11_000;
const PROPOSED_AFTER = 12_500;

interface DemoStep {
  readonly kind: "tool" | "thought";
  readonly text: string;
}

function talkBody(steps: readonly DemoStep[], text: string, writing: boolean): string {
  const data = JSON.stringify({ v: 1, state: writing ? "writing" : "done", steps });
  return `<!-- bsf:brainstorm -->\n<!-- bsf:talk-data ${data} -->\n<!-- bsf:talk-text -->\n${text}\n<!-- /bsf:talk-text -->`;
}

const proposalBody = (workItem: string, s: { readonly version: number }): string =>
  `<!-- bsf:brainstorm -->\n<!-- bsf:summary:${workItem}:v${s.version} -->\n<!-- bsf:summary-data ${JSON.stringify(s)} -->\nHere's what I'll build.`;

const FIRST_STEPS: readonly DemoStep[] = [
  { kind: "tool", text: "Reading `app/orders/history.tsx`" },
  { kind: "tool", text: "Searching for `refund` in `app/orders`" },
  { kind: "thought", text: "Refunds are stored as rows of their own, each with the day the money moved." },
  { kind: "tool", text: "Reading `lib/orders/query.ts`" },
];

const FIRST_WORDS = `Order history is one list today, newest first, and refunds sit in it as rows of their own (\`lib/orders/query.ts\`). So this is a **filter on that list**, not a new statement or export.

Two things change what gets built:

1. When a range is picked, should refunds show too, or only orders?
2. Should a refund be filed under the day it happened, or the day of the order it refunds?`;

const SECOND_STEPS: readonly DemoStep[] = [
  { kind: "tool", text: "Reading `app/orders/page.tsx`" },
  { kind: "tool", text: "Searching for `useSearchParams`" },
  { kind: "thought", text: "The page already keeps its sort order in the address, so a range can sit beside it." },
  { kind: "tool", text: "Reading the history of `app/orders`" },
];

const SECOND_WORDS = `That's cheap here. The page already keeps the sort order in the address, so the range goes beside it as \`?from=\` and \`?to=\`, and a support link opens the same view the customer sees.

I'll count a day in the shop's time zone, which is what the receipts print.`;

const PROPOSAL = {
  version: 1,
  build: "A date range filter on order history, with presets for the last 30 days and last month. Refunds show in the range by the day the money moved.",
  promises: ["Picking Last 30 days on the order history page shows only the orders and refunds from those days.", "A refund shows under the day the money moved, not the day of its order."],
  decisions: ["Refunds show alongside orders", "A refund is filed under the day it happened"],
  left_out: ["Downloading a statement"],
};

const PROPOSAL_2 = {
  version: 2,
  build: PROPOSAL.build,
  promises: [...PROPOSAL.promises, "Opening a copied address of the filtered page shows the same list.", "A day starts and ends in the shop's time zone."],
  decisions: [...PROPOSAL.decisions, "The range is kept in the page address", "Days are counted in the shop's time zone"],
  left_out: PROPOSAL.left_out,
};

const INVOICES = {
  version: 1,
  build: "A CSV export of the invoice list. Each amount stays in the customer's currency, with the exchange rate on the invoice date in its own column.",
  promises: ["Exporting March from the invoice list saves a CSV that opens in a spreadsheet with nothing to retype.", "Each amount keeps the customer's currency, with that day's exchange rate in its own column."],
  decisions: ["Amounts stay in the customer's currency"],
  left_out: ["Converting totals to dollars"],
};

/** The second message as it stands `elapsed` milliseconds after the page opened. */
function secondMessage(elapsed: number): string {
  const steps = SECOND_STEPS.slice(0, Math.min(SECOND_STEPS.length, 1 + Math.floor(elapsed / 1_500)));
  if (elapsed >= WRITTEN_AFTER) return talkBody(SECOND_STEPS, SECOND_WORDS, false);
  const words = SECOND_WORDS.split(" ");
  const shown = Math.max(0, Math.round(((elapsed - 5_500) / (WRITTEN_AFTER - 5_500)) * words.length));
  return talkBody(steps, shown === 0 ? "" : `${words.slice(0, shown).join(" ")} ▍`, true);
}

function dateFilterTalk(now: number, elapsed: number): { readonly comments: readonly unknown[]; readonly record: unknown } {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  const started = Math.min(elapsed, 60_000);
  const v1 = { ...PROPOSAL, at: at(3 * MIN) };
  const v2 = { ...PROPOSAL_2, at: at(Math.max(0, started - PROPOSED_AFTER)) };
  const proposed = elapsed >= PROPOSED_AFTER;
  const comments = [
    { id: 1, body: talkBody(FIRST_STEPS, FIRST_WORDS, false), created_at: at(6 * MIN), user: BOT },
    { id: 2, body: "Both. A refund is part of the order's story, so file it under the day it happened.", created_at: at(4 * MIN), user: ME },
    { id: 3, body: proposalBody("wi-0143", v1), created_at: v1.at, user: BOT },
    { id: 4, body: "Nearly. Support needs to open exactly what the customer sees, so keep the range in the address.", created_at: at(started + 20_000), user: ME },
    { id: 5, body: secondMessage(elapsed), created_at: at(started), user: BOT },
    ...(proposed ? [{ id: 6, body: proposalBody("wi-0143", v2), created_at: v2.at, user: BOT }] : []),
  ];
  const record = {
    schema: "brainstorm/1",
    work_item: "wi-0143",
    issue: 42,
    turns: [],
    understood: null,
    open: [],
    state: elapsed >= PROPOSED_AFTER ? "waiting" : "writing",
    summaries: proposed ? [v1, v2] : [v1],
    spent_usd: elapsed >= WRITTEN_AFTER ? 0.058 : 0.041,
    holder: "run-0033",
    heartbeat_at: at(1_000),
  };
  return { comments, record };
}

/**
 * A small online shop with a factory three weeks old. Every state a request
 * can be in appears once, so every page and every action has something real
 * to show: a question being answered live, a change ready to merge with its
 * proof, one running, one stuck, one from a stranger, one merging itself.
 */
export function sampleFactory(
  now: number,
  /** Milliseconds since the page opened: how far the conversation being written has got. */
  elapsed = Number.POSITIVE_INFINITY,
): {
  readonly data: Readonly<Record<string, unknown>>;
  readonly dirs: Readonly<Record<string, readonly string[]>>;
  readonly repoFiles: Readonly<Record<string, unknown>>;
  readonly live: Readonly<Record<string, unknown>>;
  readonly comments: Readonly<Record<string, unknown>>;
  readonly pulls: readonly Record<string, unknown>[];
  readonly issues: readonly Record<string, unknown>[];
} {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  const dayOf = (n: number): string => new Date(now - n * DAY).toISOString().slice(0, 10);
  const run = (n: number): string => `run-${String(n).padStart(4, "0")}`;
  const filter = dateFilterTalk(now, elapsed);

  const daily = Array.from({ length: 21 }, (_, i) => {
    const n = 20 - i;
    return { date: dayOf(n), runs: 1 + ((i * 3) % 4), merged: (i * 2) % 3, spend_usd: Number((0.55 + ((i * 7) % 10) / 9).toFixed(2)), actions_minutes: 40 + ((i * 11) % 30) };
  });

  type Step = { role: string; model: string; attempt?: number; duration_sec: number; cost_usd: number; exit: string; tokens: { in: number; out: number; cached?: number } };
  const step = (role: string, model: string, duration_sec: number, cost_usd: number, exit = "ok", attempt = 1): Step =>
    ({ role, model, attempt, duration_sec, cost_usd, exit, tokens: { in: Math.round(cost_usd * 160_000), out: Math.round(cost_usd * 14_000), cached: Math.round(cost_usd * 90_000) } });
  const product = (builderCost: number, exit = "ok"): Step[] => [
    step("triage", "claude-haiku-5-5", 38, 0.02),
    step("spec", "claude-opus-5-5", 214, 0.71),
    step("builder", "claude-sonnet-5-5", 862, builderCost, exit),
    step("verifier", "claude-sonnet-5-5", 305, 0.33),
  ];
  const runDoc = (id: string, work_item: string, pipeline: string, outcome: string, hoursAgo: number, minutes: number, steps: Step[], extra: Record<string, unknown> = {}) => ({
    schema: "run/1", id, work_item, pipeline,
    actor: { kind: "agent", harness: "claude-code" },
    started_at: at(hoursAgo * HOUR), ended_at: at(hoursAgo * HOUR - minutes * MIN), duration_sec: minutes * 60,
    outcome, steps,
    gates: [
      { gate: "static", attempt: 1, commit: "4c1d9e2", result: "pass", coverage: { diff_pct: 92, total_pct: 86 } },
      { gate: "verification", attempt: 1, commit: "4c1d9e2", result: "pass" },
    ],
    cost_usd: Number(steps.reduce((n, s) => n + s.cost_usd, 0).toFixed(2)),
    ...extra,
  });

  const runs = [
    runDoc(run(31), "wi-0146", "product_work", "draft_pr", 3, 31, product(1.42), { pr: 59, artifacts: { stored: [{ kind: "clip", path: "wi-0146/export.webm", caption: "Exporting March's invoices and opening the file" }] } }),
    runDoc(run(30), "wi-0140", "product_work", "merged", 9, 26, product(1.18), { pr: 57 }),
    runDoc(run(29), "wi-0139", "gardening", "merged", 20, 12, [step("builder", "claude-sonnet-5-5", 520, 0.41), step("verifier", "claude-haiku-5-5", 140, 0.06)], { pr: 56 }),
    runDoc(run(28), "wi-0147", "product_work", "escalated", 26, 58, [
      ...product(1.05),
      step("builder", "claude-sonnet-5-5", 610, 0.88, "ok", 2),
      step("verifier", "claude-sonnet-5-5", 290, 0.31, "error", 2),
    ], {
      escalated: true,
      gates: [
        { gate: "static", attempt: 1, commit: "9b2e1f0", result: "pass" },
        { gate: "verification", attempt: 1, commit: "9b2e1f0", result: "fail", failures: [{ rule: "session-survives-resume", message: "WebKit signed out after the tab slept for 40 minutes" }] },
        { gate: "static", attempt: 2, commit: "2d7a6c3", result: "pass" },
        { gate: "verification", attempt: 2, commit: "2d7a6c3", result: "fail", failures: [{ rule: "session-survives-resume", message: "Same: the cookie is gone on resume in the sandbox WebKit" }] },
      ],
    }),
    runDoc(run(27), "wi-0138", "hardening", "merged", 44, 19, [step("triage", "claude-haiku-5-5", 30, 0.02), step("hardener", "claude-sonnet-5-5", 700, 0.94), step("verifier", "claude-haiku-5-5", 160, 0.07)], { pr: 55 }),
    runDoc(run(26), "wi-0137", "product_work", "duplicate", 52, 1, [step("triage", "claude-haiku-5-5", 41, 0.02)], { gates: [] }),
    runDoc(run(25), "wi-0136", "gardening", "no_action", 68, 6, [step("garden", "claude-haiku-5-5", 330, 0.22)], { gates: [] }),
  ];
  const kept = (role: string, minutesAgo: number, spent: number, lines: readonly { kind: string; text: string; tool?: string }[]) => ({
    schema: "activity/1", actions_run: 4100, role, attempt: 1, work_item: "wi-0146", check_id: 9002,
    run_url: "https://github.com/demo/storefront/actions/runs/4100",
    started_at: at(minutesAgo * MIN), ended_at: at((minutesAgo - lines.length) * MIN), finished: "success", spent_usd: spent,
    lines: lines.map((l, i) => ({ ...l, at: at((minutesAgo - i) * MIN + 20_000) })),
  });
  const activity = {
    "activity/4100/builder-1.json": kept("builder", 205, 1.42, DEMO_FEED),
    "activity/4100/verifier-1.json": kept("verifier", 188, 0.33, [
      { kind: "phase", text: "Sandbox: ready (full)" },
      { kind: "tool", tool: "mcp__playwright__browser_navigate", text: "Browser: navigate" },
      { kind: "say", text: "Exporting March and opening the file to check every amount keeps its currency." },
      { kind: "result", text: "tests: 44 passed" },
      { kind: "done", text: "Finished" },
    ]),
  };
  Object.assign(runs[0]!, { activity: Object.keys(activity) });
  const runDocs = Object.fromEntries(runs.map((r) => [`runs/${r.id}.json`, r]));

  const workItem = (id: string, pipeline: string, title: string, status: string, ageMs: number, extra: Record<string, unknown> = {}): [string, unknown] => [
    `work-items/${id}.json`,
    {
      id, created_at: at(ageMs), pipeline, title, body: null, status, pr: null, parent: null,
      source: { kind: "issue", ref: null, actor: "maya" }, ...extra,
    },
  ];
  const cos = (reason: string, ageMs: number) => ({ routing: { by: "chief_of_staff", reason, at: at(ageMs) } });

  const data: Record<string, unknown> = {
    "env/wait.json": {
      names: [
        { name: "USER", where: "src/config.ts:12", decision: "missing", client: false },
        { name: "CLERK_SECRET_KEY", where: "src/auth.ts:4", decision: "replace", client: false },
        { name: "TMPDIR", where: "src/config.ts:40", decision: "ignore", client: false },
      ],
      dynamic: ["src/load-config.ts"],
      sign_in: ["clerk"],
      queue: [{ workflow: "factory-run.yml", inputs: {} }],
      waiting: 2,
    },
    // Proof for the request that is in review: a phone picture, a recording and a document, and one promise held and one nobody could check.
    "reports/wi-0146/verifier.json": {
      role: "verifier", attempt: 1, media_prefix: "wi-0146", stored_at: at(4 * HOUR),
      report: {
        summary: ["Adds an Export to CSV button on the invoices page."],
        answers: [
          { promise: "March exports to a file that opens in a spreadsheet", answer: "holds", seen: "directly", evidence: "Exported March and opened the file; 14 rows." },
          { promise: "A month with no invoices exports a file with only the header row", answer: "not_checked", reason_kind: "tried_and_blocked", seen: "tests", evidence: "", why: "I tried an empty month, but the sandbox has no empty month to open; the unit test covers it." },
          { promise: "The file downloads in under a second for a year of invoices", answer: "not_checked", reason_kind: "not_possible_here", why: "The sandbox has no timer for a real download, so the speed cannot be measured here." },
          { promise: "A person with a read-only role cannot export", answer: "not_checked", reason_kind: "not_tried", why: "I did not try it." },
          { promise: "Exporting twice in a row gives the same file", answer: "not_checked", why: "Nothing was said about why." },
        ],
        problems: [],
      },
    },
    // The judge said no to a change and the factory is handing it to the builder.
    "judge/wi-0150.json": {
      schema: "judge-progress/1", work_item: "wi-0150", commit: SHA62, attempt: 1, state: "done",
      started_at: at(9 * MIN), updated_at: at(7 * MIN), ended_at: at(7 * MIN),
      surfaces: [
        {
          name: "The billing summary page", kind: "web page", shown: ["summary-desktop.png", "summary-phone.png"], state: "refused",
          problems: [
            { what: "The summary panel stops 15 pixels short of the right edge, so the page looks lopsided.", where: "/billing", file: "summary-desktop.png" },
            { what: "The page looks half built: the lower half is an empty grey block.", where: "/billing", file: "summary-phone.png" },
          ],
        },
        {
          name: "The invoice labels", kind: "web page", shown: ["labels.png"], state: "refused",
          problems: [{ what: "The labels do not line up. Some sit left, some sit right.", where: "/billing", file: "labels.png" }],
        },
        { name: "The billing export", kind: "generated document", shown: ["export.csv"], state: "accepted", problems: [] },
      ],
    },
    "reports/wi-0150/acceptance.json": {
      role: "acceptance", attempt: 1, commit: SHA62, media_prefix: "", stored_at: at(7 * MIN),
      acceptance: {
        status: "judged", commit: SHA62, attempt: 1,
        captures: [
          { surface: "The billing summary page", role: "verifier", file: "summary-desktop.png", route: "/billing", media_commit: null, media_prefix: "wi-0150" },
          { surface: "The billing summary page", role: "verifier", file: "summary-phone.png", route: "/billing", media_commit: null, media_prefix: "wi-0150" },
          { surface: "The invoice labels", role: "verifier", file: "labels.png", route: "/billing", media_commit: null, media_prefix: "wi-0150" },
        ],
      },
    },
    // The judge is working on another change right now.
    "judge/wi-0151.json": {
      schema: "judge-progress/1", work_item: "wi-0151", commit: SHA63, attempt: 1, state: "asking",
      started_at: at(95_000), updated_at: at(20_000), ended_at: null, call: { n: 1, of: 3 },
      surfaces: [
        { name: "The settings page", kind: "web page", shown: ["settings-desktop.png", "settings-phone.png"], state: "waiting", problems: [] },
        { name: "The sign-out message", kind: "web page", shown: ["signed-out.png"], state: "waiting", problems: [] },
      ],
    },
    "reports/wi-0146/manifest.json": {
      schema: "evidence-manifest/1", media_prefix: "wi-0146",
      artifacts: [
        { id: "export-recording", kind: "recording", file: "export.webm", poster: "export.gif", commit: null, check: null, observed: "informational", line: "A person exports March's invoices and opens the file.", role: "verifier" },
        { id: "phone-invoices", kind: "screenshot", file: "invoices-phone.png", commit: null, check: null, observed: "holds", route: "/invoices", viewport: "390x844", line: "The invoices page on a phone shows the Export button under the filters.", role: "verifier" },
        { id: "notes", kind: "report", file: "notes.md", commit: null, check: null, observed: "informational", line: "What was tried, step by step.", role: "verifier" },
      ],
    },
    "index.json": {
      schema: "index/1",
      updated_at: at(4 * MIN),
      factory: { runner: "0.9.2", harness: "claude-code", setup_completed_at: at(21 * DAY) },
      metrics: {
        window_days: 30, runs: 42, merged: 31, escalated: 3, automation_rate: 0.84, revert_rate: 0.032,
        cycle_time_p50_sec: 1860, cycle_time_p90_sec: 5400, human_interactions_per_pr: 0.4,
        spend_usd: 21.4, budget_usd: 35, actions_minutes: 1180, actions_minutes_limit: 2000,
        by_pipeline: {
          product_work: { runs: 24, merged: 17, spend_usd: 15.2, actions_minutes: 760, revert_rate: 0.04 },
          gardening: { runs: 14, merged: 11, spend_usd: 4.1, actions_minutes: 300, revert_rate: 0 },
          hardening: { runs: 4, merged: 3, spend_usd: 2.1, actions_minutes: 120, revert_rate: 0 },
        },
      },
      daily,
      recent_runs: runs.map((r) => r.id),
      guardrails: { rules: 12, baselined: 9, coverage_floor_pct: 78, proposals_pending: 2 },
      health: { gardening_schedule_active: true, last_review: at(2 * DAY), lock_files_current: true, sandbox_profile: "docker", enforcement: "branch_protection" },
    },
    "ledger.json": {
      schema: "ledger/1",
      updated_at: at(MIN),
      open: [
        { work_item: "wi-0143", pipeline: "product_work", status: "in_conversation", created_at: at(26 * HOUR), source_ref: "#42" },
        { work_item: "wi-0146", pipeline: "product_work", status: "in_review", created_at: at(5 * HOUR), source_ref: "#45", pr: 59 },
        { work_item: "wi-0145", pipeline: "product_work", status: "running", created_at: at(40 * MIN), source_ref: "#44", priority: "high" },
        { work_item: "wi-0147", pipeline: "product_work", status: "escalated", created_at: at(28 * HOUR), source_ref: "#46" },
        { work_item: "wi-0148", pipeline: "product_work", status: "waiting_trust", created_at: at(7 * HOUR), source_ref: "#47" },
        { work_item: "wi-0149", pipeline: "gardening", status: "queued_to_merge", created_at: at(9 * HOUR), pr: 60 },
        { work_item: "wi-0144", pipeline: "gardening", status: "queued", created_at: at(5 * HOUR) },
        { work_item: "wi-0150", pipeline: "product_work", status: "in_review", created_at: at(3 * HOUR), source_ref: "#49", pr: 62 },
        { work_item: "wi-0151", pipeline: "product_work", status: "in_review", created_at: at(2 * HOUR), source_ref: "#50", pr: 63 },
        { work_item: "wi-0152", pipeline: "product_work", status: "in_review", created_at: at(4 * HOUR), source_ref: "#51", pr: 64 },
      ],
      recent: [
        { work_item: "wi-0140", status: "merged", merged_at: at(6 * HOUR), pr: 57 },
        { work_item: "wi-0139", status: "merged", merged_at: at(19 * HOUR), pr: 56 },
        { work_item: "wi-0138", status: "merged", merged_at: at(42 * HOUR), pr: 55 },
        { work_item: "wi-0137", status: "duplicate" },
        { work_item: "wi-0136", status: "rejected" },
      ],
      merge_queue: [{ pr: 60, eligible_at: at(-2 * HOUR), pipeline: "gardening", work_item: "wi-0149" }],
    },
    "standing-goals.json": {
      schema: "standing-goals/1",
      goals: [{ id: "g-1", text: "Harden checkout this month", lane: "hardening", by: "maya", at: at(4 * DAY), until: null }],
    },
    "brainstorms/wi-0143.json": filter.record,
    "brainstorms/wi-0146.json": {
      schema: "brainstorm/1",
      work_item: "wi-0146",
      issue: 45,
      turns: [],
      understood: INVOICES.build,
      open: [],
      closed_at: at(5 * HOUR - 4 * MIN),
      state: "agreed",
      summaries: [{ ...INVOICES, at: at(5 * HOUR - 3 * MIN) }],
      agreed: { version: 1, by: "maya", at: at(5 * HOUR - 4 * MIN) },
      spent_usd: 0.024,
    },
    "reviews/2026-review-0003.json": {
      schema: "review/1",
      id: "review-0003",
      window: { from: at(9 * DAY), to: at(2 * DAY), runs: 18 },
      scores: [
        { run: run(30), criterion: "Tests match the behaviour asked for", score: 4.4 },
        { run: run(30), criterion: "The change stays in scope", score: 4.7 },
        { run: run(29), criterion: "Proof shows the change working", score: 3.9 },
        { run: run(28), criterion: "Asked before guessing", score: 4.2 },
      ],
      problems: [{ title: "Prices rounded differently in cart and receipt", runs: [run(28), run(30)], route: "hardening", work_item: "wi-0138", pr: 55 }],
      unrouted: [{ run: run(28), tag: "verification", reason: "Safari-only bugs can't be checked in the sandbox.", detail: "The sandbox WebKit is not Safari." }],
    },
    "garden/audit.json": {
      schema: "garden-audit/1",
      commit: SHA,
      list_version: "35dfa2260d2eacad",
      files_behind: 1,
      files: { "src/cart.ts": { hash: "a1", list_version: "1cfec2486a313768" }, "src/search.ts": { hash: "b2", list_version: "1cfec2486a313768" }, "src/receipt.ts": { hash: "c3", list_version: "a022942ffe7fb10f" } },
      parts: { Cart: SHA, Checkout: SHA },
    },
    ...runDocs,
    ...activity,
    ...Object.fromEntries([
      workItem("wi-0143", "product_work", "Let customers filter order history by date", "in_conversation", 26 * HOUR, {
        source: { kind: "issue", ref: "#42", actor: "maya" },
        goal: "A customer can narrow order history to a date range", success_check: "Pick last 30 days and only those orders show",
        ...cos("A new capability on an existing page.", 26 * HOUR),
      }),
      workItem("wi-0146", "product_work", "Export invoices to CSV", "in_review", 5 * HOUR, {
        source: { kind: "issue", ref: "#45", actor: "maya" }, pr: 59,
        goal: "The accountant can reconcile a month without retyping", success_check: "March exports to a file that opens in a spreadsheet",
        ...cos("A new feature with a visible result.", 5 * HOUR),
      }),
      workItem("wi-0145", "product_work", "Add a dark mode toggle", "running", 40 * MIN, {
        source: { kind: "dashboard", ref: "#44", actor: "maya" }, routing: { by: "person", reason: "Started from the dashboard.", at: at(40 * MIN) },
      }),
      workItem("wi-0147", "product_work", "Keep shoppers signed in after Safari sleeps", "escalated", 28 * HOUR, {
        source: { kind: "issue", ref: "#46", actor: "devon" }, ...cos("A bug report about sign-in.", 28 * HOUR),
      }),
      workItem("wi-0148", "product_work", "Add Apple Pay at checkout", "waiting_trust", 7 * HOUR, {
        source: { kind: "issue", ref: "#47", actor: "kai-ext" },
      }),
      workItem("wi-0149", "gardening", "Rename cartTotal to subtotal everywhere", "queued_to_merge", 9 * HOUR, {
        source: { kind: "schedule", ref: null, actor: "factory" }, pr: 60,
      }),
      workItem("wi-0150", "product_work", "Add a billing summary page", "in_review", 3 * HOUR, {
        source: { kind: "issue", ref: "#49", actor: "maya" }, pr: 62,
        waiting: { state: "retry", for: "The builder is fixing what was found. This is attempt 2 of 3.", ends_when: "The builder pushes a new version and the checks run again on it.", since: at(6 * MIN), acting: true },
      }),
      workItem("wi-0151", "product_work", "Let shoppers change their email on the settings page", "in_review", 2 * HOUR, {
        source: { kind: "issue", ref: "#50", actor: "maya" }, pr: 63,
      }),
      workItem("wi-0152", "product_work", "Show last month's total on the dashboard", "in_review", 4 * HOUR, {
        source: { kind: "issue", ref: "#51", actor: "devon" }, pr: 64,
        waiting: { state: "wait_sandbox", for: "A repair to the sandbox. The sandbox could not check this change, and that is not the change's fault.", ends_when: "The repair is merged. The change is then checked again by itself.", since: at(50 * MIN) },
      }),
      workItem("wi-0144", "gardening", "Remove unused helpers in the cart module", "queued", 5 * HOUR, {
        source: { kind: "schedule", ref: null, actor: "factory" },
      }),
      workItem("wi-0140", "product_work", "Show the order total on the receipt", "merged", 30 * HOUR, { source: { kind: "issue", ref: "#41", actor: "maya" }, pr: 57 }),
      workItem("wi-0139", "gardening", "Split the 600-line checkout component", "merged", 22 * HOUR, { source: { kind: "schedule", ref: null, actor: "factory" }, pr: 56 }),
      workItem("wi-0138", "hardening", "A lint rule for rounding money outside the helper", "merged", 46 * HOUR, { source: { kind: "review", ref: null, actor: "factory" }, pr: 55 }),
      workItem("wi-0137", "product_work", "Filter orders by date", "duplicate", 52 * HOUR, { source: { kind: "issue", ref: "#43", actor: "devon" }, parent: "wi-0143" }),
      workItem("wi-0136", "gardening", "Tidy the search module", "rejected", 68 * HOUR, { source: { kind: "schedule", ref: null, actor: "factory" } }),
    ]),
  };

  const comments: Record<string, unknown> = {
    "42": filter.comments,
    "45": [
      { id: 11, body: talkBody([{ kind: "tool", text: "Reading `app/invoices/list.tsx`" }], "Should the export keep each amount in the customer's currency, or convert everything to dollars?", false), created_at: at(5 * HOUR), user: BOT },
      { id: 12, body: "Keep their currency. Our accountant reconciles per currency.", created_at: at(5 * HOUR - 2 * MIN), user: ME },
      { id: 13, body: proposalBody("wi-0146", { ...INVOICES, at: at(5 * HOUR - 3 * MIN) } as { version: number }), created_at: at(5 * HOUR - 3 * MIN), user: BOT },
      { id: 14, body: "/agree v1", created_at: at(5 * HOUR - 4 * MIN), user: ME },
    ],
    "46": [
      { id: 4, body: "Shoppers on Safari are signed out after the laptop sleeps.", created_at: at(28 * HOUR), user: { login: "devon", type: "User" } },
      { id: 5, body: "I tried twice and stopped. In the sandbox, WebKit drops the session cookie when a sleeping tab wakes, on both attempts, though Chrome and Firefox keep it. I can't tell whether real Safari does the same. Should I change the cookie to SameSite=None, or is this something to check on a real device first?", created_at: at(25 * HOUR), user: BOT },
    ],
    "47": [{ id: 6, body: "Could you add Apple Pay? I'd buy more often.", created_at: at(7 * HOUR), user: { login: "kai-ext", type: "User" } }],
    "59": [
      { id: 7, body: "Opened with the recording of March's export. Both gates passed.", created_at: at(3 * HOUR), user: BOT },
    ],
  };

  const liveRunDoc = {
    schema: "live/1", run: run(32), work_item: "wi-0145", pipeline: "product_work", step: "builder",
    attempt: 2, of: 3, started_at: at(18 * MIN), cost_usd_so_far: 1.12,
    phase: null, updated_at: at(20_000), progress: { check_id: DEMO_LIVE_CHECK, sha: SHA, role: "builder" },
  };
  data[`live/${run(32)}.json`] = liveRunDoc;

  const dirs: Record<string, readonly string[]> = {
    reviews: ["2026-review-0003.json"],
    runs: runs.map((r) => `${r.id}.json`),
    live: [`${run(32)}.json`],
  };

  const repoFiles: Record<string, unknown> = {
    ".factory/guardrails/baselines.json": {
      schema: "baselines/1",
      rules: {
        "money/no-raw-rounding": { count: 3, recorded_at: at(2 * DAY), native: "eslint" },
        "no-console-log": { count: 4, recorded_at: at(20 * DAY), native: "eslint" },
        "no-any": { count: 11, recorded_at: at(20 * DAY), by_file: { "src/cart.ts": 6, "src/search.ts": 5 }, native: "typescript-eslint" },
        "no-floating-promises": { count: 0, recorded_at: at(20 * DAY), retired: true, native: "typescript-eslint" },
      },
    },
    ".factory/guardrails/coverage.json": { schema: "coverage/1", high_pct: 86, floor_pct: 78, tolerance_pts: 1, diff_min_pct: 80, skips: { count: 2, cap: 10 } },
    ".factory/guardrails/guardrails.yaml": [
      "schema: guardrails/1",
      "guardrails:",
      "  - id: no-raw-rounding",
      "    kind: static",
      "    title: Money is rounded in one place only",
      "    rule: Round money only through the shared money helper, never by hand.",
      "    scope: [src/**]",
      "    why: Cart and receipt once showed different totals.",
      "    origin: hardening",
      "    status: active",
      "    tool: { id: eslint, rule: money/no-raw-rounding }",
      "  - id: one-claim-per-workspace",
      "    kind: formal",
      "    title: Two sign-ups at once never claim the same workspace",
      "    rule: A workspace is claimed by at most one person, even when two sign-ups arrive together.",
      "    scope: [src/signup/**]",
      "    why: A race once gave one workspace to two people.",
      "    origin: setup",
      "    status: active",
      "  - id: cart-total-matches",
      "    kind: runtime",
      "    title: The cart total matches the receipt",
      "    rule: After checkout, the receipt total equals the cart total.",
      "    scope: [Checkout]",
      "    why: Customers noticed a one-cent gap.",
      "    origin: hardening",
      "    status: active",
      "  - id: plain-words-for-people",
      "    kind: prose",
      "    title: Anything a customer reads is in plain words",
      "    rule: Messages shown to customers use short, ordinary words and no internal names.",
      "    why: The product's own guide asks for it.",
      "    origin: setup",
      "    status: active",
      "  - id: dates-in-shoppers-zone",
      "    kind: static",
      "    title: Dates show in the shopper's time zone",
      "    rule: Never format a date without the shopper's time zone.",
      "    scope: [src/**]",
      "    why: This showed tomorrow's date for anyone west of London.",
      "    origin: guardrail_finder",
      "    status: proposed",
      "  - id: tests-fail-without-feature",
      "    kind: runtime",
      "    title: A test must fail when the feature is removed",
      "    rule: For each change, the verifier removes the feature and confirms the new test fails.",
      "    scope: [Cart]",
      "    why: A test once passed with the feature deleted.",
      "    origin: hardening",
      "    status: proposed",
    ].join("\n"),
  };

  const live: Record<string, unknown> = {
    [`refs/factory/live/${run(32)}`]: {
      schema: "live/1", run: run(32), work_item: "wi-0145", pipeline: "product_work", step: "builder",
      attempt: 2, of: 3, started_at: at(18 * MIN), cost_usd_so_far: 1.12,
      phase: null, updated_at: at(20_000), progress: { check_id: DEMO_LIVE_CHECK, sha: SHA, role: "builder" },
    },
  };

  const labels = (...names: string[]) => names.map((name) => ({ name }));
  const pull = (number: number, title: string, ageMs: number, ref: string, draft: boolean, names: string[], sha = SHA) => ({
    number, title, draft, html_url: `https://github.com/${DEMO_REPO}/pull/${number}`, created_at: at(ageMs), updated_at: at(ageMs / 2),
    user: BOT, labels: labels(...names), head: { ref, sha },
  });
  const pulls = [
    pull(59, "Export invoices to CSV", 3 * HOUR, "factory/wi-0146", false, ["factory:product-work", "factory:cleared"], SHA59),
    pull(60, "Rename cartTotal to subtotal everywhere", 8 * HOUR, "factory/wi-0149", false, ["factory:gardening", "factory:cleared"]),
    pull(61, "Practice: round money only through formatMoney()", 20 * HOUR, "factory/practice-money", false, ["factory:definition"]),
    pull(62, "Add a billing summary page", 3 * HOUR, "factory/wi-0150", true, ["factory:product-work"], SHA62),
    pull(63, "Let shoppers change their email on the settings page", 2 * HOUR, "factory/wi-0151", true, ["factory:product-work"], SHA63),
    pull(64, "Show last month's total on the dashboard", 4 * HOUR, "factory/wi-0152", true, ["factory:product-work"], SHA64),
  ];
  const issue = (number: number, title: string, ageMs: number, login: string, association: string, names: string[] = []) => ({
    number, title, html_url: `https://github.com/${DEMO_REPO}/issues/${number}`, created_at: at(ageMs), user: { login }, labels: labels(...names), author_association: association,
  });
  const issues = [
    issue(48, "Gift cards", 2 * HOUR, "pat-q", "NONE"),
    issue(47, "[Feature] Add Apple Pay at checkout", 7 * HOUR, "kai-ext", "NONE"),
    issue(46, "[Bug] Signed out after Safari sleeps", 28 * HOUR, "devon", "COLLABORATOR", ["factory:escalated"]),
    issue(45, "[Feature] Export invoices to CSV", 5 * HOUR, "maya", "OWNER"),
    issue(44, "[Feature] Add a dark mode toggle", 40 * MIN, "maya", "OWNER"),
    issue(42, "[Feature] Filter order history by date", 26 * HOUR, "maya", "OWNER", ["factory:needs-info"]),
  ];

  return { data, dirs, repoFiles, live, comments, pulls, issues };
}

/** The pull request the demo shows in full: what the factory writes, and the change it made. */
function pullDetail(now: number, number: number, base: Record<string, unknown>): Record<string, unknown> {
  const bodies: Record<number, string> = {
    59: [
      "Adds **Export to CSV** to the invoice list. Each amount stays in the customer's currency.",
      "- A new column carries the exchange rate on the invoice date, so totals reconcile.",
      "- Rates are fetched once per invoice date and cached for the export.",
      "- Exports of more than 5,000 invoices stream instead of building in memory.",
      "",
      "## Proof",
      "A recording of March's 212 invoices exporting and opening in a spreadsheet.",
    ].join("\n"),
    60: "Renames `cartTotal` to `subtotal` in 14 files, which is what the receipt and the API already call it.\n\nNo behaviour changes; both gates passed.",
    61: "A standing instruction declared with `/practice` on #48's review:\n\n- Round money only through `formatMoney()`, never with `toFixed` or `Math.round`.\n\nEvery agent follows it once a trusted person merges this.",
  };
  return {
    ...base,
    body: bodies[number] ?? "",
    state: "open", merged: false, merged_at: null, mergeable: true, mergeable_state: "clean",
    additions: number === 59 ? 184 : 41, deletions: number === 59 ? 12 : 41, changed_files: number === 59 ? 4 : 14,
    base: { ref: "main" },
    created_at: base["created_at"] ?? new Date(now).toISOString(),
  };
}

const PATCH_59 = `@@ -1,9 +1,18 @@
 import { Invoice } from "./types";
+import { rateOn } from "../money/rates";
+import { formatMoney } from "../money/format";
 
-export function invoiceRows(invoices: Invoice[]) {
-  return invoices.map((i) => [i.number, i.customer, i.total]);
+export async function invoiceRows(invoices: Invoice[]) {
+  const rows = [["Number", "Customer", "Amount", "Currency", "Rate to USD", "Date"]];
+  for (const i of invoices) {
+    const rate = await rateOn(i.currency, i.issuedOn);
+    rows.push([i.number, i.customer, formatMoney(i.total, i.currency), i.currency, rate.toFixed(6), i.issuedOn]);
+  }
+  return rows;
 }`;

function pullFiles(number: number): unknown[] {
  if (number === 59) {
    return [
      { filename: "src/invoices/export.ts", status: "modified", additions: 12, deletions: 3, changes: 15, patch: PATCH_59 },
      { filename: "src/invoices/ExportButton.tsx", status: "added", additions: 64, deletions: 0, changes: 64, patch: "@@ -0,0 +1,6 @@\n+export function ExportButton({ month }: { month: string }) {\n+  return (\n+    <a className=\"btn\" href={`/api/invoices/${month}.csv`} download>\n+      Export to CSV\n+    </a>\n+  );" },
      { filename: "src/money/rates.ts", status: "modified", additions: 38, deletions: 9, changes: 47, patch: "@@ -12,4 +12,9 @@ export async function rateOn(currency: string, day: string) {\n-  return fetchRate(currency, day);\n+  const key = `${currency}:${day}`;\n+  const hit = cache.get(key);\n+  if (hit !== undefined) return hit;\n+  const rate = await fetchRate(currency, day);\n+  cache.set(key, rate);\n+  return rate;" },
      { filename: "test/invoices/export.test.ts", status: "added", additions: 70, deletions: 0, changes: 70, patch: "@@ -0,0 +1,5 @@\n+it(\"keeps each amount in its own currency\", async () => {\n+  const rows = await invoiceRows([euroInvoice]);\n+  expect(rows[1]).toContain(\"EUR\");\n+  expect(rows[1]![2]).toBe(\"€120.00\");\n+});" },
    ];
  }
  return [{ filename: "src/cart/total.ts", status: "modified", additions: 3, deletions: 3, changes: 6, patch: "@@ -4,6 +4,6 @@\n-export function cartTotal(items: Item[]) {\n+export function subtotal(items: Item[]) {\n   return items.reduce((n, i) => n + i.price * i.qty, 0);\n }" }];
}

/** The demo builder's live check: a feed that moves with the clock. */
export const DEMO_LIVE_CHECK = 9001;
const DEMO_FEED: readonly { readonly kind: string; readonly text: string; readonly tool?: string }[] = [
  { kind: "phase", text: "Sandbox: installing dependencies" },
  { kind: "phase", text: "Sandbox: ready (full)" },
  { kind: "tool", tool: "Read", text: "Reading factory: spec.md" },
  { kind: "say", text: "The export needs the month the invoices were issued, not paid." },
  { kind: "tool", tool: "Grep", text: 'Searching for "invoiceRows"' },
  { kind: "tool", tool: "Read", text: "Reading src/invoices/export.ts" },
  { kind: "tool", tool: "Edit", text: "Editing src/invoices/export.ts" },
  { kind: "tool", tool: "Write", text: "Writing src/invoices/ExportButton.tsx" },
  { kind: "tool", tool: "Bash", text: "Run the invoice tests" },
  { kind: "result", text: "tests: 1 failed, 41 passed" },
  { kind: "tool", tool: "Edit", text: "Editing src/invoices/export.ts" },
  { kind: "tool", tool: "Bash", text: "Run the invoice tests" },
  { kind: "result", text: "tests: 42 passed" },
  { kind: "tool", tool: "mcp__playwright__browser_navigate", text: "Browser: navigate" },
  { kind: "tool", tool: "Bash", text: "Record the export walkthrough" },
  { kind: "tool", tool: "Bash", text: "Commit the change" },
];

/** The live check at this moment: one more line every six seconds, round and round. */
export function demoLiveCheck(now: number): unknown {
  const step = 6_000;
  const cycle = DEMO_FEED.length * step;
  const into = now % cycle;
  const shown = Math.floor(into / step) + 1;
  const start = now - into;
  const lines = DEMO_FEED.slice(0, shown).map((l, i) => ({ ...l, at: new Date(start + i * step).toISOString() }));
  const spent = Math.round((0.18 + shown * 0.047) * 100) / 100;
  const last = lines[lines.length - 1]!;
  const payload = {
    schema: "live-progress/1", role: "builder", work_item: "wi-0145", started_at: new Date(now - 18 * 60_000).toISOString(),
    heartbeat_at: last.at, spent_usd: spent, cap_usd: 4, attempt: 2, finished: null, lines,
  };
  const doing = `${last.text.charAt(0).toLowerCase()}${last.text.slice(1)}`;
  return {
    id: DEMO_LIVE_CHECK, name: "factory/live: builder", status: "in_progress", conclusion: null,
    details_url: "https://github.com/demo/storefront/actions/runs/1",
    output: { title: `Builder: ${doing}, ${"$"}${spent.toFixed(2)} of ${"$"}4.00`, summary: `<!-- bsf:live ${JSON.stringify(payload)} -->` },
  };
}

function checkRuns(sha = SHA): unknown {
  // The judge's own job: running for the change it is judging.
  const judging = sha === SHA63 ? [{ id: 5, name: "gates / acceptance", status: "in_progress", conclusion: null, output: { title: null } }] : [];
  return {
    total_count: 4 + judging.length,
    check_runs: [
      ...judging,
      { id: 1, name: "factory/static", status: "completed", conclusion: "success", output: { title: "Types, lint and 12 guardrails pass" } },
      { id: 2, name: "factory/verification", status: "completed", conclusion: "success", output: { title: "Driven in the sandbox; recording attached" } },
      { id: 3, name: "factory/policy", status: "completed", conclusion: "success", output: { title: "No protected files touched" } },
      { id: 4, name: "ci / test", status: "completed", conclusion: "success", output: { title: "418 tests passed" } },
    ],
  };
}

const WORKFLOWS = ["audit", "budget-settle", "conflicts", "drop", "garden", "gates", "intake", "merge", "policy", "recompile", "review", "rollup", "run", "sync"];
function workflows(): unknown {
  return {
    total_count: WORKFLOWS.length,
    workflows: WORKFLOWS.map((w, i) => ({ id: 100 + i, name: `factory-${w}`, path: `.github/workflows/factory-${w}.yml`, state: "active" })),
  };
}
function workflowRuns(now: number): unknown {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  const r = (id: number, w: string, conclusion: string | null, ago: number, status = "completed") => ({
    id, name: `factory-${w}`, path: `.github/workflows/factory-${w}.yml`, workflow_id: 100 + WORKFLOWS.indexOf(w), status, conclusion,
    created_at: at(ago), updated_at: at(ago - MIN), html_url: `https://github.com/${DEMO_REPO}/actions/runs/${id}`, event: "workflow_dispatch",
  });
  return {
    total_count: 12,
    workflow_runs: [
      r(9012, "run", null, 18 * MIN, "in_progress"),
      r(9011, "gates", "success", 3 * HOUR),
      r(9010, "policy", "success", 3 * HOUR),
      r(9009, "sync", "failure", 4 * HOUR),
      r(9008, "merge", "success", 6 * HOUR),
      r(9007, "garden", "success", 18 * HOUR),
      r(9006, "intake", "success", 26 * HOUR),
      r(9005, "review", "success", 2 * DAY),
      r(9004, "rollup", "success", 2 * DAY),
      r(9003, "audit", "success", 3 * DAY),
      r(9002, "conflicts", "success", 3 * DAY),
      r(9001, "recompile", "success", 9 * DAY),
    ],
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = (): Response => json({ message: "Not Found" }, 404);

/** A fetch that answers as GitHub would for the sample factory, and refuses every write. */
export function demoFetch(now: () => number = Date.now): typeof fetch {
  const began = now();
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") throw new Error(DEMO_REFUSAL);

    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.origin !== "https://api.github.com") return notFound();
    const prefix = `/repos/${DEMO_REPO}`;
    if (!url.pathname.startsWith(prefix)) return notFound();
    const rest = decodeURIComponent(url.pathname.slice(prefix.length)).replace(/^\//, "");
    const t = now();
    const sample = sampleFactory(t, t - began);

    if (rest === "") {
      return json({ default_branch: "main", private: true, permissions: { push: true, admin: true, pull: true } });
    }
    if (rest === "pulls") return json(url.searchParams.get("state") === "closed" ? [] : sample.pulls);
    const pullMatch = /^pulls\/(\d+)(\/files|\/comments)?$/.exec(rest);
    if (pullMatch !== null) {
      const n = Number(pullMatch[1]);
      const base = sample.pulls.find((p) => p["number"] === n);
      if (base === undefined) return notFound();
      if (pullMatch[2] === "/files") return json(pullFiles(n));
      if (pullMatch[2] === "/comments") return json([]);
      return json(pullDetail(t, n, base));
    }
    const checkRunsOf = /^commits\/([^/]+)\/check-runs$/.exec(rest);
    if (checkRunsOf !== null) return json(checkRuns(checkRunsOf[1]));
    if (rest === `check-runs/${DEMO_LIVE_CHECK}`) return json(demoLiveCheck(t));
    if (rest === "actions/workflows") return json(workflows());
    if (rest === "actions/runs") return json(workflowRuns(t));
    if (rest === "issues") return json(url.searchParams.get("state") === "closed" ? [] : sample.issues);
    const issueMatch = /^issues\/(\d+)$/.exec(rest);
    if (issueMatch !== null) {
      const found = sample.issues.find((i) => i["number"] === Number(issueMatch[1]));
      return found === undefined ? notFound() : json(found);
    }
    const comment = /^issues\/(\d+)\/comments$/.exec(rest);
    if (comment !== null) return json(sample.comments[comment[1]!] ?? []);
    if (rest === "collaborators") {
      return json([
        { login: "maya", role_name: "admin", permissions: { admin: true, push: true } },
        { login: "devon", role_name: "write", permissions: { admin: false, push: true } },
      ]);
    }
    if (rest === "git/matching-refs/factory/live") {
      return json(Object.keys(sample.live).map((ref) => ({ ref, object: { sha: SHA } })));
    }

    if (rest.startsWith("contents")) {
      const path = rest.replace(/^contents\/?/, "");
      const ref = url.searchParams.get("ref");
      if (ref !== null && ref.startsWith("refs/factory/live/")) {
        const doc = sample.live[ref];
        return doc === undefined || path !== "status.json" ? notFound() : json({ content: b64(JSON.stringify(doc)), encoding: "base64", sha: SHA });
      }
      if (ref === "refs/factory/media") {
        // Pictures are drawn, not stored: a phone-shaped page, so a card has something tall to hold.
        if (/\.md$/.test(path)) return new Response("# What was tried\n\n1. Opened the invoices page.\n2. Pressed Export.\n3. Opened the file.\n", { headers: { "content-type": "text/markdown" } });
        const phone = path.includes("phone") || path.endsWith(".gif");
        const [w, h] = phone ? [390, 844] : [1280, 800];
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#f7f4ec"/><rect width="${w}" height="${Math.round(h * 0.45)}" fill="#2a1f6b"/><text x="24" y="70" font-family="sans-serif" font-size="26" fill="#fff">Invoices</text><rect x="24" y="100" width="${w - 48}" height="44" rx="8" fill="#fff"/><rect x="24" y="160" width="${Math.round((w - 48) / 2)}" height="44" rx="8" fill="#5b4bff"/></svg>`;
        return new Response(svg, { headers: { "content-type": "image/svg+xml" } });
      }
      if (ref === "refs/factory/data") {
        const names = sample.dirs[path];
        if (names !== undefined) return json(names.map((name) => ({ name, type: "file" })));
        const doc = sample.data[path];
        if (doc !== undefined) return json({ content: b64(JSON.stringify(doc)), encoding: "base64", sha: SHA });
        return notFound();
      }
      if (ref === null) {
        if (path === ".factory/definition/factory.yaml") return json({ content: b64(SAMPLE_SETTINGS), encoding: "base64", sha: SHA });
        const doc = sample.repoFiles[path];
        if (doc !== undefined) return json({ content: b64(typeof doc === "string" ? doc : JSON.stringify(doc)), encoding: "base64", sha: SHA });
      }
      return notFound();
    }
    return notFound();
  };
}
