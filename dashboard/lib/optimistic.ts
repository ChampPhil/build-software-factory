/**
 * An action that shows its result at once and takes it back if it fails.
 *
 * `act(fn, done, key)` marks `key` as held the moment it starts: the page hides
 * or relabels whatever the key names. The mark is dropped when
 *   - the call fails (with the reason said in words),
 *   - the factory's own records show the change (confirmed).
 * Time alone never takes an action back: the factory can take minutes to
 * write what it did, and showing the thing again made a done action look
 * undone. After ten minutes without confirmation the page says so plainly,
 * once, and the action stays shown as sent.
 *
 * Keys name what changed, and `isConfirmed` says how each is seen in the data:
 *   pr-gone:<n>            a pull request merged or closed: it is no longer open
 *   issue-gone:<n>         an issue closed: it is no longer open
 *   issue-accepted:<n>     the factory:accept label landed
 *   answered:<work item>   the request is no longer waiting on an answer
 *   candidate-decided:<id> the proposed rule is no longer pending
 *   retry:<work item>      the request is moving again, or finished
 *   dropped:<work item>    the request is no longer open
 *   issue-open:<n>         a closed issue is open again
 */
import { isDispatched, type Dispatched } from "./dispatch-watch";

export const SLOW_MS = 10 * 60_000;

export type Held = Readonly<Record<string, number>>;

export interface HeldData {
  readonly pulls: readonly { readonly number: number }[] | null;
  readonly issues: readonly { readonly number: number; readonly labels: readonly { readonly name: string }[] }[] | null;
  readonly open: readonly { readonly work_item: string; readonly status: string }[] | null;
  readonly pendingCandidates: readonly string[] | null;
}

export interface ActionDeps {
  /** slot: a toast with the same slot replaces the one before it. */
  readonly say: (text: string, slot?: string) => void;
  readonly refresh: () => void;
  readonly hold: (key: string) => void;
  readonly release: (key: string) => void;
  /** A button that started a workflow: watch that run and say how it ended in the same slot. */
  readonly watch?: (d: Dispatched, slot: string) => void;
}

let actions = 0;

export async function runAction(
  fn: () => Promise<unknown>,
  done: string,
  deps: ActionDeps,
  key: string | undefined,
  reason: (e: unknown) => string,
): Promise<boolean> {
  if (key !== undefined) deps.hold(key);
  // The outcome replaces "Saving…": the two side by side read as two things
  // happening (seen after an answer on the harness: "Saving…" stayed up under
  // "Answered").
  const slot = `action-${++actions}`;
  deps.say("Saving…", slot);
  try {
    const sent = await fn();
    deps.say(done, slot);
    deps.refresh();
    if (isDispatched(sent)) deps.watch?.(sent, slot);
    return true;
  } catch (e) {
    if (key !== undefined) deps.release(key);
    deps.say(`Could not do that: ${reason(e)}`, slot);
    return false;
  }
}

/** Whether the records already show what a held key promised. Unknown data is never confirmation. */
export function isConfirmed(key: string, d: HeldData): boolean {
  const [kind, ...rest] = key.split(":");
  const id = rest.join(":");
  switch (kind) {
    case "pr-gone":
      return d.pulls !== null && !d.pulls.some((p) => String(p.number) === id);
    case "issue-gone":
      return d.issues !== null && !d.issues.some((i) => String(i.number) === id);
    case "issue-accepted": {
      if (d.issues === null) return false;
      const issue = d.issues.find((i) => String(i.number) === id);
      return issue === undefined || issue.labels.some((l) => l.name === "factory:accept");
    }
    case "answered":
      return d.open !== null && !d.open.some((o) => o.work_item === id && o.status === "needs_info");
    case "retry":
      return d.open !== null && !d.open.some((o) => o.work_item === id && (o.status === "escalated" || o.status === "needs_info" || o.status === "failed"));
    case "issue-open":
      return d.issues !== null && d.issues.some((i) => String(i.number) === id);
    case "dropped":
      return d.open !== null && !d.open.some((o) => o.work_item === id);
    case "candidate-decided":
      return d.pendingCandidates !== null && !d.pendingCandidates.includes(id);
    default:
      return false;
  }
}

/** Drop what the records confirmed; keep the rest, and say which have waited past `slowMs`. */
export function sweep(held: Held, now: number, d: HeldData, slowMs = SLOW_MS): { readonly held: Held; readonly slow: readonly string[] } {
  const next: Record<string, number> = {};
  const slow: string[] = [];
  for (const [key, at] of Object.entries(held)) {
    if (isConfirmed(key, d)) continue;
    if (now - at >= slowMs) slow.push(key);
    next[key] = at;
  }
  return { held: next, slow };
}
