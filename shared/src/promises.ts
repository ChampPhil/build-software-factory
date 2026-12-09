/**
 * Whether the work did what was promised, decided by code from what the roles wrote down.
 *
 * Early in every pipeline someone writes down what will be true when the work
 * is done: the promises. At the end each one is answered, in one of three
 * ways: it holds (with what was done and seen), it is broken (with why), or it
 * was not checked (with why). Any role can also list a problem: one thing that
 * is wrong or left undone, and whether it stops the change. This module turns
 * those answers and problems into the verdict. The model never just says
 * "pass": a verdict word it writes is ignored, and no role is treated
 * differently from another.
 */

/** How a holding promise was seen: with the running app (or its output), or only from the tests. */
export type Seen = "directly" | "tests";

/** The answer to one promise. One of three shapes; the report schema enforces them. */
export type PromiseAnswer =
  | {
      readonly promise: string;
      readonly answer: "holds";
      readonly seen: Seen;
      /** What was done and what was seen. */
      readonly evidence: string;
      readonly files?: readonly string[];
    }
  | { readonly promise: string; readonly answer: "broken"; readonly why: string; readonly files?: readonly string[] }
  | { readonly promise: string; readonly answer: "not_checked"; readonly why: string };

/**
 * One thing that is wrong or not done.
 *
 * blocks: whether it stops the change. A problem that does not block is shown and never decides anything.
 * next: for a blocking problem, retry (another try can fix it) or needs_person (only a person can give what is missing).
 * need: for needs_person, the one thing that is needed.
 * promise: the promise it is about, as written, when it is about one.
 */
export interface Problem {
  readonly what: string;
  readonly where?: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly promise?: string;
  readonly files?: readonly string[];
  readonly blocks: boolean;
  readonly next: "retry" | "needs_person";
  readonly need?: string;
}

/** A proof file the factory itself found shows nothing (a blank screenshot, a recording that is one still frame). */
export interface WeakProof {
  readonly file: string;
  readonly why: string;
}

/** One thing that failed, in the words the builder reads on its next try. */
export interface FailedItem {
  readonly what: string;
  readonly why: string;
  readonly where?: string;
  readonly expected?: string;
  readonly observed?: string;
  readonly files?: readonly string[];
}

export interface Decision {
  readonly verdict: "pass" | "fail" | "could_not_verify";
  /** What failed: each broken promise, each blocking problem a retry can fix, and weak proof offered as evidence. */
  readonly failed: readonly FailedItem[];
  /** What only a person can give: each promise not checked, and each blocking problem that needs a person. */
  readonly needs: readonly string[];
}

const said = (s: string | undefined): s is string => typeof s === "string" && s.trim() !== "";
const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

const RANK = { broken: 0, not_checked: 1, holds: 2 } as const;

/**
 * The answer that counts when several roles answered the same promise: a broken one beats a
 * not-checked one beats a holding one, whoever gave it. Nobody's word outranks another's by role.
 */
function worstOf(answers: readonly PromiseAnswer[]): PromiseAnswer | undefined {
  return [...answers].sort((a, b) => RANK[a.answer] - RANK[b.answer])[0];
}

/**
 * Decide pass, fail or could-not-verify.
 *
 * promises: what was agreed. When none were written (an item from before 1.0),
 * the answers' own promises stand in, and an empty list is never a pass.
 *
 * Pass: every promise holds with evidence that is not weak, and no problem
 * blocks. Fail: a promise is broken, weak proof is the only proof offered, or
 * a blocking problem can be fixed on another try. Otherwise could_not_verify,
 * with what only a person can give. A problem that does not block is only shown.
 */
