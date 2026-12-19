/**
 * The demo's runs that are going, and the sandbox repair in each of its three states, written exactly
 * as the runner writes them: `live/2` on `refs/factory/live/<runId>`, `state.json` and `chats/`.
 */
import type { ChatDoc, LiveDoc, LiveLine, RunDoc, StateDoc, WorkItemDoc } from "@bsf/shared";

const MIN = 60_000;
const STEP_MS = 6_000;

/** What the demo's builder is doing, one more line every six seconds, round and round. */
const FEED: readonly { readonly kind: LiveLine["kind"]; readonly text: string; readonly tool?: string }[] = [
  { kind: "stage", text: "Building, try 2 of 3" },
  { kind: "tool", tool: "Read", text: "Read: src/invoices/export.ts" },
  { kind: "text", text: "The export needs the month the invoices were issued, not paid." },
  { kind: "tool", tool: "Grep", text: "Grep: invoiceRows" },
  { kind: "tool", tool: "Edit", text: "Edit: src/invoices/export.ts" },
  { kind: "tool", tool: "Write", text: "Write: src/invoices/ExportButton.tsx" },
  { kind: "tool", tool: "Bash", text: "Bash: npm test -- invoices" },
  { kind: "text", text: "One test failed because the dates were in the wrong time zone. Fixing it." },
  { kind: "tool", tool: "Edit", text: "Edit: src/invoices/export.ts" },
  { kind: "tool", tool: "Bash", text: "Bash: npm test -- invoices" },
];

const iso = (ms: number): string => new Date(ms).toISOString();

function builderRun(now: number): LiveDoc {
  // Always a few lines in, so there is something to read the moment the page opens.
  const into = 4 * STEP_MS + (now % ((FEED.length - 4) * STEP_MS));
  const shown = Math.floor(into / STEP_MS) + 1;
  const start = now - into;
  return {
    schema: "live/2", id: "run-0032", kind: "work", work_item: "wi-0145", pipeline: "product_work",
    stage: "Building, try 2 of 3", step: "build", attempt: 2, max_attempts: 3,
    started_at: iso(now - 18 * MIN), spent_usd: Math.round((0.6 + shown * 0.05) * 100) / 100, budget_usd: 4,
    updated_at: iso(start + (shown - 1) * STEP_MS), actions_run_id: 1,
    lines: FEED.slice(0, shown).map((l, i) => ({ ...l, at: iso(start + i * STEP_MS) })),
  };
}

const REPAIRING = "Your app's sandbox didn't start: a helper service never answered (database). The factory is fixing the sandbox now, try 1 of 3.";
const FIXED = "I fixed the sandbox and merged the change (PR #71). Now restarting your request.";
const GAVE_UP = "I could not get the sandbox to start: a helper service never answered (database). The last thing it said was: \"FATAL: database files are incompatible with server\". I tried 3 fixes: raised the database wait to 2 minutes (the machine still did not start); changed the database image (it gave something up or reached further); rebuilt the data folder at start (the machine still did not start). One thing to do: open `.factory/sandbox/sandbox.json`, fix the step named above by hand, then reply here to try again.";

function repairRun(now: number): LiveDoc {
  const steps: readonly (readonly [number, string])[] = [
    [95_000, "Reading why the sandbox failed, try 1 of 3"],
    [60_000, "Changing the sandbox: .factory/sandbox/sandbox.json, try 1 of 3"],
    [35_000, "Changed .factory/sandbox/sandbox.json: The database now gets two minutes to start."],
    [8_000, "Starting the sandbox again to check the fix, try 1 of 3"],
  ];
  return {
    schema: "live/2", id: "run-0040", kind: "work", work_item: "wi-0160", pipeline: "gardening",
    stage: steps[steps.length - 1]![1], step: "sandbox", started_at: iso(now - 2 * MIN), spent_usd: 0.21, budget_usd: 1,
    updated_at: iso(now - 5_000), lines: steps.map(([ago, text]) => ({ at: iso(now - ago), kind: "stage", text })),
  };
}

