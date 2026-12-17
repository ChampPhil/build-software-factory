import { redactValues } from "../lib/redact.js";
import { isBootError } from "../sandbox/boot.js";

/**
 * The one place that turns "something went wrong" into what a person reads.
 *
 * A reason is one plain sentence that names the real cause and the one next step. It never holds a command line,
 * markdown symbols or a secret. What the machine really said goes in `detail`, redacted, for a "show details" fold.
 */
export interface PlainReason {
  readonly reason: string;
  readonly detail: string | null;
}

const DETAIL_MAX = 4000;
const REASON_MAX = 280;
const WHOLE_MAX = 420;

/** Markdown marks that would show up as stray symbols in a plain sentence. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|\s)[*_]{1,2}([^*_\n]+)[*_]{1,2}(?=\s|$)/g, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*>]\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether a piece of text reads as a shell command, a flag list or tool output rather than a sentence. */
export function looksTechnical(text: string): boolean {
  return (
    /(^|\s)(--?[a-z][\w-]*)(=|\s|$)/i.test(text) ||
    /\b[A-Z][A-Z0-9_]{2,}=\S/.test(text) ||
    /\b(docker|npm|npx|pnpm|yarn|pip|git|curl|bash|sh|node|python|make|cargo|go)\s+(run|install|ci|exec|build|test|pull|push|clone|-)/i.test(text) ||
    /Command failed|exited with code|exit status|ENOENT|EACCES|ECONNREFUSED|stack trace|at \S+ \(.+:\d+:\d+\)|\bTraceback\b/.test(text) ||
    /[|&;]{1,2}\s*\S/.test(text) ||
    /(?:^|\s)(?:\/|[A-Za-z]:\\)[\w./\\-]{6,}/.test(text)
  );
}

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const m = /^.*?[.!?](?=\s|$)/.exec(flat);
  return (m?.[0] ?? flat).trim();
}

function rawOf(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === "string" ? err : String(err);
}

/** The cause in plain words and the one next step, picked from what the failure looks like. */
function describeKind(raw: string): { cause: string; next: string } | null {
  if (/credit balance is too low|insufficient[_ ]quota|billing/i.test(raw)) {
    return { cause: "The coding tool's account has no credit left", next: "Top up the account or switch to another tool in Settings, then reply here to try again." };
  }
  if (/unauthorized|not logged in|authentication|token.*(expired|revoked)|invalid[_ ]grant|failed to authenticate/i.test(raw)) {
    return { cause: "The coding tool's login no longer works", next: "Connect the tool again in Settings, then reply here to try again." };
  }
  if (/budget cap reached/i.test(raw)) {
    return { cause: "The spending cap for this month was reached", next: "Raise the cap in Settings or wait for next month, then reply here to try again." };
  }
  if (/timed? ?out|ETIMEDOUT|deadline/i.test(raw)) {
    return { cause: "A step took longer than it is allowed to", next: "Press Try again, or ask in chat to split the request into smaller parts." };
  }
  if (/denied|forbidden|permission|\b40[13]\b|resource not accessible/i.test(raw)) {
    return { cause: "GitHub refused an action the factory tried", next: "Check that the factory's GitHub app still has access to this repository, then reply here to try again." };
  }
  if (/docker|container|image|pull access|no such image|daemon/i.test(raw)) {
    return { cause: "The sandbox could not start one of its helper programs", next: "Open the details to see which one, then reply here to try again once it is fixed." };
  }
  if (/Command failed|exited with code|exit status|ENOENT|spawn /i.test(raw)) {
    return { cause: "A command the sandbox runs failed", next: "Open the details to see which one, then reply here to try again once it is fixed." };
  }
  return null;
}

/**
 * Make one failure readable. `raw` is whatever the failure said (an error, a string, an agent's note).
 * A plain sentence the agent wrote is kept (with markdown symbols removed); anything that reads as a command or tool
 * output is replaced by a sentence naming the cause and the one next step.
 */
export function plainReason(raw: unknown, secrets: readonly string[] = [], opts: { readonly fallbackCause?: string } = {}): PlainReason {
  const rawText = rawOf(raw);
  const clean = redactValues(rawText, secrets);
  const detail = clean.trim() === "" ? null : clean.trim().slice(0, DETAIL_MAX);

  if (isBootError(raw)) {
    // The step is named in the recipe's own words only when that name reads as words and not as a command.
    const subject = raw.subject !== undefined && !looksTechnical(raw.subject) ? ` (${stripMarkdown(raw.subject).slice(0, 60)})` : "";
    const said = redactValues(raw.detail, secrets).trim().slice(0, DETAIL_MAX);
    return { reason: `${raw.message.replace(/\.$/, "")}${subject}. Reply here to try again once it is fixed.`, detail: said === "" ? null : said };
  }

  const flat = stripMarkdown(clean);
  // A short note the agent wrote in plain words is kept whole: it holds the next step too.
  if (flat !== "" && flat.length <= WHOLE_MAX && !looksTechnical(flat)) {
    return { reason: /[.!?]$/.test(flat) ? flat : `${flat}.`, detail: null };
  }
  const sentence = firstSentence(flat);
  if (sentence !== "" && sentence.length <= REASON_MAX && !looksTechnical(sentence)) {
    return { reason: /[.!?]$/.test(sentence) ? sentence : `${sentence}.`, detail };
  }
  const kind = describeKind(clean);
  if (kind) return { reason: `${kind.cause}. ${kind.next}`, detail };
  const cause = opts.fallbackCause ?? "The run stopped on an error the factory could not explain";
  return { reason: `${cause}. Open the details to see what happened, then reply here to try again.`, detail };
}

/** Several things went wrong at once: say the first plainly, keep all of them in the details. */
export function plainReasons(raws: readonly string[], secrets: readonly string[] = []): PlainReason {
  const first = plainReason(raws[0] ?? "", secrets);
  return raws.length <= 1 ? first : { reason: first.reason, detail: redactValues(raws.join("\n\n"), secrets).slice(0, DETAIL_MAX) };
}
