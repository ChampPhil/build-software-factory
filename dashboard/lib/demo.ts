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

import { demoLive, demoPausedRuns, demoTrajectory, withDemoFinished, withDemoPauses, withDemoPlan, withDemoRepairs } from "./demo-runs";
import { HOSTILE_PR_BODY, HOSTILE_REPO, hostileFactory, hostilePullFiles, hostileWorkflowPath } from "./demo-hostile";

export const DEMO_TOKEN = "demo-mode-no-token";
export const DEMO_REPO = "demo/storefront";

export function isDemo(token: string | null | undefined, repo?: string | null): boolean {
  return token === DEMO_TOKEN && (repo === undefined || repo === null || repo === DEMO_REPO || repo === HOSTILE_REPO);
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
// Three draft pull requests that show retrying, working, and waiting.
const SHA62 = "62".repeat(20);
const SHA63 = "63".repeat(20);
const SHA64 = "64".repeat(20);
const SHA65 = "65".repeat(20);
const SHA66 = "66".repeat(20);
const BOT = { login: "software-factory[bot]", type: "Bot" };
const ME = { login: "maya", type: "User" };

const SAMPLE_SETTINGS = `schema: factory/2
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
  product_work_hard_stop_pct: 110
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

  const gatesOf = (verifier: "pass" | "fail" | "skip" | "blocked" = "pass") => ({ static: "pass", formal: "pass", prose: "pass", verifier });
  const attempt = (n: number, cost: number, sec: number, verdict: "pass" | "fail" | "skip" | "blocked", breakdown: string, media: readonly Record<string, unknown>[] = []) => ({
    attempt: n, builder_report: "Done.", builder_complete: true, gates: gatesOf(verdict), verifier_verdict: verdict,
    verifier_breakdown: breakdown, media, trajectories: {}, cost_usd: cost, duration_sec: sec,
  });
  const runDoc = (id: string, work_item: string, pipeline: string, outcome: string, hoursAgo: number, minutes: number, cost: number, pr: number | null, attempts: readonly Record<string, unknown>[], verifier = "pass") => ({
    schema: "run/2", id, work_item, pipeline, pr, issue: null, head_sha: SHA, actions_run_id: 4100,
    started_at: at(hoursAgo * HOUR), ended_at: at(hoursAgo * HOUR - minutes * MIN), duration_sec: minutes * 60, cost_usd: cost,
    outcome, gates: gatesOf(verifier as "pass"), attempts, sandbox_edits: [],
  });
  const exportProof = [
    { name: "export.webm", kind: "video", path: "wi-0146/export.webm", role: "verifier", caption: "A person exports March's invoices and opens the file." },
    { name: "invoices-phone.png", kind: "image", path: "wi-0146/invoices-phone.png", role: "verifier", caption: "The invoices page on a phone shows the Export button under the filters." },
    { name: "notes.md", kind: "text", path: "wi-0146/notes.md", role: "verifier", caption: "What was tried, step by step." },
  ];
  const runs = [
    runDoc(run(31), "wi-0146", "product_work", "passed", 3, 31, 3.1, 59, [attempt(1, 3.1, 1860, "pass", "PASS March exports to a file that opens in a spreadsheet\nPASS Each amount keeps its own currency", exportProof)]),
    runDoc(run(30), "wi-0140", "product_work", "passed", 9, 26, 2.6, 57, [{
      ...attempt(1, 2.6, 1560, "pass", "PASS The receipt shows the order total"),
      trajectories: { builder: `runs/${run(30)}/trajectories/builder-attempt-1.jsonl.gz`, verifier: `runs/${run(30)}/trajectories/verifier-attempt-1.jsonl.gz` },
    }]),
    runDoc(run(29), "wi-0139", "gardening", "passed", 20, 12, 0.5, 56, [attempt(1, 0.5, 720, "pass", "PASS Behaviour is unchanged")]),
    runDoc(run(28), "wi-0147", "product_work", "failed", 26, 58, 3.4, null, [
      attempt(1, 1.7, 1700, "fail", "FAIL The session survives a tab that slept for 40 minutes: WebKit signed out"),
      attempt(2, 1.7, 1700, "fail", "FAIL The session survives a tab that slept for 40 minutes: the cookie is gone on resume"),
    ], "fail"),
    runDoc(run(27), "wi-0138", "hardening", "passed", 44, 19, 1.0, 55, [attempt(1, 1.0, 1140, "pass", "PASS Rounding outside the helper is flagged")]),
    runDoc(run(26), "wi-0137", "product_work", "cancelled", 52, 1, 0.02, null, []),
    runDoc(run(25), "wi-0136", "gardening", "passed", 68, 6, 0.22, null, [attempt(1, 0.22, 360, "skip", "")], "skip"),
  ];
  const runDocs = Object.fromEntries(runs.map((r) => [`runs/${r.id}.json`, r]));

  const item = (id: string, pipeline: string, title: string, status: string, ageMs: number, extra: Record<string, unknown> = {}) => ({
    schema: "work-item/2", id, pipeline, status, title, issue: null, pr: null, branch: `factory/${id}`,
    spec_markdown: "", spec_version: 1, agreed_at: at(ageMs), attempts: 1, spent_usd: 0.5,
    blocked_reason: null, waiting: null, created_at: at(ageMs), updated_at: at(ageMs / 2), ...extra,
  });
  const items = [
    item("wi-0143", "product_work", "Let customers filter order history by date", "in_conversation", 26 * HOUR, { issue: 42 }),
    item("wi-0146", "product_work", "Export invoices to CSV", "in_review", 5 * HOUR, { issue: 45, pr: 59 }),
    item("wi-0145", "product_work", "Add a dark mode toggle", "running", 40 * MIN, { issue: 44, attempts: 2 }),
    item("wi-0147", "product_work", "Keep shoppers signed in after Safari sleeps", "escalated", 28 * HOUR, { issue: 46, blocked_reason: "Safari's sleep behaviour cannot be checked in the sandbox." }),
    item("wi-0148", "product_work", "Add Apple Pay at checkout", "waiting_trust", 7 * HOUR, { issue: 47 }),
    item("wi-0149", "gardening", "Rename cartTotal to subtotal everywhere", "queued_to_merge", 9 * HOUR, { pr: 60 }),
    item("wi-0150", "product_work", "Add a billing summary page", "in_review", 3 * HOUR, { issue: 49, pr: 62, waiting: "The builder is fixing what was found. This is attempt 2 of 3." }),
    item("wi-0151", "product_work", "Let shoppers change their email on the settings page", "in_review", 2 * HOUR, { issue: 50, pr: 63 }),
    item("wi-0152", "product_work", "Show last month's total on the dashboard", "in_review", 4 * HOUR, { issue: 51, pr: 64, waiting: "A repair to the sandbox. The change is checked again once it is merged." }),
    item("wi-0144", "gardening", "Remove unused helpers in the cart module", "queued", 5 * HOUR),
    item("wi-0140", "product_work", "Show the order total on the receipt", "merged", 30 * HOUR, { issue: 41, pr: 57 }),
    item("wi-0139", "gardening", "Split the 600-line checkout component", "merged", 22 * HOUR, { pr: 56 }),
    item("wi-0138", "hardening", "A lint rule for rounding money outside the helper", "merged", 46 * HOUR, { pr: 55 }),
    item("wi-0137", "product_work", "Filter orders by date", "dropped", 52 * HOUR, { issue: 43 }),
    item("wi-0136", "gardening", "Tidy the search module", "dropped", 68 * HOUR),
  ];
  const openItems = items.filter((i) => !["merged", "dropped", "escalated_closed"].includes(i.status));
  const summary = (r: (typeof runs)[number]) => ({
    id: r.id, work_item: r.work_item, pipeline: r.pipeline, title: items.find((i) => i.id === r.work_item)?.title ?? r.work_item,
    pr: r.pr, outcome: r.outcome, cost_usd: r.cost_usd, duration_sec: r.duration_sec, started_at: r.started_at, ended_at: r.ended_at, gates: r.gates,
  });
  const passedRuns = runs.filter((r) => r.outcome === "passed");

  const data: Record<string, unknown> = {
    "state.json": {
      schema: "state/1",
      updated_at: at(MIN),
      recent_chats: [],
      open_items: openItems,
      recent_runs: runs.map(summary),
      merge_queue: [60],
      warm_chat: null,
      metrics: {
        runs_30d: 42, merged_30d: 31, merged_without_edits_30d: 27, total_cost_usd_30d: 21.4,
        avg_duration_sec_30d: passedRuns.reduce((n, r) => n + r.duration_sec, 0) / passedRuns.length,
      },
    },
    "budget.json": { schema: "budget/2", month: dayOf(0).slice(0, 7), spent_usd: { product_work: 15.2, gardening: 4.1, hardening: 2.1 }, inflight: [] },
    ...Object.fromEntries(items.map((i) => [`items/${i.id}.json`, i])),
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
    ...runDocs,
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
    "52": [{ id: 21, body: "Shoppers want to save things for later. A heart on each product, and a list on the account page.", created_at: at(2 * HOUR), user: ME }],
    "47": [{ id: 6, body: "Could you add Apple Pay? I'd buy more often.", created_at: at(7 * HOUR), user: { login: "kai-ext", type: "User" } }],
    "59": [
      { id: 7, body: "Opened with the recording of March's export. Both gates passed.", created_at: at(3 * HOUR), user: BOT },
    ],
  };

  const dirs: Record<string, readonly string[]> = {
    runs: [...demoPausedRuns(now).map((r) => `${r.id}.json`), ...runs.map((r) => `${r.id}.json`)],
  };

  const repoFiles: Record<string, unknown> = {
    ".factory/guardrails/baselines.json": {
      schema: "baselines/1",
      rules: {
        "money/no-raw-rounding": { count: 3, initial: 3, recorded_at: at(2 * DAY), native: "eslint" },
        "no-console-log": { count: 4, initial: 9, recorded_at: at(20 * DAY), native: "eslint" },
        "no-any": { count: 11, initial: 32, recorded_at: at(20 * DAY), by_file: { "src/cart.ts": 6, "src/search.ts": 5 }, native: "typescript-eslint" },
        "no-floating-promises": { count: 0, initial: 6, recorded_at: at(20 * DAY), retired: true, native: "typescript-eslint" },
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

  const live: Record<string, unknown> = demoLive(now);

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
    pull(65, "Add a wishlist to the account page", 2 * HOUR, "factory/wi-0165", true, ["factory:product-work"], SHA65),
    pull(66, "Show stock levels on product pages", 2 * HOUR, "factory/wi-0166", true, ["factory:product-work"], SHA66),
  ];
  const issue = (number: number, title: string, ageMs: number, login: string, association: string, names: string[] = []) => ({
    number, title, html_url: `https://github.com/${DEMO_REPO}/issues/${number}`, created_at: at(ageMs), user: { login }, labels: labels(...names), author_association: association,
  });
  const issues = [
    issue(52, "[Feature] Add a wishlist to the account page", 2 * HOUR, "maya", "OWNER"),
    issue(48, "Gift cards", 2 * HOUR, "pat-q", "NONE"),
    issue(47, "[Feature] Add Apple Pay at checkout", 7 * HOUR, "kai-ext", "NONE"),
    issue(46, "[Bug] Signed out after Safari sleeps", 28 * HOUR, "devon", "COLLABORATOR", ["factory:escalated"]),
    issue(45, "[Feature] Export invoices to CSV", 5 * HOUR, "maya", "OWNER"),
    issue(44, "[Feature] Add a dark mode toggle", 40 * MIN, "maya", "OWNER"),
    issue(42, "[Feature] Filter order history by date", 26 * HOUR, "maya", "OWNER", ["factory:needs-info"]),
  ];

  return { data: withDemoPlan(withDemoFinished(withDemoPauses(withDemoRepairs(data, now), now), now), now), dirs, repoFiles, live, comments, pulls, issues };
}

