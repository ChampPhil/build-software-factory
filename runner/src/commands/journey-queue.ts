import { dispatchRun } from "./dispatch-run.js";
import { fingerprint } from "./intake.js";
import type { GitHub } from "../lib/github.js";
import { workItemId } from "../lib/ids.js";
import { assertValid } from "../lib/schema.js";
import { FactoryStore, LEDGER, json, workItemPath } from "../lib/store.js";
import { JOURNEYS_PATH } from "./journeys.js";

/** File one definition change for a newly reachable path, then let the ordinary runner build and verify it. */
export async function queueJourney(gh: GitHub, gap: string, now: string): Promise<{ item: string | null; sent: boolean; reason: string }> {
  const store = new FactoryStore(gh);
  const id = workItemId(Date.parse(now));
  const title = `Journey: cover ${gap}`;
  const key = fingerprint({ title, body: JOURNEYS_PATH });
  const kind = "journey-discovery";
  const item = {
    schema: "work-item/1" as const,
    id, created_at: now,
    source: { kind: "schedule", ref: null, actor: "factory", via: null },
    trigger_class: "scheduled", pipeline: "definition", status: "queued",
    title, priority: "normal", fingerprint: key,
    body: [
      `The default branch has a page the journey list does not reach: ${JSON.stringify(gap)}.`,
      `Add one journey to ${JOURNEYS_PATH}. Keep all the existing journeys.`,
      "Open the page in the existing sandbox, exercise the new journey, and keep the proof. Update the scripted walkthrough when one is already checked in.",
      "Keep this change to journey coverage. Use the existing application and sandbox recipe.",
    ].join("\n"),
    runs: [], pr: null, parent: null, related: [], spec: null,
  };
  assertValid("work-item", item);
  let open: string | null = null;
  let reason = "";
  await store.data.commitWithRetry(async () => {
    const ledger = await store.ledger(now);
    const pending = ledger.open.find((entry) => entry.fingerprint === key || entry.fixes?.includes(kind) === true);
    if (pending !== undefined) {
      open = pending.status === "queued" && pending.fingerprint === key ? pending.work_item : null;
      reason = "An existing request is handling journey coverage.";
      return [];
    }
    if (ledger.recent.some((entry) => entry.fingerprint === key)) {
      open = null;
      reason = "The factory already handled this journey request.";
      return [];
    }
    open = id;
    const next = {
      ...ledger, updated_at: now,
      open: [...ledger.open, { work_item: id, pipeline: "definition", status: "queued", fingerprint: key, fixes: [kind], created_at: now }],
    };
    assertValid("ledger", next);
    return [{ path: workItemPath(id), content: json(item) }, { path: LEDGER, content: json(next) }];
  }, "queue one journey definition");
  if (open === null) return { item: null, sent: false, reason };
  const sent = await dispatchRun({ gh, workItem: open, now });
  return { item: open, sent: sent.sent, reason: sent.sent ? "The definition builder will check the new journey." : sent.why };
}
