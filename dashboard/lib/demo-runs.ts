/**
 * The demo's runs that are going, and the sandbox repair in each of its three states, written exactly
 * as the runner writes them: `live/2` on `refs/factory/live/<runId>`, `state.json` and `chats/`.
 */
import type { ChatDoc, LiveDoc, LiveLine, StateDoc, WorkItemDoc } from "@bsf/shared";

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

/** A finished build, with the records of what its two agents did. */
export function demoPastRun(now: number): Record<string, unknown> {
  return {
    schema: "run/2", id: "run-0050", work_item: "wi-0163", pipeline: "product_work", pr: 58, issue: null, head_sha: null,
    actions_run_id: 1, started_at: iso(now - 90 * MIN), ended_at: iso(now - 70 * MIN), duration_sec: 1200, cost_usd: 1.3, outcome: "passed",
    gates: { static: "pass", formal: "skip", prose: "pass", verifier: "pass" }, sandbox_edits: [],
    attempts: [{ attempt: 1, builder_report: "Added the reorder button.", builder_complete: true, gates: {}, verifier_verdict: "pass", verifier_breakdown: "", media: [], cost_usd: 1.3, duration_sec: 1200,
      trajectories: { builder: "runs/run-0050/trajectories/builder-attempt-1.jsonl.gz", verifier: "runs/run-0050/trajectories/verifier-attempt-1.jsonl.gz" } }],
  };
}

export function demoTrajectory(now: number): string {
  return [
    { at: iso(now - 80 * MIN), turn: 1, role: "builder", kind: "tool_use", tool: "Read", text: "src/orders/history.tsx" },
    { at: iso(now - 79 * MIN), turn: 2, role: "builder", kind: "text", text: "I will add a button to each past order." },
    { at: iso(now - 78 * MIN), turn: 3, role: "builder", kind: "tool_use", tool: "Edit", text: "src/orders/history.tsx" },
  ].map((e) => JSON.stringify(e)).join("\n");
}

/** The records on the data ref that the chat and the request pages read. */
export function demoData(now: number): Record<string, unknown> {
  const gates = { static: "pass", formal: "skip", prose: "pass", verifier: "pass" } as const;
  const state: StateDoc = {
    schema: "state/1", updated_at: iso(now), warm_chat: null, merge_queue: [], open_items: items(now),
    recent_chats: REQUESTS.map((r) => ({ id: r.chat, title: r.title, updated_at: iso(now - MIN), spent_usd: 0.1, active_work_item: r.id })),
    recent_runs: [{ id: "run-0050", work_item: "wi-0163", pipeline: "product_work", title: "Add a reorder button", pr: 58, outcome: "passed", cost_usd: 1.3, duration_sec: 1200, started_at: iso(now - 90 * MIN), ended_at: iso(now - 70 * MIN), gates }],
    metrics: { runs_30d: 31, merged_30d: 24, merged_without_edits_30d: 20, total_cost_usd_30d: 18.4, avg_duration_sec_30d: 900 },
  };
  const chats = Object.fromEntries(REQUESTS.map((r): [string, ChatDoc] => [`chats/${r.chat}.json`, {
    schema: "chat/1", id: r.chat, title: r.title, created_at: iso(now - 5 * MIN), updated_at: iso(now - MIN), spent_usd: 0.1,
    turns: [
      { id: "t1", role: "user", actor: "maya", at: iso(now - 5 * MIN), text: `${r.title}. Go ahead and build it.` },
      { id: "t2", role: "assistant", actor: "factory", at: iso(now - 4 * MIN), text: "Starting now.", launched_work_item: r.id },
      ...r.say.map((text, i) => ({ id: `t${3 + i}`, role: "assistant" as const, actor: "factory-pipeline", at: iso(now - (3 - i) * MIN), text })),
    ],
  }]));
  return {
    "state.json": state,
    ...chats,
    "runs/run-0050.json": demoPastRun(now),
    "items/wi-0163.json": {
      schema: "work-item/2", id: "wi-0163", pipeline: "product_work", status: "merged", title: "Add a reorder button", issue: null, pr: 58,
      created_at: iso(now - 95 * MIN), updated_at: iso(now - 70 * MIN),
    },
  };
}
