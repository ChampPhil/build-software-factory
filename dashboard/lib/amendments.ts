/**
 * Sandbox amendments as the Briefing shows them: the factory's pull requests
 * that change `.factory/sandbox/**` after setup, what each one changes, whether
 * it waits on a person, and what happened to the ones already settled.
 */
import { POLICY_CHECK } from "@bsf/shared";
import type { CheckRunSummary, PullSummary } from "./github";

export const SANDBOX_LABEL = "factory:sandbox";
export const NOT_NEEDED_LABEL = "factory:not-needed";
const AMEND_TITLE = /^Amend the factory's sandbox/i;

/** Whether a pull request is a sandbox amendment: the label, or the factory's own title on its setup branch. */
export function isAmendment(p: Pick<PullSummary, "labels" | "title" | "head">): boolean {
  if (p.labels.some((l) => l.name === SANDBOX_LABEL)) return true;
  return p.head.ref.startsWith("factory/setup-") && AMEND_TITLE.test(p.title);
}

/**
 * The one line saying what an amendment changes, from its description's focus
 * list ("- **What this amendment changes** — adds 2 outbound hosts; …"). Null
 * when the description has none, as an amendment opened before the line existed.
 */
export function amendmentSummary(body: string | null | undefined): string | null {
  const m = /\*\*What this amendment changes\*\*\s*[—:\-]\s*(.+)/.exec(body ?? "");
  return m === null ? null : m[1]!.trim();
}

/**
 * Whether the amendment waits on a person: its policy check asked for one
 * (action required, or a finished neutral that says it would need approval),
 * or is still holding. A passed or failed policy is not waiting on anyone.
 */
export function waitsOnOwner(checks: readonly Pick<CheckRunSummary, "name" | "status" | "conclusion">[]): boolean {
  const policy = checks.filter((c) => c.name === POLICY_CHECK).at(-1);
  if (policy === undefined) return false;
  if (policy.status !== "completed") return true;
  return policy.conclusion === "action_required" || policy.conclusion === "neutral";
}

export interface SettledAmendment {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly at: string;
  readonly how: "merged" | "not_needed" | "closed";
}

/** Closed amendments, newest first: merged, closed by the factory as no longer needed, or closed by a person. */
export function settledAmendments(
  closed: readonly (PullSummary & { readonly merged_at?: string | null; readonly closed_at?: string | null })[],
  max = 6,
): readonly SettledAmendment[] {
  return closed
    .filter(isAmendment)
    .map((p) => ({
      number: p.number,
      title: p.title,
      url: p.html_url,
      at: p.merged_at ?? p.closed_at ?? p.updated_at,
      how: p.merged_at != null ? ("merged" as const) : p.labels.some((l) => l.name === NOT_NEEDED_LABEL) ? ("not_needed" as const) : ("closed" as const),
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, max);
}