export function demoLive(now: number): Readonly<Record<string, LiveDoc>> {
  return Object.fromEntries([builderRun(now), repairRun(now)].map((d) => [`refs/factory/live/${d.id}`, d]));
}

const REQUESTS = [
  { id: "wi-0160", chat: "chat_demo_fixing", title: "Add gift cards to checkout", status: "queued", waiting: REPAIRING, blocked: null, repair: { state: "fixing", attempt: 1, of: 3 }, say: [REPAIRING] },
  { id: "wi-0161", chat: "chat_demo_fixed", title: "Show delivery dates in the cart", status: "queued", waiting: FIXED, blocked: null, repair: { state: "fixed", attempt: 1, of: 3 }, say: [REPAIRING.replace("try 1", "try 1"), FIXED] },
  { id: "wi-0162", chat: "chat_demo_gaveup", title: "Let shoppers save an address", status: "escalated", waiting: null, blocked: GAVE_UP, repair: { state: "gave_up", attempt: 3, of: 3 }, say: [REPAIRING, GAVE_UP] },
] as const;

function items(now: number): readonly WorkItemDoc[] {
  return REQUESTS.map((r) => ({
    schema: "work-item/2", id: r.id, pipeline: "product_work", status: r.status, title: r.title, chat_id: r.chat,
    issue: null, pr: null, branch: null, spec_markdown: "", spec_version: 1, agreed_at: iso(now - 4 * MIN), attempts: 0,
    spent_usd: 0, blocked_reason: r.blocked, waiting: r.waiting, repair: r.repair, created_at: iso(now - 4 * MIN), updated_at: iso(now - MIN),
  }));
}

export function demoTrajectory(now: number): string {
  return [
    { at: iso(now - 80 * MIN), turn: 1, role: "builder", kind: "tool_use", tool: "Read", text: "src/orders/history.tsx" },
    { at: iso(now - 79 * MIN), turn: 2, role: "builder", kind: "text", text: "I will add a button to each past order." },
    { at: iso(now - 78 * MIN), turn: 3, role: "builder", kind: "tool_use", tool: "Edit", text: "src/orders/history.tsx" },
  ].map((e) => JSON.stringify(e)).join("\n");
}

/** The demo's records with the three requests that hit a sandbox repair added: their state, items and chats. */
export function withDemoRepairs(data: Readonly<Record<string, unknown>>, now: number): Record<string, unknown> {
  const state = data["state.json"] as StateDoc;
  const repairs = items(now);
  const chats = Object.fromEntries(REQUESTS.map((r): [string, ChatDoc] => [`chats/${r.chat}.json`, {
    schema: "chat/1", id: r.chat, title: r.title, created_at: iso(now - 5 * MIN), updated_at: iso(now - MIN), spent_usd: 0.1,
    turns: [
      { id: "t1", role: "user", actor: "maya", at: iso(now - 5 * MIN), text: `${r.title}. Go ahead and build it.` },
      { id: "t2", role: "assistant", actor: "factory", at: iso(now - 4 * MIN), text: "Starting now.", launched_work_item: r.id },
      ...r.say.map((text, i) => ({ id: `t${3 + i}`, role: "assistant" as const, actor: "factory-pipeline", at: iso(now - (3 - i) * MIN), text })),
    ],
  }]));
  return {
    ...data,
    "state.json": {
      ...state,
      open_items: [...state.open_items, ...repairs],
      recent_chats: REQUESTS.map((r) => ({ id: r.chat, title: r.title, updated_at: iso(now - MIN), spent_usd: 0.1, active_work_item: r.id })),
    },
    ...Object.fromEntries(repairs.map((r) => [`items/${r.id}.json`, r])),
    ...chats,
  };
}

/* ------------------------------------------------------------ paused for a usage limit */

const HOUR = 3_600_000;

/** The runner's own words for a reset time: its clock times are UTC, because it cannot know where the person is. */
function resetWords(until: string, now: number): string {
  const t = new Date(until);
  const hh = t.getUTCHours();
  const mm = t.getUTCMinutes();
  const clock = `${hh % 12 === 0 ? 12 : hh % 12}${mm >= 10 ? `:${String(mm).padStart(2, "0")}` : mm > 0 ? `:0${mm}` : ""} ${hh < 12 ? "am" : "pm"} UTC`;
  return t.toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10) ? `around ${clock}` : `tomorrow around ${clock}`;
}

