/**
 * The one structured step of a conversation: a summary of what will be built,
 * and a person's agreement to it. Nothing is built without that agreement.
 *
 * Agreement is `/agree` (or the dashboard's Agree button, which posts it), or
 * a reply that is plainly yes and nothing else. A yes that goes on to change
 * something ("build it, but keep the old button") is not agreement to the
 * summary on the page: it gets a new summary to agree to.
 */

export interface Summary {
  readonly version: number;
  readonly at: string;
  /** The issue comment it was posted as. */
  readonly comment?: number;
  readonly build: string;
  readonly goal: string;
  readonly decisions: readonly string[];
  readonly left_out: readonly string[];
  /** Everything that would not change what the person sees or does: implementation choices, file-level detail. Any length, shown behind a click. */
  readonly details?: string;
  /** Set when what is proposed is closing this as a duplicate of other open work. */
  readonly duplicate_of?: string;
}

const YES = "(?:build it|go ahead|ship it|do it|lgtm|agree|agreed|approved|looks good(?: to me)?|sounds good|that'?s (?:right|it|correct)|yes|yep|yeah|perfect|correct|please do)";
const PLAIN = new RegExp(`^${YES}(?:[\\s,.!;:-]+(?:${YES}|please|thanks|thank you|exactly))*[\\s.!]*$`, "i");

/** A reply that is yes and nothing else. */
export function isPlainAgreement(text: string): boolean {
  const t = text
    .trim()
    .replace(/[‘’]/g, "'")
    .replace(/^[^a-z0-9/]+/i, "")
    .replace(/[^a-z0-9.!']+$/i, "")
    .replace(/\s+/g, " ");
  return t.length > 0 && t.length <= 80 && PLAIN.test(t);
}

export type Reading =
  | { readonly kind: "agree"; readonly version: number }
  /** `/agree` for a summary that has since been replaced, or with none posted. */
  | { readonly kind: "stale"; readonly asked: number | null }
  | { readonly kind: "reply" };

/**
 * What one reply means while `latest` is the newest summary (null when none
 * has been posted).
 */
export function readAgreement(body: string, latest: number | null): Reading {
  const first = body.trim().split("\n")[0] ?? "";
  const command = /^\/agree(?:\s+v?(\d+))?\s*$/i.exec(first.trim());
  if (command !== null) {
    const asked = command[1] === undefined ? null : Number(command[1]);
    if (latest === null || (asked !== null && asked !== latest)) return { kind: "stale", asked };
    return { kind: "agree", version: latest };
  }
  if (latest !== null && isPlainAgreement(body)) return { kind: "agree", version: latest };
  return { kind: "reply" };
}

/**
 * What a reply means to a conversation. A plain "yes" agrees only to a summary
 * that is the last thing on the table: once they have answered it some other
 * way, "yes" answers whatever came after. `/agree vN` says which it means.
 */
export function readReply(
  convo: { readonly summaries?: readonly Summary[]; readonly turns: readonly { readonly who: string; readonly at: string; readonly comment?: number }[] } | null,
  body: string,
  comment?: number,
): Reading {
  const latest = convo?.summaries?.at(-1);
  const read = readAgreement(body, latest?.version ?? null);
  if (read.kind !== "agree" || body.trim().startsWith("/")) return read;
  const answered = convo!.turns.some((t) => t.who === "person" && Date.parse(t.at) > Date.parse(latest!.at) && (comment === undefined || t.comment !== comment));
  return answered ? { kind: "reply" } : read;
}

export const SUMMARY_MARK_START = "<!-- bsf:summary:";
export const SUMMARY_MARK = (workItem: string, version: number): string => `${SUMMARY_MARK_START}${workItem}:v${version} -->`;
const DATA_OPEN = "<!-- bsf:summary-data ";
const CLOSE = " -->";

const embed = (v: unknown): string => JSON.stringify(v).replace(/--/g, "\\u002d\\u002d");

/** The summary as its issue comment. The dashboard reads the data line and draws the card. */
export function summaryComment(workItem: string, s: Summary, marker: string): string {
  const { comment: _, ...data } = s;
  const lines =
    s.duplicate_of !== undefined
      ? [`### This looks like work already open (v${s.version})`, "", s.build, "", `Reply **/agree** to close this as a duplicate of \`${s.duplicate_of}\`, or tell me why it is different.`]
      : [
          `### Here's what I'll build (v${s.version})`,
          "",
          s.build,
          "",
          `**The goal it will be checked against:** ${s.goal}`,
          ...(s.decisions.length === 0 ? [] : ["", "**Your decisions**", ...s.decisions.map((d) => `- ✅ ${d}`)]),
          ...(s.left_out.length === 0 ? [] : ["", "**Left out**", ...s.left_out.map((d) => `- ${d}`)]),
          ...(s.details === undefined || s.details.trim() === ""
            ? []
            : s.details.length > 40_000
              ? ["", "The details are long, so they are on the dashboard, in full."]
              : ["", "<details><summary>Details (implementation choices; they do not change what you see)</summary>", "", s.details, "", "</details>"]),
          "",
          "Reply **/agree** to start, or tell me what's wrong.",
        ];
  return [marker, SUMMARY_MARK(workItem, s.version), `${DATA_OPEN}${embed(data)}${CLOSE}`, ...lines].join("\n");
}

/** The agreed summary in plain words: what the spec stage is asked to build. */
export function summaryText(s: Summary): string {
  return [
    s.build,
    `Goal: ${s.goal}`,
    ...(s.decisions.length === 0 ? [] : [`Decided: ${s.decisions.join("; ")}`]),
    ...(s.left_out.length === 0 ? [] : [`Left out: ${s.left_out.join("; ")}`]),
    ...(s.details === undefined || s.details.trim() === "" ? [] : [`Details: ${s.details}`]),
  ].join("\n");
}
