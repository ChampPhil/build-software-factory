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
 *   guardrail-decided:<id> the proposed guardrail is no longer waiting
 *   retry:<work item>      the request is moving again, or finished
 *   dropped:<work item>    the request is no longer open
 *   issue-open:<n>         a closed issue is open again
 *   label-added:<n>:<name>   that label is on the issue
 *   label-removed:<n>:<name> that label is off the issue
 *   moved:<work item>:<pipeline> the request sits in that kind of work
 *   approved:<n>, changes-requested:<n>  shown on the pull request until it is no longer open
 *   goal-added:<text>, goal-removed:<id>, run-cancel:<id>, run-rerun:<id>, run-start:<file>
 *                          nothing in the factory's records names these quickly, so they
 *                          are confirmed by the first fresh read after they were sent
 */
import { isDispatched, type Dispatched } from "./dispatch-watch";

export const SLOW_MS = 10 * 60_000;

export type Held = Readonly<Record<string, number>>;

export interface HeldData {
  readonly pulls: readonly { readonly number: number }[] | null;
  readonly issues: readonly { readonly number: number; readonly labels: readonly { readonly name: string }[] }[] | null;
  readonly open: readonly { readonly work_item: string; readonly status: string; readonly pipeline?: string }[] | null;
  readonly pendingGuardrails: readonly string[] | null;
  /** When the page last finished loading fresh records, in ms; null before the first time. */
  readonly refreshedAt?: number | null;
}

/** Kinds whose effect is not named in the records at once: the first fresh read after sending settles them. */
const SETTLES_ON_REFRESH = new Set(["goal-added", "goal-removed", "run-cancel", "run-rerun", "run-start"]);
/** A read that began before the action was sent cannot show it, so a refresh only counts a moment after. */
export const REFRESH_GRACE_MS = 1500;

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
export function isConfirmed(key: string, d: HeldData, at?: number): boolean {
  const [kind, ...rest] = key.split(":");
  const id = rest.join(":");
  if (kind !== undefined && SETTLES_ON_REFRESH.has(kind)) {
    return at !== undefined && d.refreshedAt !== undefined && d.refreshedAt !== null && d.refreshedAt >= at + REFRESH_GRACE_MS;
  }
  switch (kind) {
    case "label-added":
    case "label-removed": {
      if (d.issues === null) return false;
      const sep = id.indexOf(":");
      const issue = d.issues.find((i) => String(i.number) === id.slice(0, sep));
      if (issue === undefined) return true;
      const has = issue.labels.some((l) => l.name === id.slice(sep + 1));
      return kind === "label-added" ? has : !has;
    }
    case "moved": {
      if (d.open === null) return false;
      const sep = id.lastIndexOf(":");
      const item = d.open.find((o) => o.work_item === id.slice(0, sep));
      return item === undefined || item.pipeline === id.slice(sep + 1);
    }
    case "approved":
    case "changes-requested":
      return d.pulls !== null && !d.pulls.some((p) => String(p.number) === id);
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
    case "guardrail-decided":
      return d.pendingGuardrails !== null && !d.pendingGuardrails.includes(id);
    default:
      return false;
  }
}

/** Drop what the records confirmed; keep the rest, and say which have waited past `slowMs`. */
export function sweep(held: Held, now: number, d: HeldData, slowMs = SLOW_MS): { readonly held: Held; readonly slow: readonly string[] } {
  const next: Record<string, number> = {};
  const slow: string[] = [];
  for (const [key, at] of Object.entries(held)) {
    if (isConfirmed(key, d, at)) continue;
    if (now - at >= slowMs) slow.push(key);
    next[key] = at;
  }
  return { held: next, slow };
}

/** The key for a label that was just added or removed, so every place showing labels agrees. */
export const labelKey = (kind: "added" | "removed", issue: number, name: string): string => `label-${kind}:${issue}:${name}`;

/** The key a new key cancels out: adding a label undoes a held removal of it, and the other way round. */
export function oppositeKey(key: string): string | null {
  if (key.startsWith("label-added:")) return `label-removed:${key.slice("label-added:".length)}`;
  if (key.startsWith("label-removed:")) return `label-added:${key.slice("label-removed:".length)}`;
  return null;
}

/**
 * The labels to show: the records' labels with what the person just did laid over them.
 * When a label was both removed and added, the later action wins.
 */
export function labelsShown(names: readonly string[], issue: number, held: Held): readonly string[] {
  const prefix = (kind: "added" | "removed"): string => labelKey(kind, issue, "");
  const wanted = new Map<string, boolean>(); // name -> shown?
  const acts = Object.entries(held)
    .flatMap(([k, at]) => (k.startsWith(prefix("added")) ? [{ name: k.slice(prefix("added").length), on: true, at }] : k.startsWith(prefix("removed")) ? [{ name: k.slice(prefix("removed").length), on: false, at }] : []))
    .sort((a, b) => a.at - b.at);
  for (const a of acts) wanted.set(a.name, a.on);
  const kept = names.filter((n) => wanted.get(n) !== false);
  const added = [...wanted].filter(([n, on]) => on && !names.includes(n)).map(([n]) => n);
  return [...kept, ...added];
}