const PAUSED = [
  { id: "wi-0165", chat: "chat_demo_paused", title: "Add a wishlist to the account page", issue: 52, pr: 65, hours: 3 as number | null, hits: 1 },
  { id: "wi-0166", chat: "chat_demo_paused_open", title: "Show stock levels on product pages", issue: null, pr: 66, hours: null, hits: 2 },
] as const;

/** The run each paused request ended in, as the runner records it: outcome `paused`, the pull request kept, the plain sentence as the report. */
export function demoPausedRuns(now: number): readonly RunDoc[] {
  return PAUSED.map((r, i): RunDoc => ({
    schema: "run/2", id: `run-004${1 + i}`, work_item: r.id, pipeline: "product_work", pr: r.pr, issue: r.issue, head_sha: String(65 + i).repeat(20),
    actions_run_id: 4200 + i, started_at: iso(now - 80 * MIN), ended_at: iso(now - 20 * MIN), duration_sec: 3600, cost_usd: 0.9, outcome: "paused",
    gates: { static: "skip", formal: "skip", prose: "skip", verifier: "skip" },
    attempts: [{
      attempt: 1, builder_report: pausedWords(r.hours === null ? null : "later"), builder_complete: false,
      gates: { static: "skip", formal: "skip", prose: "skip", verifier: "skip" }, verifier_verdict: "skip", verifier_breakdown: "",
      media: [], trajectories: {}, cost_usd: 0.9, duration_sec: 3600,
    }],
    sandbox_edits: [], harness_driver: "claude-code", billing_mode: "subscription",
  }));
}

function pausedWords(until: string | null): string {
  return until === null
    ? "Claude's usage limit was reached. The factory carries on by itself and tries again every few hours."
    : "Claude's usage limit was reached. The factory carries on by itself when it resets.";
}

/**
 * Two requests a usage limit stopped, written as the runner writes them: still `queued`, with `paused`, its plain
 * sentence in `waiting`, the branch and draft pull request kept, and one plain line in the chat. One has a reset time; one has none.
 */
export function withDemoPauses(data: Readonly<Record<string, unknown>>, now: number): Record<string, unknown> {
  const state = data["state.json"] as StateDoc;
  const docs = PAUSED.map((r): WorkItemDoc => {
    const until = r.hours === null ? null : iso(now + r.hours * HOUR);
    const sentence = until === null
      ? "Claude's usage limit was reached. The factory carries on by itself and tries again every few hours."
      : `Claude's usage limit was reached. The factory carries on by itself when it resets (${resetWords(until, now)}).`;
    return {
      schema: "work-item/2", id: r.id, pipeline: "product_work", status: "queued", title: r.title, chat_id: r.chat,
      issue: r.issue, pr: r.pr, branch: `factory/${r.id}`, spec_markdown: "", spec_version: 1, agreed_at: iso(now - 2 * HOUR), attempts: 1,
      spent_usd: 0.9, blocked_reason: null, builder_session_id: "session_demo_paused", dispatch_mode: "standard",
      waiting: sentence, paused: { until, reason_plain: sentence, hits: r.hits, first_hit_at: iso(now - 25 * MIN) },
      created_at: iso(now - 2 * HOUR), updated_at: iso(now - 20 * MIN),
    };
  });
  const chats = Object.fromEntries(PAUSED.map((r, i): [string, ChatDoc] => [`chats/${r.chat}.json`, {
    schema: "chat/1", id: r.chat, title: r.title, created_at: iso(now - 2 * HOUR), updated_at: iso(now - 20 * MIN), spent_usd: 0.9,
    turns: [
      { id: "t1", role: "user", actor: "maya", at: iso(now - 2 * HOUR), text: `${r.title}. Go ahead and build it.` },
      { id: "t2", role: "assistant", actor: "factory", at: iso(now - 2 * HOUR + MIN), text: "Starting now.", launched_work_item: r.id },
      { id: "t3", role: "assistant", actor: "factory-pipeline", at: iso(now - 20 * MIN), text: `**${r.title}** (PR #${r.pr}): ${docs[i]!.waiting} Your work, its branch and its draft pull request are kept.` },
    ],
  }]));
  return {
    ...data,
    "state.json": {
      ...state,
      open_items: [...state.open_items, ...docs],
      recent_runs: [
        ...demoPausedRuns(now).map((d) => ({ id: d.id, work_item: d.work_item, pipeline: d.pipeline, title: PAUSED.find((r) => r.id === d.work_item)!.title, pr: d.pr, outcome: d.outcome, cost_usd: d.cost_usd, duration_sec: d.duration_sec, started_at: d.started_at, ended_at: d.ended_at, gates: d.gates, harness_driver: "claude-code" as const, billing_mode: "subscription" as const })),
        ...state.recent_runs,
      ],
      recent_chats: [...state.recent_chats, ...PAUSED.map((r) => ({ id: r.chat, title: r.title, updated_at: iso(now - 20 * MIN), spent_usd: 0.9, active_work_item: r.id }))],
    },
    ...Object.fromEntries(docs.map((d) => [`items/${d.id}.json`, d])),
    ...Object.fromEntries(demoPausedRuns(now).map((d) => [`runs/${d.id}.json`, d])),
    ...chats,
  };
}

