/**
 * The promises a request is built against, as the conversation proposes them
 * and a person agrees to them.
 *
 * One version of this is one fact. The runner stores it on the factory's data
 * and posts it as an issue comment; the dashboard draws the same record. Both
 * import these functions, so the two can never describe it differently.
 */

export interface Summary {
  readonly version: number;
  readonly at: string;
  /** The issue comment it was posted as. */
  readonly comment?: number;
  /** What the person will see or be able to do, in a few plain lines. */
  readonly build: string;
  /**
   * Each thing that must be true when the work is done, one plain sentence
   * each. The verifier answers every one; nothing passes unless all hold.
   */
  readonly promises: readonly string[];
  readonly decisions: readonly string[];
  readonly left_out: readonly string[];
  /** Everything that would not change what the person sees or does. Any length, shown behind a click. */
  readonly details?: string;
  /** Set when what is proposed is closing this as a duplicate of other open work. */
  readonly duplicate_of?: string;
  /** Before 1.0.0 a summary had one goal instead of promises. Only shown for old records. */
  readonly goal?: string;
}

export const SUMMARY_MARK_START = "<!-- bsf:summary:";
export const SUMMARY_DATA_OPEN = "<!-- bsf:summary-data ";
export const SUMMARY_MARK = (workItem: string, version: number): string => `${SUMMARY_MARK_START}${workItem}:v${version} -->`;
const CLOSE = " -->";

/** JSON that cannot end the HTML comment it is carried in. */
const embed = (v: unknown): string => JSON.stringify(v).replace(/--/g, "\\u002d\\u002d");

/** Past this the details go to the dashboard only: GitHub refuses a comment over 65,536 characters. */
export const DETAILS_ON_GITHUB = 40_000;

/** The summary as its issue comment. The dashboard reads the data line and draws the same record. */
export function summaryComment(workItem: string, s: Summary, marker: string): string {
  const { comment: _, ...data } = s;
  const lines =
    s.duplicate_of !== undefined
      ? [`### This looks like work already open (v${s.version})`, "", s.build, "", `Reply to close this as a duplicate of \`${s.duplicate_of}\`, or tell me why it is different.`]
      : [
          `### Here's what I'll build (v${s.version})`,
          "",
          s.build,
          "",
          "**When it's done, all of this will be true.** Each one is checked before anything is called ready.",
          ...s.promises.map((p) => `- [ ] ${p}`),
          ...(s.decisions.length === 0 ? [] : ["", "**Your decisions**", ...s.decisions.map((d) => `- ${d}`)]),
          ...(s.left_out.length === 0 ? [] : ["", "**Left out**", ...s.left_out.map((d) => `- ${d}`)]),
          ...(s.details === undefined || s.details.trim() === ""
            ? []
            : s.details.length > DETAILS_ON_GITHUB
              ? ["", "The details are long, so they are on the dashboard, in full."]
              : ["", "<details><summary>Show details</summary>", "", s.details, "", "</details>"]),
          "",
          "Reply to agree in your own words, or tell me what's wrong.",
        ];
  return [marker, SUMMARY_MARK(workItem, s.version), `${SUMMARY_DATA_OPEN}${embed(data)}${CLOSE}`, ...lines].join("\n");
}

/** The summary in a comment, or null when the comment carries none. */
export function summaryOf(body: string): Summary | null {
  const i = body.indexOf(SUMMARY_DATA_OPEN);
  if (i < 0) return null;
  const end = body.indexOf(CLOSE, i + SUMMARY_DATA_OPEN.length);
  if (end < 0) return null;
  try {
    const s = JSON.parse(body.slice(i + SUMMARY_DATA_OPEN.length, end)) as Partial<Summary>;
    if (typeof s.version !== "number" || typeof s.build !== "string") return null;
    return { ...s, promises: s.promises ?? [], decisions: s.decisions ?? [], left_out: s.left_out ?? [] } as Summary;
  } catch {
    return null;
  }
}

