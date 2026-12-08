/**
 * Whether the work did what was promised, decided by code from the verifier's answers.
 *
 * Early in every pipeline someone writes down what will be true when the work
 * is done: the promises. At the end the verifier answers each one (fulfilled,
 * with what it did and saw; unfulfilled, with why; or could not check, with
 * what was missing) and names any obvious error a person would see. Any step
 * can also say "I didn't do this". This module turns those answers into the
 * verdict. The model never just says "pass": a verdict word it writes is
 * ignored.
 */

export type Answer = "fulfilled" | "unfulfilled" | "could_not_check";

/** The verifier's answer to one promise. */
export interface PromiseAnswer {
  /** The promise, as written. */
  readonly promise: string;
  readonly answer: Answer;
  /** For fulfilled: what the verifier did and what it saw. */
  readonly evidence?: string;
  /** For unfulfilled: why not. For could_not_check: what was missing. */
  readonly reason?: string;
  /** Files in the report that show it. */
  readonly files?: readonly string[];
}

/** Something a person who asked would look at and see as obviously wrong. */
export interface ObviousError {
  readonly what: string;
  readonly where?: string;
  readonly files?: readonly string[];
}

/** A step saying it did not do part of the work, and what would get it done. */
export interface NotDone {
  readonly what: string;
  /** retry: another try of the same step can do it. needs_person: only a person can give what is missing. */
  readonly next: "retry" | "needs_person";
  /** For needs_person: the one thing that is needed. */
  readonly need?: string;
}

/** A proof file the factory itself found shows nothing (a blank screenshot, a recording that is one still frame). */
export interface WeakProof {
  readonly file: string;
  readonly why: string;
}

export interface Decision {
  readonly verdict: "pass" | "fail" | "could_not_verify";
  /** What failed: each unfulfilled promise, obvious error, and step that said it could try again. */
  readonly failed: readonly { readonly what: string; readonly why: string; readonly files?: readonly string[] }[];
  /** What only a person can give: each promise that could not be checked, and each step that needs a person. */
  readonly needs: readonly string[];
}

const said = (s: string | undefined): s is string => typeof s === "string" && s.trim() !== "";

/**
 * Decide pass, fail or could-not-verify.
 *
 * promises: what was agreed. When none were written (an item from before 1.0),
 * the verifier's own list stands in, and an empty list is never a pass.
 *
 * Pass: every promise fulfilled with evidence that is not weak, no obvious
 * error, and no step left anything undone. Fail: a promise unfulfilled, an
 * obvious error, weak proof offered as evidence, or a step that can do it on
 * another try (the verifier is a checker, so what it left undone is never one).
 * Otherwise could_not_verify, with what only a person can give.
 */
export function decide(o: {
  readonly promises: readonly string[];
  readonly answers?: readonly PromiseAnswer[] | undefined;
  readonly obviousErrors?: readonly ObviousError[] | undefined;
  readonly notDone?: readonly { readonly role: string; readonly notDone: NotDone }[] | undefined;
  readonly weak?: readonly WeakProof[] | undefined;
}): Decision {
  const answers = o.answers ?? [];
  const failed: { what: string; why: string; files?: readonly string[] }[] = [];
  const needs: string[] = [];
  const weak = new Map((o.weak ?? []).map((w) => [w.file, w.why]));
  const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

  const promises = o.promises.length > 0 ? o.promises : answers.map((a) => a.promise);
  if (promises.length === 0) needs.push("the verifier answered no promise, so nothing about the change was checked");

  promises.forEach((p, i) => {
    const a = answers.find((x) => norm(x.promise) === norm(p)) ?? (answers.length === promises.length ? answers[i] : undefined);
    if (a === undefined) {
      needs.push(`"${p}": the verifier gave no answer for it`);
      return;
    }
    if (a.answer === "unfulfilled") {
      failed.push({ what: p, why: said(a.reason) ? a.reason : "the verifier found it not done", ...(a.files === undefined ? {} : { files: a.files }) });
      return;
    }
    if (a.answer === "could_not_check") {
      needs.push(`"${p}": ${said(a.reason) ? a.reason : "the verifier could not check it and did not say what was missing"}`);
      return;
    }
    if (!said(a.evidence)) {
      needs.push(`"${p}": marked done with no evidence of what was done and seen`);
      return;
    }
    // Proof that shows nothing is not evidence (#130: a mostly empty screen, a recording of one still frame).
    const shown = a.files ?? [];
    const empty = shown.filter((f) => weak.has(f));
    if (shown.length > 0 && empty.length === shown.length) {
      failed.push({ what: p, why: `its only proof shows nothing: ${empty.map((f) => weak.get(f)).join("; ")}`, files: empty });
    }
  });

  for (const e of o.obviousErrors ?? []) failed.push({ what: e.where === undefined ? "An obvious error" : `An obvious error on ${e.where}`, why: e.what, ...(e.files === undefined ? {} : { files: e.files }) });
  for (const n of o.notDone ?? []) {
    // The verifier checks; it does not build. What it left undone is not a fault the builder can
    // fix, so it goes to a person like any other check it could not make.
    if (n.notDone.next === "retry" && n.role !== "verifier") failed.push({ what: `The ${n.role} said it did not do this`, why: n.notDone.what });
    else needs.push(`the ${n.role} did not do "${n.notDone.what}" and needs ${said(n.notDone.need) ? n.notDone.need : "a person to say how"}`);
  }

  const verdict = failed.length > 0 ? "fail" : needs.length > 0 ? "could_not_verify" : "pass";
  return { verdict, failed, needs };
}

/**
 * What was promised and what became of it, as Markdown checklist lines.
 *
 * The PR prints these under its summary and the dashboard draws the same
 * lines, both from the stored reports, so the two never disagree.
 */
export function promiseChecklist(reports: readonly { readonly role: string; readonly report: { readonly answers?: readonly PromiseAnswer[] | undefined; readonly not_done?: readonly NotDone[] | undefined } | null | undefined }[]): readonly string[] {
  const one = (s: string): string => s.replace(/\s+/g, " ").trim();
  const lines: string[] = [];
  for (const a of reports.find((r) => r.role === "verifier")?.report?.answers ?? []) {
    if (a.answer === "fulfilled") lines.push(`- [x] ${one(a.promise)}${said(a.evidence) ? ` — ${one(a.evidence)}` : ""}`);
    else if (a.answer === "unfulfilled") lines.push(`- [ ] ${one(a.promise)} — **Not done:** ${said(a.reason) ? one(a.reason) : "the verifier found it not done"}`);
    else lines.push(`- [ ] ${one(a.promise)} — **Not checked:** ${said(a.reason) ? one(a.reason) : "nothing was said about why"}`);
  }
  for (const r of reports) {
    for (const n of r.report?.not_done ?? []) lines.push(`- [ ] **The ${r.role} did not do this:** ${one(n.what)}${n.next === "needs_person" && said(n.need) ? ` It needs ${one(n.need)}.` : ""}`);
  }
  return lines;
}