/* ------------------------------------------------------------ finished work and the actions the chief asks for */

const DONE_CHAT = "chat_demo_finished";
const DONE_ITEM = "wi-0200";

/**
 * One finished request, as the chat shows it: the result card (summary, checks, a screenshot and some logs) with its
 * pull request open, and a reply of the chief's that asks for a merge and posts a comment.
 */
export function withDemoFinished(data: Readonly<Record<string, unknown>>, now: number): Record<string, unknown> {
  const state = data["state.json"] as StateDoc;
  const title = "Max users cap with waitlist right after brand crawl";
  const item: WorkItemDoc = {
    schema: "work-item/2", id: DONE_ITEM, pipeline: "product_work", status: "pr_open", title, chat_id: DONE_CHAT,
    issue: 213, pr: 214, branch: `factory/${DONE_ITEM}`, spec_markdown: "", spec_version: 1, agreed_at: iso(now - 70 * MIN), attempts: 1,
    spent_usd: 5.97, blocked_reason: null, waiting: null, created_at: iso(now - 70 * MIN), updated_at: iso(now - 5 * MIN),
  };
  const chat: ChatDoc = {
    schema: "chat/1", id: DONE_CHAT, title, created_at: iso(now - 70 * MIN), updated_at: iso(now - MIN), spent_usd: 0.4,
    turns: [
      { id: "t1", role: "user", actor: "maya", at: iso(now - 70 * MIN), text: "Add a cap on how many people can sign up, with a waitlist. Go ahead and build it." },
      { id: "t2", role: "assistant", actor: "factory", at: iso(now - 69 * MIN), text: "Started the work.", launched_work_item: DONE_ITEM },
      {
        id: "t3", role: "assistant", actor: "factory-pipeline", at: iso(now - 5 * MIN), text: `**${title}** (PR #214) is ready.`,
        pipeline_result: {
          work_item_id: DONE_ITEM, run_id: "run-0200", pipeline: "product_work", title, outcome: "passed", pr: 214,
          gates: { static: "pass", formal: "pass", prose: "pass", verifier: "pass" }, cost_usd: 5.97, duration_sec: 3660,
          summary: "With `WAITLIST_ENABLED` on, new people who finish sign-up past the cap join a waitlist and see a short note.\n\n- **Who counts:** only people who finished sign-up. Trial visitors who only looked around do not count, and existing owners are never blocked.\n- **Settings:** `WAITLIST_ENABLED` (on or off, default off) and `MAX_USERS` (a whole number). Both are explained in the README.\n- **Off by default:** with `WAITLIST_ENABLED` off, nothing changes.\n- **Tests:** the new rules are covered, and the full suite passes.",
          media: [
            { name: "waitlist-joined.png", kind: "image", path: "runs/run-0200/media/waitlist-joined.png", role: "verifier", size: 48_200 },
            { name: "api-transcript-cap-full.txt", kind: "text", path: "runs/run-0200/media/a.txt", role: "builder", size: 2_340 },
            { name: "api-transcript-cap-off.txt", kind: "text", path: "runs/run-0200/media/b.txt", role: "builder", size: 1_980 },
            { name: "check-local.txt", kind: "text", path: "runs/run-0200/media/c.txt", role: "verifier", size: 6_120 },
          ],
        },
      },
      {
        id: "t4", role: "assistant", actor: "chief-of-staff", at: iso(now - MIN), text: "The checks all passed. I can tell the team it is ready and merge it for you. Merging cannot be undone, so it waits for your tap.",
        operations: [
          { op: "comment", number: 213, body: "The waitlist cap is built and checked. PR #214 is ready for review." },
          { op: "merge_pr", pr: 214 },
        ],
      },
    ],
  };
  return {
    ...data,
    "state.json": {
      ...state,
      open_items: [...state.open_items, item],
      recent_chats: [{ id: DONE_CHAT, title, updated_at: iso(now - MIN), spent_usd: 0.4, active_work_item: DONE_ITEM }, ...state.recent_chats],
    },
    [`items/${DONE_ITEM}.json`]: item,
    [`chats/${DONE_CHAT}.json`]: chat,
  };
}