/** The pull request the demo shows in full: what the factory writes, and the change it made. */
function pullDetail(now: number, number: number, base: Record<string, unknown>): Record<string, unknown> {
  const bodies: Record<number, string> = {
    59: [
      "> [!TIP]",
      "> **Ready for review** — Product work · 1 attempt · 31m · 4 files (`+184` / `-12`)",
      "",
      "Adds **Export to CSV** to the invoice list. Each amount stays in the customer's currency.",
      "- A new column carries the exchange rate on the invoice date, so totals reconcile.",
      "- Rates are fetched once per invoice date and cached for the export.",
      "- Exports of more than 5,000 invoices stream instead of building in memory.",
      "",
      "## Proof",
      "A recording of March's 212 invoices exporting and opening in a spreadsheet.",
    ].join("\n"),
    60: "Renames `cartTotal` to `subtotal` in 14 files, which is what the receipt and the API already call it.\n\nNo behaviour changes; both gates passed.",
    65: "> [!NOTE]\n> **Paused** — the work so far is kept on this branch.\n>\n> Claude's usage limit was reached. The factory carries on by itself when it resets.",
    66: "> [!NOTE]\n> **Paused** — the work so far is kept on this branch.\n>\n> Claude's usage limit was reached. The factory carries on by itself and tries again every few hours.",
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

function checkRuns(sha = SHA): unknown {
  // A request paused for a usage limit has one neutral check that says so, as the runner reports it.
  if (sha === SHA65 || sha === SHA66) {
    return { total_count: 1, check_runs: [{ id: 5, name: "Factory-Clear", status: "completed", conclusion: "neutral", output: { title: "Paused until the usage limit resets", summary: "The checks run when the work is done." } }] };
  }
  return {
    total_count: 3,
    check_runs: [
      { id: 1, name: "Factory-Clear", status: "completed", conclusion: "success", output: { title: "Types, lint, 12 guardrails and the sandbox check pass" } },
      { id: 3, name: "policy", status: "completed", conclusion: "success", output: { title: "No protected files touched" } },
      { id: 4, name: "ci / test", status: "completed", conclusion: "success", output: { title: "418 tests passed" } },
    ],
  };
}

const WORKFLOWS = ["chat", "work", "check", "schedule"];
function workflows(hostile = false): unknown {
  return {
    total_count: WORKFLOWS.length,
    workflows: WORKFLOWS.map((w, i) => ({ id: 100 + i, name: `factory-${w}`, path: hostile && i === 1 ? hostileWorkflowPath() : `.github/workflows/factory-${w}.yml`, state: "active" })),
  };
}
function workflowRuns(now: number, hostile = false): unknown {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  const r = (id: number, w: string, conclusion: string | null, ago: number, status = "completed") => ({
    id, name: `factory-${w}`, path: hostile && w === "work" ? hostileWorkflowPath() : `.github/workflows/factory-${w}.yml`, workflow_id: 100 + WORKFLOWS.indexOf(w), status, conclusion,
    created_at: at(ago), updated_at: at(ago - MIN), html_url: `https://github.com/${DEMO_REPO}/actions/runs/${id}`, event: "workflow_dispatch",
  });
  return {
    total_count: 5,
    workflow_runs: [
      r(9012, "work", null, 18 * MIN, "in_progress"),
      r(9011, "check", "success", 3 * HOUR),
      r(9010, "chat", "success", 5 * HOUR),
      r(9009, "work", "failure", 26 * HOUR),
      r(9008, "schedule", "success", 18 * HOUR),
    ],
  };
}

/** A stand-in for a git sha: the same text gives the same one. */
const shaOf = (text: string): string => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(40, "0");
};
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = (): Response => json({ message: "Not Found" }, 404);

/** A fetch that answers as GitHub would for the sample factory, and refuses every write. */
/** The screenshot the finished waitlist request carries: what a person sees after joining past the cap. */
function waitlistScreen(): string {
  const [w, h] = [1280, 800];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Inter,Segoe UI,sans-serif">`
    + `<rect width="${w}" height="${h}" fill="#f6f5f1"/>`
    + `<rect width="${w}" height="72" fill="#ffffff"/><rect y="72" width="${w}" height="1" fill="#e4e1d8"/>`
    + `<text x="40" y="45" font-size="22" font-weight="700" fill="#16161a">storefront</text>`
    + `<text x="${w - 40}" y="45" font-size="16" fill="#5d5b55" text-anchor="end">Sign out</text>`
    + `<rect x="340" y="150" width="600" height="500" rx="20" fill="#ffffff" stroke="#e4e1d8"/>`
    + `<text x="640" y="235" font-size="20" fill="#5d5b55" text-anchor="middle">Thanks for signing up</text>`
    + `<text x="640" y="290" font-size="36" font-weight="700" fill="#16161a" text-anchor="middle">You're on the waitlist</text>`
    + `<text x="640" y="400" font-size="96" font-weight="800" fill="#2f3fe0" text-anchor="middle">#7</text>`
    + `<text x="640" y="450" font-size="18" fill="#5d5b55" text-anchor="middle">We'll email you the moment a spot opens.</text>`
    + `<rect x="420" y="510" width="440" height="10" rx="5" fill="#ecebe6"/><rect x="420" y="510" width="418" height="10" rx="5" fill="#2f3fe0"/>`
    + `<text x="640" y="560" font-size="16" fill="#5d5b55" text-anchor="middle">150 of 150 spots taken</text>`
    + `</svg>`;
}

export function demoFetch(now: () => number = Date.now, demoRepo: string = DEMO_REPO): typeof fetch {
  const hostile = demoRepo === HOSTILE_REPO;
  const began = now();
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET") throw new Error(DEMO_REFUSAL);

    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.origin !== "https://api.github.com") return notFound();
    const prefix = `/repos/${demoRepo}`;
    if (!url.pathname.startsWith(prefix)) return notFound();
    const rest = decodeURIComponent(url.pathname.slice(prefix.length)).replace(/^\//, "");
    const t = now();
    const sample = hostile ? hostileFactory(sampleFactory(t, t - began), t) : sampleFactory(t, t - began);

    if (rest === "") {
      return json({ default_branch: "main", private: true, permissions: { push: true, admin: true, pull: true } });
    }
    if (rest === "pulls") return json(url.searchParams.get("state") === "closed" ? [] : sample.pulls);
    const pullMatch = /^pulls\/(\d+)(\/files|\/comments)?$/.exec(rest);
    if (pullMatch !== null) {
      const n = Number(pullMatch[1]);
      const base = sample.pulls.find((p) => p["number"] === n);
      if (base === undefined) return notFound();
      if (pullMatch[2] === "/files") return json(hostile ? hostilePullFiles(pullFiles(n)) : pullFiles(n));
      if (pullMatch[2] === "/comments") return json([]);
      const detail = pullDetail(t, n, base);
      return json(hostile && n === 59 ? { ...detail, body: HOSTILE_PR_BODY } : detail);
    }
    const checkRunsOf = /^commits\/([^/]+)\/check-runs$/.exec(rest);
    if (checkRunsOf !== null) return json(checkRuns(checkRunsOf[1]));
    if (rest === "actions/workflows") return json(workflows(hostile));
    if (rest === "actions/runs") return json(workflowRuns(t, hostile));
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
      // A ref's sha changes when what it holds does, as on GitHub.
      return json(Object.entries(sample.live).map(([ref, doc]) => ({ ref, object: { sha: shaOf(JSON.stringify(doc)) } })));
    }

    if (rest.startsWith("contents")) {
      const path = rest.replace(/^contents\/?/, "");
      const ref = url.searchParams.get("ref");
      if (ref !== null && ref.startsWith("refs/factory/live/")) {
        const doc = sample.live[ref];
        return doc === undefined || path !== "status.json" ? notFound() : json({ content: b64(JSON.stringify(doc)), encoding: "base64", sha: SHA });
      }
      if (ref === "refs/factory/media") {
        if (path.includes("/trajectories/")) {
          const zipped = new Blob([demoTrajectory(t)]).stream().pipeThrough(new CompressionStream("gzip"));
          return new Response(zipped);
        }
        // Pictures are drawn, not stored: a phone-shaped page, so a card has something tall to hold.
        if (/\.md$/.test(path)) return new Response("# What was tried\n\n1. Opened the invoices page.\n2. Pressed Export.\n3. Opened the file.\n", { headers: { "content-type": "text/markdown" } });
        if (path.includes("waitlist")) return new Response(waitlistScreen(), { headers: { "content-type": "image/svg+xml" } });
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
