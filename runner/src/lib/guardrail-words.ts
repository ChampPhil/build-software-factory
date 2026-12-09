/**
 * Plain words for a guardrail, kept apart from what a person said.
 *
 * A rule is written in the factory's own plain words. Where it came from is
 * named neutrally ("from a local chat on Dec 1"), never quoted, because the
 * list is committed and anyone who can read the repo can read it.
 */

const LONGEST_RULE = 120;

/** The first whole sentence of a text, cut at a word and never longer than the limit. Null when nothing is left. */
export function ruleFromText(text: string | null | undefined): string | null {
  let t = (text ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/[*_#>]+/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (t === "") return null;
  const first = /^.+?[.!?](?=\s|$)/.exec(t)?.[0];
  if (first !== undefined) t = first;
  if (t.length > LONGEST_RULE) {
    const cut = t.slice(0, LONGEST_RULE);
    t = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,;:(-]+$/, "")}.`;
  }
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "from a local chat on Dec 1": where a rule came from, with nothing quoted. */
export function originFromTime(at: string | null | undefined): string {
  const day = at === undefined || at === null ? null : new Date(at);
  const when = day === null || Number.isNaN(day.getTime()) ? "" : ` on ${MONTHS[day.getUTCMonth()]} ${day.getUTCDate()}`;
  return `from a local chat${when}`;
}
