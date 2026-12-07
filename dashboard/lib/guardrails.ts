/**
 * Purpose:
 *   What a guardrail row shows (FeedbackV3 8.2): a plain title that is never raw mined session
 *   text, the sentence it came from (cleaned, never cut mid-word), whether it is enforced outright,
 *   and the one review list for installed guardrails that would not clear the promotion bar today.
 *   All pure functions over the candidate record, so the page only lays them out.
 *
 * Exports:
 *   - `sourceSentence`, `guardrailTitle`, `enforcedOutright`, `belowPromotionBar`, `needsReview`.
 */
import type { Candidate } from "./rules";
import { GUARD_KINDS, guardKindOf } from "./rules";
import { plainText } from "./markdown";

/** Longest sentence shown whole. A longer one is shown by its first sentence, and never with a cut-off word. */
const MAX_SENTENCE = 220;

/** Words masked wherever mined text is shown. Deliberately short: the point is that nothing raw reaches a screen unfiltered. */
const MASKED = /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|cunt\w*|dick\w*|nigg\w*|fag\w*|retard\w*|slut\w*|whore\w*)\b/gi;

/** Words a sentence cannot end on: it was cut off. */
const DANGLING = /\b(the|a|an|of|to|and|or|but|with|in|on|for|that|which|is|are|be|not|by|from|as|if|when|then|so|it|this|these|those)$/i;

const clean = (raw: string | null | undefined): string =>
  plainText(raw ?? "")
    .replace(MASKED, (w) => `${w.charAt(0)}${"*".repeat(Math.max(0, w.length - 1))}`)
    .replace(/\s+/g, " ")
    .trim();

/** Whether text reads as a whole sentence rather than a fragment that was cut off. */
function wholeSentence(t: string): boolean {
  if (t.length < 12 || t.split(" ").length < 3) return false;
  if (/(…|\.\.\.)$/.test(t)) return false;
  const bare = t.replace(/[.!?)"'’”]+$/, "");
  if (DANGLING.test(bare)) return false;
  const open = (t.match(/[(\[{]/g) ?? []).length;
  const close = (t.match(/[)\]}]/g) ?? []).length;
  const quotes = (t.match(/"/g) ?? []).length;
  return open === close && quotes % 2 === 0;
}

/**
 * The sentence a guardrail came from, as a person can read it: Markdown removed, rude words masked,
 * and a long passage reduced to its first whole sentence. Null when there is no source quote or
 * what there is would only be a fragment, so the page says nothing rather than something cut off.
 */
export function sourceSentence(c: Pick<Candidate, "sources">): string | null {
  for (const s of c.sources) {
    const t = clean(s.quote);
    if (t === "") continue;
    if (t.length <= MAX_SENTENCE) return wholeSentence(t) ? t : null;
    const first = /^.{12,}?[.!?](\s|$)/.exec(t)?.[0].trim();
    if (first !== undefined && first.length <= MAX_SENTENCE && wholeSentence(first)) return first;
  }
  return null;
}

/**
 * A title in plain words. The candidate's own `problem_class` is session text and is used only when
 * it is already a whole, short sentence; anything else becomes "<kind> from N corrections".
 */
export function guardrailTitle(c: Pick<Candidate, "problem_class" | "proposed_fix" | "occurrences"> & { readonly rule?: string | undefined }): string {
  // The rule in plain words, when the record has one, always leads: the person's own words are its source, not its name.
  const rule = clean(c.rule);
  if (rule !== "") return rule.charAt(0).toUpperCase() + rule.slice(1) + (/[.!?]$/.test(rule) ? "" : ".");
  const t = clean(c.problem_class);
  if (t.length <= 110 && wholeSentence(t)) return t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
  const kind = GUARD_KINDS.find((k) => k.id === guardKindOf(c))?.label ?? "Guardrail";
  const n = Math.max(1, c.occurrences);
  return `${kind.replace(/s$/, "")} from ${n === 1 ? "one remark" : `${n} remarks`}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 1" from a timestamp; null when there is none or it is not a date. */
function shortDate(at: string | undefined): string | null {
  if (at === undefined) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? null : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * Where a guardrail came from, in the plain words shown under the rule: "from your chat on Dec 1",
 * "from a review comment on pull request 52", "from a change that was undone". Null when the record says nothing.
 */
export function sourceCaption(c: Pick<Candidate, "sources" | "first_seen">): string | null {
  const s = c.sources[0];
  if (s === undefined) return null;
  const on = shortDate(s.at ?? c.first_seen);
  const when = on === null ? "" : ` on ${on}`;
  switch (s.kind) {
    case "agent_chat": return `from your chat${when}`;
    case "review_comment": case "pr_comment": return s.pr === undefined ? `from a review comment${when}` : `from a review comment on pull request ${s.pr}`;
    case "revert": return `from a change that was undone${when}`;
    case "fix_commit": return `from a quick fix${when}`;
    case "bug": return `from a bug report${when}`;
    case "prose_rule": return "from a rule written in the repository";
    case "user_declared": return "from a rule you wrote down";
    default: return null;
  }
}

/** Whether the factory refuses a change that breaks it outright (a lint or runtime check, or code that cannot express the mistake). A written practice is guidance, not a gate. */
export function enforcedOutright(c: Pick<Candidate, "proposed_fix">): boolean {
  return guardKindOf(c) !== "practice";
}

/** The words that make a sentence an instruction: an order or a rule, not a reaction or a question. */
const INSTRUCTION = /^(?:please\s+)?(?:always|never|do not|don't|dont|must|should|use|avoid|prefer|add|keep|make|ensure|write|run|put|name|only|stop|remember|no\s)/i;
/** A scope: where the rule applies, named by a path, an extension, a layer or "in/for/when …". */
const SCOPE = /(?:[\w.-]+\/[\w./-]+|\.\w{1,5}\b|\b(?:in|for|when|inside|under|within|across|on)\s+\w+)/i;

/**
 * The promotion bar (8.2): an instruction (not a reaction or a question), specific enough to say
 * what passes and fails, scoped, and either repeated or confirmed by a person. Returns the parts it
 * failed, so the review list can say why. A field the data does not carry counts as failed: unknown
 * means "needs review", never "fine".
 *
 * c: the candidate. confirmed: whether a person accepted it (an installed rule was accepted or
 * built by setup, which the record does not distinguish, so the page passes false).
 */
export function belowPromotionBar(c: Pick<Candidate, "problem_class" | "sources" | "occurrences" | "critical_logic">, confirmed = false): readonly ("instruction" | "specific" | "scoped" | "repeated")[] {
  const text = sourceSentence(c) ?? clean(c.problem_class);
  const failed: ("instruction" | "specific" | "scoped" | "repeated")[] = [];
  if (text === "" || /\?\s*$/.test(text) || !INSTRUCTION.test(text.replace(/^[\s"'“]+/, ""))) failed.push("instruction");
  if (!wholeSentence(text) || text.split(" ").length < 5) failed.push("specific");
  if (!SCOPE.test(text)) failed.push("scoped");
  if (!(c.occurrences >= 2) && !confirmed) failed.push("repeated");
  return failed;
}

/** Whether an installed guardrail goes on the single review list. */
export const needsReview = (c: Parameters<typeof belowPromotionBar>[0], confirmed = false): boolean => belowPromotionBar(c, confirmed).length > 0;