export function decide(o: {
  readonly promises: readonly string[];
  readonly answers?: readonly PromiseAnswer[] | undefined;
  readonly problems?: readonly { readonly role: string; readonly problem: Problem }[] | undefined;
  readonly weak?: readonly WeakProof[] | undefined;
}): Decision {
  const answers = o.answers ?? [];
  const failed: FailedItem[] = [];
  const needs: string[] = [];
  const weak = new Map((o.weak ?? []).map((w) => [w.file, w.why]));

  const promises = o.promises.length > 0 ? o.promises : answers.map((a) => a.promise);
  if (promises.length === 0) needs.push("no promise was answered, so nothing about the change was checked");

  promises.forEach((p) => {
    // An answer counts only for the promise it names: the agent check makes every answer copy its promise exactly.
    const a = worstOf(answers.filter((x) => norm(x.promise) === norm(p)));
    if (a === undefined) {
      needs.push(`"${p}": nobody answered it`);
      return;
    }
    if (a.answer === "broken") {
      failed.push({ what: p, why: said(a.why) ? a.why : "it was found not done", ...(a.files === undefined ? {} : { files: a.files }) });
      return;
    }
    if (a.answer === "not_checked") {
      needs.push(`"${p}": ${said(a.why) ? a.why : "it was not checked and nobody said what was missing"}`);
      return;
    }
    if (!said(a.evidence)) {
      needs.push(`"${p}": marked as holding with no evidence of what was done and seen`);
      return;
    }
    // Proof that shows nothing is not evidence (#130: a mostly empty screen, a recording of one still frame).
    const shown = a.files ?? [];
    const empty = shown.filter((f) => weak.has(f));
    if (shown.length > 0 && empty.length === shown.length) {
      failed.push({ what: p, why: `its only proof shows nothing: ${empty.map((f) => weak.get(f)).join("; ")}`, files: empty });
    }
  });

  for (const { role, problem: x } of o.problems ?? []) {
    if (!x.blocks) continue;
    if (x.next === "retry") {
      failed.push({
        what: x.what,
        why: said(x.observed) ? x.observed : `the ${role} reported it`,
        ...(x.where === undefined ? {} : { where: x.where }),
        ...(x.expected === undefined ? {} : { expected: x.expected }),
        ...(x.observed === undefined ? {} : { observed: x.observed }),
        ...(x.files === undefined ? {} : { files: x.files }),
      });
    } else {
      needs.push(`the ${role} reported "${x.what}" and needs ${said(x.need) ? x.need : "a person to say how"}`);
    }
  }

  const verdict = failed.length > 0 ? "fail" : needs.length > 0 ? "could_not_verify" : "pass";
  return { verdict, failed, needs };
}

/**
 * Where the same promise is both answered "holds" and named by a blocking problem.
 *
 * That is a contradiction: the writer says it holds and also that it is wrong.
 * The report is not stored until it says which one it means.
 *
 * @returns the promise texts, as written in the answers
 */
export function contradictions(answers: readonly PromiseAnswer[], problems: readonly Problem[]): readonly string[] {
  const blocked = new Set(problems.filter((p) => p.blocks && p.promise !== undefined).map((p) => norm(p.promise as string)));
  return answers.filter((a) => a.answer === "holds" && blocked.has(norm(a.promise))).map((a) => a.promise);
}

/**
 * Recorded evidence that does not hold, which nothing in the report explains.
 *
 * A file recorded as "does not hold" is a failed check. It counts as a
 * blocking problem unless a broken answer or a problem in the same report
 * names that file, which is where its reason is written.
 *
 * @param artifacts - the evidence recorded as not holding: its file and the one line said about it
 */
export function unexplainedEvidence(
  artifacts: readonly { readonly file: string; readonly line: string; readonly route?: string | null }[],
  answers: readonly PromiseAnswer[],
  problems: readonly Problem[],
): readonly Problem[] {
  const named = new Set<string>([
    ...answers.flatMap((a) => (a.answer === "broken" ? a.files ?? [] : [])),
    ...problems.flatMap((p) => p.files ?? []),
  ]);
  return artifacts
    .filter((a) => !named.has(a.file))
    .map((a) => ({
      what: said(a.line) ? a.line : `${a.file} was recorded as not holding`,
      ...(a.route === null || a.route === undefined ? {} : { where: a.route }),
      observed: `it was recorded as not holding (${a.file})`,
      files: [a.file],
      blocks: true,
      next: "retry" as const,
    }));
}

/**
 * What every check that comes from the repository's guardrail list starts with.
 *
 * A guardrail check is a promise like any other (the verifier must answer it,
 * and code decides from the answer), but it is told apart so a person sees it
 * as its own short list, and so the acceptance judge, which asks whether the
 * request was met, leaves it out.
 */
export const GUARDRAIL_CHECK_PREFIX = "Guardrail check: ";

/** Whether a promise is a guardrail check. */
export const isGuardrailCheck = (promise: string): boolean => promise.startsWith(GUARDRAIL_CHECK_PREFIX);

/** A guardrail check as a person reads it: without the label that marks it. */
const plainCheck = (promise: string): string => (isGuardrailCheck(promise) ? promise.slice(GUARDRAIL_CHECK_PREFIX.length) : promise);

