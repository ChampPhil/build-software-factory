/**
 * What a pull request says first, chosen once for the PR text on GitHub and
 * the dashboard's PR page alike.
 */

export interface ReportOf {
  readonly role: string;
  readonly report: { readonly summary?: readonly string[] } | null | undefined;
}

/** The roles that write a PR's own account, in the order one is looked for. */
export const AUTHOR_ROLES = ["builder", "hardener", "setup"] as const;

/**
 * The summary lines a person reads first: the briefer's when it wrote one,
 * else the author's (builder, hardener or setup). Nothing else stands in.
 */
export function reportSummary(reports: readonly ReportOf[]): readonly string[] {
  const briefer = reports.find((r) => r.role === "briefer")?.report?.summary ?? [];
  if (briefer.length > 0) return briefer;
  const author = reports.find((r) => (AUTHOR_ROLES as readonly string[]).includes(r.role));
  // Only the author's own account. Another role's report says other things, and is never shown as the author's.
  return author?.report?.summary ?? [];
}

/* ------------------------------------------------- reports from before 1.0.3 */

type Doc = Record<string, unknown>;

const isDoc = (x: unknown): x is Doc => typeof x === "object" && x !== null && !Array.isArray(x);
const text = (x: unknown): string | null => (typeof x === "string" && x.trim() !== "" ? x : null);
const NO_REASON = "recorded by an earlier release";

/**
 * A report written by a release before 1.0.3 (`pr-report/1`), as the current
 * shape (`pr-report/2`). Pure: the stored report is never changed, the
 * reader is given the upgraded copy.
 *
 * This is the one place that knows how the two shapes differ, so the runner's
 * `bsf migrate` and every reader of a stored report (the runner's verdict, the
 * PR text and the dashboard) agree on what an old report says.
 *
 * - An answer `fulfilled` becomes `holds`. The old shape did not say whether
 *   it was seen in the app or from tests, and nothing can tell now, so it is
 *   `tests`, the weaker claim. Its evidence is kept.
 * - `unfulfilled` becomes `broken` and `could_not_check` becomes `not_checked`;
 *   the old `reason` becomes `why`.
 * - What the old shape said as findings, obvious errors and things not done
 *   become problems. They stop the change when the old verdict was `fail`; a
 *   thing not done always stopped it, as the old shape said.
 * - The old verdict word is dropped: code decides it from the answers and
 *   problems. A `fail` that left no reason is kept as one problem, so a
 *   change an earlier release rejected is not read as a clean one.
 */
export function upgradePrReportV1(old: Doc): Doc {
  const failed = old["verdict"] === "fail";
  const out: Doc = { schema: "pr-report/2" };
  for (const key of ["summary", "blocks", "focus", "technical", "conceptual", "documents"]) {
    if (old[key] !== undefined) out[key] = old[key];
  }

  const answers = (Array.isArray(old["answers"]) ? old["answers"] : []).filter(isDoc).map((a): Doc => {
    const files = Array.isArray(a["files"]) ? { files: a["files"] } : {};
    const reason = text(a["reason"]) ?? NO_REASON;
    if (a["answer"] === "fulfilled") {
      return { promise: a["promise"], answer: "holds", seen: "tests", evidence: text(a["evidence"]) ?? reason, ...files };
    }
    if (a["answer"] === "unfulfilled") return { promise: a["promise"], answer: "broken", why: reason, ...files };
    return { promise: a["promise"], answer: "not_checked", why: reason };
  });
  if (old["answers"] !== undefined) out["answers"] = answers;

  const problems: Doc[] = [];
  const keep = (list: unknown): Doc[] => (Array.isArray(list) ? list.filter(isDoc) : []);
  for (const f of keep(old["findings"])) {
    problems.push({
      what: text(f["check"]) ?? NO_REASON,
      ...(text(f["route"]) === null ? {} : { where: f["route"] }),
      ...(text(f["expected"]) === null ? {} : { expected: f["expected"] }),
      ...(text(f["observed"]) === null ? {} : { observed: f["observed"] }),
      ...(Array.isArray(f["evidence"]) ? { files: f["evidence"] } : {}),
      blocks: failed,
      next: "retry",
    });
  }
  for (const e of keep(old["obvious_errors"])) {
    problems.push({
      what: text(e["what"]) ?? NO_REASON,
      ...(text(e["where"]) === null ? {} : { where: e["where"] }),
      ...(Array.isArray(e["files"]) ? { files: e["files"] } : {}),
      blocks: failed,
      next: "retry",
    });
  }
  for (const n of keep(old["not_done"])) {
    const person = n["next"] === "needs_person";
    problems.push({
      what: text(n["what"]) ?? NO_REASON,
      blocks: true,
      next: person ? "needs_person" : "retry",
      ...(person ? { need: text(n["need"]) ?? "a person to say how" } : {}),
    });
  }
  if (failed && problems.length === 0 && answers.every((a) => a["answer"] === "holds")) {
    problems.push({ what: "An earlier release judged this change as failing and did not record why", blocks: true, next: "retry" });
  }
  if (problems.length > 0) out["problems"] = problems.slice(0, 20);
  return out;
}

/**
 * A stored report, with the report inside it upgraded when an earlier release
 * wrote it. Anything else comes back as it is. Every reader of a stored report
 * reads it through this, so none sees a shape it does not know.
 */
export function upgradeStoredReport<T extends { readonly report?: unknown }>(stored: T): T;
export function upgradeStoredReport<T extends { readonly report?: unknown }>(stored: T | null): T | null;
export function upgradeStoredReport<T extends { readonly report?: unknown }>(stored: T | null): T | null {
  if (stored === null || !isDoc(stored.report) || stored.report["schema"] !== "pr-report/1") return stored;
  return { ...stored, report: upgradePrReportV1(stored.report) };
}
