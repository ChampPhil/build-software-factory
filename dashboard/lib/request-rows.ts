/**
 * The one list of requests, and the one rule for which of them need the person.
 *
 * The Requests page rows, its "Needs you" tab and the number on the "Requests" link in the top bar
 * all come from here, so they cannot disagree. A request is counted once however many records
 * mention it (the ledger, the factory state, an issue).
 */
import { plainStoredReason, type StateDoc } from "@bsf/shared";
import type { IssueSummary } from "./github";
import type { PendingRequest } from "./request";
import type { LedgerFile, LiveFile, WorkItemDoc } from "./types";
import { isPausedItem, viewStatus } from "./paused";
import { repairView } from "./sandbox-repair";
import { signalsFrom } from "./truth";
import { OPEN_STATUSES, REQUEST_FILTERS, needsYou, requestsFrom, type Need, type Request, type Signals } from "./view";

/** The statuses that mean a person has something to do: a hold to clear or a pull request to look at. */
export const PERSON_STATUSES: readonly string[] = ["blocked", "pr_open"];

/** What `state.json` says a request is called when it came from the factory's own records. */
export function sourceOfStateItem(item: StateDoc["open_items"][number]): string {
  return item.chat_id ? "Chief of Staff" : item.issue !== null ? "GitHub issue" : item.pipeline === "gardening" || item.pipeline === "hardening" ? "Schedule" : "Factory";
}

/**
 * Every request, newest first by the caller's sort: the ledger's, the factory state's that the ledger
 * does not have, and sent-but-not-yet-recorded ones. The same request in two records is one row.
 *
 * ledger: the ledger, or null.
 * docs: work item files by id.
 * issues: open issues, for titles.
 * pending: requests just sent from this browser.
 * state: the factory state, or null.
 */
export function requestRows(input: {
  readonly ledger: LedgerFile | null;
  readonly docs: Readonly<Record<string, WorkItemDoc>>;
  readonly issues: readonly IssueSummary[];
  readonly pending: readonly PendingRequest[];
  readonly state: StateDoc | null;
}): readonly Request[] {
  const legacyAll = requestsFrom(input.ledger, input.docs, input.issues, input.pending);
  const legacyIds = new Set(legacyAll.map((r) => r.id));
  const legacyIssues = new Set(legacyAll.map((r) => r.issue).filter((n): n is number => n !== null && n > 0));
  const stateItems: Request[] = (input.state?.open_items ?? [])
    .filter((item) => !legacyIds.has(item.id) && (item.issue === null || !legacyIssues.has(item.issue)))
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: repairView(item)?.state === "fixing" ? "repairing" : viewStatus(item),
      pipeline: item.pipeline,
      issue: item.issue,
      pr: item.pr,
      priority: "normal" as const,
      created_at: item.created_at,
      merged_at: null,
      open: OPEN_STATUSES.includes(item.status),
      ...(isPausedItem(item) ? { pause: { paused: item.paused, updated_at: item.updated_at } } : {}),
      ...(item.blocked_reason && repairView(item) === null
        ? { blocked: { kind: "person" as const, who: "you" as const, reason: plainStoredReason(item.blocked_reason), action: "Review in chat or PR", since: item.updated_at, ref: null } }
        : {}),
      doc: null,
    }));
  const stateTitles = new Set(stateItems.map((s) => s.title.trim().toLowerCase()));
  const dedupedLegacy = legacyAll.filter((r) => !(r.pending !== undefined && r.issue === 0 && stateTitles.has(r.title.trim().toLowerCase())));
  // One request is one row, however many records name it.
  const seen = new Set<string>();
  return [...dedupedLegacy, ...stateItems].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

/**
 * Which requests need the person, and which have a run going.
 *
 * The waiting-on-you list names some; any open request that is blocked or has a pull request waiting
 * is added, and a stranger's issue that asks for approval is added under its issue number. A request
 * the person has just answered (`acted`) is left out until the records catch up.
 */
export function signalsForRows(needs: readonly Need[], active: readonly LiveFile[], rows: readonly Request[], acted: (id: string) => boolean): Signals {
  const base = signalsFrom(needs, active);
  const needing = new Set(base.needing);
  for (const n of needs) if (n.kind === "outside" || n.kind === "ask") needing.add(`issue-${n.issue.number}`);
  for (const r of rows) if (r.open && PERSON_STATUSES.includes(r.status) && !acted(r.id)) needing.add(r.id);
  return { needing, running: base.running };
}

/** The requests that need the person: the Requests page's "Needs you" tab, row for row. */
export function needingRows(rows: readonly Request[], signals: Signals): readonly Request[] {
  const filter = REQUEST_FILTERS.find((f) => f.id === "needs")!;
  return rows.filter((r) => filter.fits(r, signals) && needsYou(r, signals));
}

/** The number on the "Requests" link: how many requests need the person. Always the length of `needingRows`. */
export const needsYouCount = (rows: readonly Request[], signals: Signals): number => needingRows(rows, signals).length;

/** The requests that need the person because they are held (blocked): the top bar's flag counts exactly these. */
export function blockedRows(rows: readonly Request[], signals: Signals): readonly Request[] {
  return needingRows(rows, signals).filter((r) => r.status === "blocked" || r.blocked !== undefined);
}

/** How many requests are held right now. */
export const blockedNeedingCount = (rows: readonly Request[], signals: Signals): number => blockedRows(rows, signals).length;