/* ------------------------------------------------------------ shaping an idea with the chief */

const PLAN_CHAT = "chat_demo_plan";

/**
 * A conversation where the chief turns a loose idea into a plan: it asks the one question that decides
 * the design, draws the flow, and proposes the work with two builders racing. Approving starts it.
 */
export function withDemoPlan(data: Readonly<Record<string, unknown>>, now: number): Record<string, unknown> {
  const state = data["state.json"] as StateDoc;
  const title = "Gift wrapping at checkout";
  const spec = [
    "## Goal",
    "Shoppers can add gift wrapping to any order at checkout, with an optional note for the person who gets it.",
    "",
    "## What changes",
    "- A **Gift wrap** choice on the checkout page, $4 per order, off by default.",
    "- An optional gift note, up to 200 characters, printed on the packing slip.",
    "- The order total and the receipt show the wrapping as its own line.",
    "",
    "## How we will know it works",
    "- The verifier checks out with and without wrapping and confirms both totals.",
    "- A note longer than 200 characters is stopped with a plain message.",
  ].join("\n");
  const chat: ChatDoc = {
    schema: "chat/1", id: PLAN_CHAT, title, created_at: iso(now - 12 * MIN), updated_at: iso(now - 2 * MIN), spent_usd: 0.06,
    turns: [
      { id: "p1", role: "user", actor: "maya", at: iso(now - 12 * MIN), text: "Shoppers keep asking for gift wrapping. Can we add it?" },
      { id: "p2", role: "assistant", actor: "chief-of-staff", at: iso(now - 11 * MIN), text: "Yes. One thing decides the design: is wrapping per order, or per item? Checkout today has one shipping box per order, so per order is the simple version." },
      { id: "p3", role: "user", actor: "maya", at: iso(now - 9 * MIN), text: "Per order. $4. Let them add a short note." },
      {
        id: "p4", role: "assistant", actor: "chief-of-staff", at: iso(now - 2 * MIN),
        text: "Here is how it would work. I suggest two builders race on it, and the better result goes forward.\n\n```mermaid\nflowchart LR\n  A[Cart] --> B[Checkout]\n  B --> C{Gift wrap?}\n  C -- yes --> D[Add $4 and a note]\n  C -- no --> E[Pay]\n  D --> E\n  E --> F[Receipt]\n```",
        proposed_spec: { version: 1, pipeline: "product_work", title, spec_markdown: spec, candidates: 2 },
      },
    ],
  };
  return {
    ...data,
    "state.json": { ...state, recent_chats: [{ id: PLAN_CHAT, title, updated_at: iso(now - 2 * MIN), spent_usd: 0.06, active_work_item: null }, ...state.recent_chats] },
    [`chats/${PLAN_CHAT}.json`]: chat,
  };
}
