/**
 * What the Chief of Staff can do for a person in chat, besides answer: the same actions the Requests and Runs tabs offer.
 *
 * The chief only ever PROPOSES these. The person's own browser carries them out with their own GitHub sign-in, so the
 * chat can never do more than the tabs let that person do. Some need a click first (they cannot be undone, or they
 * spend money); the rest run as soon as they arrive, because a comment or a note can be answered by another comment.
 */

export type ChatOperation =
  | { readonly op: "comment"; readonly number: number; readonly body: string }
  | { readonly op: "request_changes"; readonly pr: number; readonly body: string }
  | { readonly op: "steer"; readonly run_id: string; readonly note: string }
  | { readonly op: "approve_pr"; readonly pr: number; readonly body?: string }
  | { readonly op: "merge_pr"; readonly pr: number; readonly method?: "squash" | "merge" | "rebase" }
  | { readonly op: "stop_run"; readonly work_item: string }
  | { readonly op: "drop_request"; readonly work_item: string; readonly why: string }
  | { readonly op: "retry_request"; readonly work_item: string }
  | { readonly op: "resume_request"; readonly work_item: string }
  | { readonly op: "rerun_checks"; readonly work_item: string };

export type ChatOperationName = ChatOperation["op"];

export const CHAT_OPERATION_NAMES: readonly ChatOperationName[] = [
  "comment", "request_changes", "steer", "approve_pr", "merge_pr", "stop_run", "drop_request", "retry_request", "resume_request", "rerun_checks",
];

/** Operations that run on their own. Everything else waits for the person's click. */
const RUNS_WITHOUT_A_CLICK: ReadonlySet<ChatOperationName> = new Set(["comment", "request_changes", "steer"]);

export function operationNeedsClick(op: ChatOperation): boolean {
  return !RUNS_WITHOUT_A_CLICK.has(op.op);
}

const MAX_OPERATIONS_PER_REPLY = 5;
const MAX_TEXT = 4_000;
const WORK_ITEM = /^wi_[0-9A-HJKMNP-TV-Z]{26}$/;
const RUN_ID = /^run_[0-9A-HJKMNP-TV-Z]{26}$/;

const positiveInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 10_000_000 ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, MAX_TEXT) : null);

/**
 * Read the operations a reply asks for. Anything that does not have exactly the right shape is dropped and named in
 * `rejected`, so a malformed or invented one never reaches the person's browser.
 */
export function parseChatOperations(raw: unknown): { readonly operations: readonly ChatOperation[]; readonly rejected: readonly string[] } {
  const operations: ChatOperation[] = [];
  const rejected: string[] = [];
  if (!Array.isArray(raw)) return { operations, rejected: ["operations was not a list"] };
  for (const item of raw.slice(0, MAX_OPERATIONS_PER_REPLY)) {
    const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const name = o["op"];
    const bad = (why: string): void => { rejected.push(`${typeof name === "string" ? name : "an action"}: ${why}`); };
    switch (name) {
      case "comment": {
        const number = positiveInt(o["number"]); const body = text(o["body"]);
        if (number === null || body === null) { bad("needs a number and a message"); break; }
        operations.push({ op: "comment", number, body });
        break;
      }
      case "request_changes": {
        const pr = positiveInt(o["pr"]); const body = text(o["body"]);
        if (pr === null || body === null) { bad("needs a pull request number and what to change"); break; }
        operations.push({ op: "request_changes", pr, body });
        break;
      }
      case "steer": {
        const note = text(o["note"]);
        if (typeof o["run_id"] !== "string" || !RUN_ID.test(o["run_id"]) || note === null) { bad("needs a run id and a note"); break; }
        operations.push({ op: "steer", run_id: o["run_id"], note });
        break;
      }
      case "approve_pr": {
        const pr = positiveInt(o["pr"]);
        if (pr === null) { bad("needs a pull request number"); break; }
        const body = text(o["body"]);
        operations.push(body === null ? { op: "approve_pr", pr } : { op: "approve_pr", pr, body });
        break;
      }
      case "merge_pr": {
        const pr = positiveInt(o["pr"]);
        if (pr === null) { bad("needs a pull request number"); break; }
        const m = o["method"];
        operations.push(m === "merge" || m === "rebase" || m === "squash" ? { op: "merge_pr", pr, method: m } : { op: "merge_pr", pr });
        break;
      }
      case "drop_request": {
        const why = text(o["why"]);
        if (typeof o["work_item"] !== "string" || !WORK_ITEM.test(o["work_item"]) || why === null) { bad("needs a request id and a reason"); break; }
        operations.push({ op: "drop_request", work_item: o["work_item"], why });
        break;
      }
      case "stop_run":
      case "retry_request":
      case "resume_request":
      case "rerun_checks": {
        if (typeof o["work_item"] !== "string" || !WORK_ITEM.test(o["work_item"])) { bad("needs a request id"); break; }
        operations.push({ op: name, work_item: o["work_item"] });
        break;
      }
      default:
        bad("not something the chief can do");
    }
  }
  if (raw.length > MAX_OPERATIONS_PER_REPLY) rejected.push(`only the first ${MAX_OPERATIONS_PER_REPLY} actions were kept`);
  return { operations, rejected };
}

/** What the operation does, in plain words, for the card and for the run log. `what` names the target when it is known. */
export function describeOperation(op: ChatOperation, what?: string): string {
  const target = what === undefined || what === "" ? null : what;
  switch (op.op) {
    case "comment": return `Post a comment on #${op.number}`;
    case "request_changes": return `Ask for changes on pull request #${op.pr}`;
    case "steer": return "Send a note to the running work";
    case "approve_pr": return `Approve pull request #${op.pr}`;
    case "merge_pr": return `Merge pull request #${op.pr}`;
    case "stop_run": return target === null ? "Stop the work that is running" : `Stop "${target}"`;
    case "drop_request": return target === null ? "Drop this request and close its pull request" : `Drop "${target}" and close its pull request`;
    case "retry_request": return target === null ? "Start this request again" : `Start "${target}" again`;
    case "resume_request": return target === null ? "Carry on now instead of waiting" : `Carry on with "${target}" now instead of waiting`;
    case "rerun_checks": return target === null ? "Run the failed checks again" : `Run the failed checks of "${target}" again`;
  }
}

/** The text a posted comment or review carries at its end, so the same operation is never posted twice. */
export function operationMarker(id: string): string {
  return `<!-- bsf-op:${id} -->`;
}