/** The agreed summary in plain words: what the next steps are asked to build. */
export function summaryText(s: Summary): string {
  return [
    s.build,
    "Promises (each must be true when it is done):",
    ...s.promises.map((p, i) => `${i + 1}. ${p}`),
    ...(s.decisions.length === 0 ? [] : [`Decided: ${s.decisions.join("; ")}`]),
    ...(s.left_out.length === 0 ? [] : [`Left out: ${s.left_out.join("; ")}`]),
    ...(s.details === undefined || s.details.trim() === "" ? [] : [`Details: ${s.details}`]),
  ].join("\n");
}

/** What changed from one version to the next, in sentences. */
export function summaryChanges(before: Summary, after: Summary): readonly string[] {
  const out: string[] = [];
  if (before.build !== after.build) out.push("What gets built was reworded.");
  const added = (a: readonly string[], b: readonly string[]) => b.filter((x) => !a.includes(x));
  for (const d of added(before.promises, after.promises)) out.push(`New promise: ${d}`);
  for (const d of added(after.promises, before.promises)) out.push(`No longer promised: ${d}`);
  for (const d of added(before.decisions, after.decisions)) out.push(`Now decided: ${d}`);
  for (const d of added(after.decisions, before.decisions)) out.push(`No longer decided: ${d}`);
  for (const d of added(before.left_out, after.left_out)) out.push(`Now left out: ${d}`);
  for (const d of added(after.left_out, before.left_out)) out.push(`Back in: ${d}`);
  return out;
}

/**
 * `/agree` or `/agree v3` exactly: what the dashboard's Agree button posts.
 * Any other wording is read by the conversation's model, which records the
 * agreement through the same checks.
 */
export function agreeCommand(body: string): { readonly version: number | null } | null {
  const first = (body.trim().split("\n")[0] ?? "").trim();
  const m = /^\/agree(?:\s+v?(\d+))?\s*$/i.exec(first);
  return m === null ? null : { version: m[1] === undefined ? null : Number(m[1]) };
}

/**
 * Where each field of an agreed summary lands on the work item (a dotted path),
 * or null for a field that is only the record of the conversation. Typed by the
 * summary's own fields, so a field added to `Summary` does not compile until
 * someone says where it goes; and a test fills every field of the summary's
 * schema and checks it arrives. What a person agreed to is never left behind in
 * the conversation, where the roles that build and check the work cannot see it.
 */
export const SUMMARY_ON_WORK_ITEM: Readonly<Record<keyof Summary, string | null>> = {
  version: "agreed.version",
  at: null, // when it was posted: the conversation keeps it
  comment: null, // the issue comment it was posted as
  build: "agreed.build",
  promises: "promises",
  decisions: "agreed.decisions",
  left_out: "agreed.left_out",
  details: "agreed.details",
  duplicate_of: "related",
  goal: "agreed.goal",
};

/** The part of an agreed summary that goes on the work item beside its promises. */
export function summaryAgreed(s: Summary): {
  readonly version: number;
  readonly build: string;
  readonly decisions: readonly string[];
  readonly left_out: readonly string[];
  readonly details?: string;
  readonly goal?: string;
} {
  return {
    version: s.version,
    build: s.build,
    decisions: s.decisions,
    left_out: s.left_out,
    ...(s.details === undefined || s.details.trim() === "" ? {} : { details: s.details }),
    ...(s.goal === undefined || s.goal.trim() === "" ? {} : { goal: s.goal }),
  };
}

/** The most one request's conversation may spend when `limits.brainstorm_usd` is not set. Its code search is part of it. */
/** One promise is one outcome in one short sentence. There is no limit on how many there are. */
export const PROMISE_MAX_CHARS = 160;

/**
 * Promises that are too long to be one outcome.
 *
 * The limit is on writing a promise, here and in the spec check, and not on
 * the stored record: a promise an earlier release stored, at any length it
 * allowed, must still be read.
 */
export function promiseProblems(promises: readonly string[]): readonly string[] {
  return promises.flatMap((p, i) => (p.length > PROMISE_MAX_CHARS ? [`Promise ${i + 1} is ${p.length} characters; the most is ${PROMISE_MAX_CHARS}.`] : []));
}

export const TALK_LIMIT_USD = 3;