/** The reports' own account of what was promised and what became of it. */
export interface PromiseOverview {
  /** One line per failed item: a broken promise, or a blocking problem a retry can fix. */
  readonly failed: readonly string[];
  /** One line per promise not checked, or blocking problem that needs a person, each with why. */
  readonly notChecked: readonly string[];
  /** "N of M promises hold: X observed directly, Y from tests only", or null when nothing was answered. Guardrail checks are not counted here. */
  readonly count: string | null;
  /** Every promise with its answer, passes included, as Markdown checklist lines. Guardrail checks are not listed here. */
  readonly details: readonly string[];
  /** "Guardrail checks: N of M hold", or null when the change had none. */
  readonly guardrailCount: string | null;
  /** Every guardrail check with its answer, as Markdown checklist lines. */
  readonly guardrailDetails: readonly string[];
}

type OverviewReport = { readonly answers?: readonly PromiseAnswer[] | undefined; readonly problems?: readonly Problem[] | undefined };

/**
 * What was promised and what became of it, for the PR and the dashboard.
 *
 * Both draw from the stored reports with this one function, so the two never
 * disagree. Failed and not-checked items come first and are short; passes live
 * in `details`.
 */
export function promiseOverview(reports: readonly { readonly role: string; readonly report: OverviewReport | null | undefined }[]): PromiseOverview {
  const one = (s: string): string => s.replace(/\s+/g, " ").trim();
  const failed: string[] = [];
  const notChecked: string[] = [];
  const details: string[] = [];
  const guardrailDetails: string[] = [];
  let holds = 0;
  let directly = 0;
  let total = 0;
  let guardHolds = 0;
  let guardTotal = 0;
  // One answer per promise, whoever gave it: the worst one counts.
  const byPromise = new Map<string, { role: string; answer: PromiseAnswer }>();
  for (const r of reports) {
    for (const a of r.report?.answers ?? []) {
      const key = norm(a.promise);
      const had = byPromise.get(key);
      if (had === undefined || RANK[a.answer] < RANK[had.answer.answer]) byPromise.set(key, { role: r.role, answer: a });
    }
  }
  const answered = [...byPromise.values()].map((x) => x.answer);
  for (const r of reports) {
    for (const a of answered.filter((x) => (r.report?.answers ?? []).includes(x))) {
      const guard = isGuardrailCheck(a.promise);
      const into = guard ? guardrailDetails : details;
      const name = one(plainCheck(a.promise));
      if (guard) guardTotal++;
      else total++;
      if (a.answer === "holds") {
        if (guard) guardHolds++;
        else {
          holds++;
          if (a.seen === "directly") directly++;
        }
        into.push(`- [x] ${name}${said(a.evidence) ? ` — ${one(a.evidence)}` : ""} (${a.seen === "directly" ? "seen directly" : "from tests only"})`);
      } else if (a.answer === "broken") {
        failed.push(`${one(a.promise)} — ${said(a.why) ? one(a.why) : "it was found not done"}`);
        into.push(`- [ ] ${name} — **Broken:** ${said(a.why) ? one(a.why) : "it was found not done"}`);
      } else {
        notChecked.push(`${one(a.promise)} — ${said(a.why) ? one(a.why) : "nothing was said about why"}`);
        into.push(`- [ ] ${name} — **Not checked:** ${said(a.why) ? one(a.why) : "nothing was said about why"}`);
      }
    }
    for (const p of r.report?.problems ?? []) {
      const where = p.where === undefined ? "" : ` (${one(p.where)})`;
      if (!p.blocks) {
        details.push(`- [ ] **The ${r.role} noted:** ${one(p.what)}${where}`);
      } else if (p.next === "retry") {
        failed.push(`${one(p.what)}${where}${said(p.observed) ? ` — ${one(p.observed)}` : ""}`);
        details.push(`- [ ] **Failed, reported by the ${r.role}:** ${one(p.what)}${where}`);
      } else {
        notChecked.push(`${one(p.what)}${where} — needs ${said(p.need) ? one(p.need) : "a person to say how"}`);
        details.push(`- [ ] **Needs a person, reported by the ${r.role}:** ${one(p.what)}${where}`);
      }
    }
  }
  const tests = holds - directly;
  return {
    failed,
    notChecked,
    count: total === 0 ? null : `${holds} of ${total} ${total === 1 ? "promise holds" : "promises hold"}: ${directly} observed directly, ${tests} from tests only`,
    details,
    guardrailCount: guardTotal === 0 ? null : `Guardrail checks: ${guardHolds} of ${guardTotal} hold`,
    guardrailDetails,
  };
}
