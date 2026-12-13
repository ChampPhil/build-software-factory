import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { LIMITS, limit } from "../lib/limits.js";
import { originFromTime, ruleFromText } from "../lib/guardrail-words.js";
import type { Guardrail, GuardrailKind } from "../lib/guardrails.js";
import {
  ensureMemex,
  locateSessions,
  openingFromTranscript,
  userTurnsFromTranscript,
  type HistoryRoots,
  type LocatedSession,
} from "./mine-stores.js";
import { adapterFor } from "./adapters/index.js";
import { readSaid, saidPath, type SaidLine } from "./local-hook.js";

const exec = promisify(execFile);

/**
 * `bsf mine-corrections` — read the user's own past agent sessions and find
 * the moments where they corrected one.
 *
 * This is the one thing in the factory that cannot be derived from the
 * repository: a correction is a human saying "no, not like that", and it lives
 * in the session logs on their machine. Those corrections are the best source
 * of guardrails there is, because each one is a rule the user already wanted
 * and had to state by hand.
 *
 * The chats are the Claude Code and Cursor transcripts for this checkout.
 * The checkout path is encoded the way each tool names its project folder,
 * and the session files in that folder are the ones read. memex then reads
 * a session by id. Pi, Kilo, and Hermes are not mined: those stores have
 * not been read on a machine we can test.
 *
 * Scoring decides which turns are really corrections. That judgement stays
 * here so it can be tested, rather than left to a search ranking.
 */

export interface MemexHit {
  readonly source?: string;
  readonly session_id?: string;
  readonly turn_id?: number;
  readonly role?: string;
  readonly text?: string;
  readonly snippet?: string;
  readonly ts?: number;
  readonly project?: string;
  readonly cwd?: string;
  readonly score?: number;
}

export interface Correction {
  readonly text: string;
  readonly source: string;
  readonly session: string;
  readonly at: string | null;
  /** How correction-like this turn is, 0 to 1. */
  readonly confidence: number;
  readonly signals: readonly string[];
  /**
   * Set when a classifier already chose how to enforce this correction.
   * Absent means the ordered phrase check in `proposedFix` decides.
   */
  readonly enforcement?: "api_change" | "static_rule" | "verification" | "context";
}

/* ------------------------------------------------------------- the classifier */

/**
 * What a correction looks like in a user's own words.
 *
 * Weighted because the strong signals are rare and the weak ones are common:
 * "actually" alone is how people think aloud, but "no, don't do that" is
 * unambiguous. A turn needs to clear the threshold on the sum, so one strong
 * signal or several weak ones both count.
 */
const SIGNALS: readonly { readonly name: string; readonly re: RegExp; readonly weight: number }[] = [
  { name: "explicit_no", re: /\b(no|nope),?\s+(don'?t|do not|that'?s|stop|wrong)\b/i, weight: 0.5 },
  { name: "prohibition", re: /\b(never|don'?t ever|do not ever|stop)\s+\w+/i, weight: 0.4 },
  { name: "undo", re: /\b(revert|undo|roll ?back|put (it|that) back)\b/i, weight: 0.45 },
  { name: "broke", re: /\byou (broke|deleted|removed|changed|overwrote)\b/i, weight: 0.45 },
  { name: "wrong", re: /\b(that'?s|this is|it'?s) (wrong|not right|incorrect|not what)\b/i, weight: 0.4 },
  // Having to say it twice is the strongest signal of all — repetition is
  // exactly what makes a correction worth a rule — so it stands on its own.
  { name: "repeated", re: /\b(i (already )?(told|said|asked)|as i (said|mentioned)|like i said)\b/i, weight: 0.45 },
  // "again" alone is not: "can you run that again" is a request.
  { name: "again", re: /\bagain\b/i, weight: 0.15 },
  { name: "instead", re: /\b(instead of|rather than|should (have|be) \w+)\b/i, weight: 0.25 },
  { name: "always", re: /\balways\s+(use|write|put|keep|run|prefer)\b/i, weight: 0.3 },
  { name: "why", re: /\bwhy (did|are) you\b/i, weight: 0.3 },
  { name: "actually", re: /\bactually\b/i, weight: 0.1 },
  { name: "not_like_that", re: /\bnot like (that|this)\b/i, weight: 0.4 },
];

/** Below this, a turn is somebody thinking aloud rather than correcting. */
export const CORRECTION_THRESHOLD = LIMITS.mining_correction_threshold.default;

export function scoreCorrection(text: string): { confidence: number; signals: readonly string[] } {
  const signals: string[] = [];
  let total = 0;
  for (const s of SIGNALS) {
    if (s.re.test(text)) {
      signals.push(s.name);
      total += s.weight;
    }
  }
  // A very long turn is usually a specification, not a correction, and a very
  // short one carries no rule worth keeping.
  const words = text.trim().split(/\s+/).length;
  if (words < 3) total *= 0.3;
  if (words > 200) total *= 0.5;
  return { confidence: Math.min(1, total), signals };
}


/* ------------------------------------------------------- what it is about */

/**
 * Whether a correction is about this repository or about the factory itself.
 *
 * These are two different things and the difference matters. "Use the api
 * client, not fetch" is this codebase's convention, and a guardrail here is
 * exactly right. "Stop attaching a screenshot of the title page and calling it
 * proof" is not about this codebase at all — it is a defect in how the factory
 * works, and a local guardrail for it is a private patch for a bug every other
 * factory also has. Hardened locally, it is fixed once for one person; sent
 * upstream, it is fixed once for everyone.
 *
 * Nothing routes on this yet: recording it now means the question can be asked
 * of history later instead of re-mining it, and it is already worth seeing on
 * the dashboard — a column of corrections marked `factory` is a list of bugs
 * somebody is working around.
 *
 * `repo` is the default and the safe one. A correction misread as a factory
 * defect would, once anything does route on this, leave a real convention
 * unenforced here.
 */
export type CorrectionTarget = "repo" | "factory";

/**
 * Words about the machinery rather than the code. Role names, the artefacts a
 * run produces, the things the factory does to a repository.
 */
const FACTORY_SIGNALS: readonly RegExp[] = [
  /\bfactory\b/i,
  /\b(the )?(builder|verifier|hardener|scorer|triage) (role|agent|keeps|should|is|did|never|always)\b/i,
  /\byou (keep|always|never) (open|opening|attach|attaching|file|filing) (a |the )?(pr|pull request|issue|screenshot|video|proof)\b/i,
  /\b(the )?(proof|screenshot|video|recording) (is|was|shows|never|just|only)\b/i,
  /\bstop (opening|filing|attaching|creating) (prs|pull requests|issues)\b/i,
  /\b(the )?(gate|gates|guardrail|baseline|ratchet|sandbox|work item|data ref)\b/i,
  /\bthe (bot|agent|app) (keeps|should|never|always|did)\b/i,
  /\b(spec|triage) (step|stage|role)\b/i,
  /\bauto[- ]?merge\b/i,
  /\brun (cost|budget|minutes)\b/i,
];

/** Where a correction is aimed, read from its own words. */
export function correctionTarget(text: string): { target: CorrectionTarget; signals: readonly string[] } {
  const signals = FACTORY_SIGNALS.filter((re) => re.test(text)).map((re) => re.source.slice(0, 28));
  return { target: signals.length > 0 ? "factory" : "repo", signals };
}

/* ------------------------------------------------------------ consent first */

export interface SessionSummary {
  readonly session: string;
  readonly source: string;
  readonly at: string | null;
  /** The session's opening message, so the user can recognise it. */
  readonly opening: string;
  readonly turns: number | null;
}

/**
 * List the sessions that *would* be read, without reading their contents.
 *
 * This exists because of the order phase 1 requires: list what was found,
 * let the user exclude any, and only then read one. These are their private
 * conversations on their own machine, some of which will have nothing to do
 * with this repository, so reading first and asking afterwards is not a thing
 * that can be undone by apologising.
 *
 * The opening message is the one piece of content shown, because a list of
 * session ids and dates is not something anyone can make a decision about.
 * It is redacted like everything else.
 */
export async function listSessions(opts: MineOptions): Promise<{
  available: boolean;
  sessions: readonly SessionSummary[];
  note: string;
}> {
  const look = locateSessions(opts.repoPath, opts.historyRoots);
  const found = look.sessions.filter((s) => sourceWanted(s.source, opts.sources));
  const sessions = found.map((s): SessionSummary => ({
    session: s.session,
    source: s.source,
    at: null,
    opening: redact(openingFromTranscript(s.file)),
    turns: null,
  }));

  return {
    available: true,
    sessions,
    note:
      sessions.length === 0
        ? `No Claude Code or Cursor transcripts for this checkout. Looked in: ${look.lookedIn.join("; ")}.`
        : `${sessions.length} session(s) found. Nothing past the opening line has been read: exclude any ` +
          "you would rather keep private, then mining reads only the rest.",
  };
}

/* ---------------------------------------------------------------- redaction */

/**
 * Strip anything secret-shaped before a mined turn goes anywhere.
 *
 * This is not optional and not delegated: mined text is written into the
 * repository's proposed guardrails, committed and pushed, and people paste
 * keys into agent chats. memex has redaction of its own, but it is applied on
 * some paths and not others, so the pass that matters is the one here —
 * immediately before the text leaves this process.
 */
type Replacement = string | ((match: string) => string);

const SECRETS: readonly { readonly re: RegExp; readonly as: Replacement }[] = [
  { re: /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g, as: "[github-token]" },
  { re: /\bsk-[A-Za-z0-9_-]{16,}\b/g, as: "[api-key]" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, as: "[api-key]" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, as: "[aws-key-id]" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, as: "[google-key]" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, as: "[slack-token]" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, as: "[private-key]" },
  { re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, as: "[jwt]" },
  { re: /\b[a-z]+:\/\/[^\s:@/]+:[^\s:@/]+@[^\s/]+/gi, as: "[url-with-credentials]" },
  // Anything assigned to a secret-shaped name, whatever the value looks like:
  // the name is the evidence, so the value never needs inspecting.
  {
    re: /\b(password|passwd|secret|token|api[_-]?key)\b(\s*[:=]\s*)\S+/gi,
    as: (m: string) => `${m.split(/[:=]/)[0]!.trimEnd()}: [redacted]`,
  },
];

/**
 * Swearing and slurs, stripped for the same reason secrets are: this text is
 * read by other people (on a PR, in a work item) and, for the strongest
 * words, by a model that is told to carry it into a guardrail. A person's
 * anger at an agent is still real signal — "you keep doing X" survives this
 * untouched — only the words that would be ugly to read later are masked.
 *
 * A word list is never complete and never exact: creative spelling gets past
 * it, and a rare real word that happens to contain one of these as a
 * substring could get caught. Word boundaries keep that rare; perfection is
 * not the bar, "nobody has to read a slur in a work item" is.
 */
const PROFANITY_WORDS: readonly string[] = [
  "fuck(?:ing|ed|er|s)?",
  "shit(?:ting|ted|ty|s)?",
  "bullshit",
  "bitch(?:ing|y|es)?",
  "bastard(?:s)?",
  "asshole(?:s)?",
  "ass(?:hole)?",
  "dick(?:head|s)?",
  "cunt(?:s)?",
  "piss(?:ing|ed)?",
  "crap(?:py)?",
  "goddamn(?:ed|it)?",
  "jackass(?:es)?",
  "douche(?:bag|s)?",
  "retard(?:ed|s)?",
  "whore(?:s)?",
  "slut(?:s|ty)?",
  "nigger(?:s)?",
  "nigga(?:s)?",
  "spic(?:s)?",
  "chink(?:s)?",
  "kike(?:s)?",
  "faggot(?:s)?",
  "tranny",
];
const PROFANITY = new RegExp(`\\b(?:${PROFANITY_WORDS.join("|")})\\b`, "gi");

export function redact(text: string): string {
  let out = text;
  for (const s of SECRETS) {
    out = typeof s.as === "string" ? out.replace(s.re, s.as) : out.replace(s.re, s.as);
  }
  out = out.replace(PROFANITY, (m) => `[${m[0]}${"*".repeat(Math.max(1, m.length - 1))}]`);
  return out;
}

/* -------------------------------------------------------------------- memex */

export interface MineOptions {
  readonly repoPath: string;
  readonly sources?: readonly string[];
  readonly threshold?: number;
  /**
   * Sessions the user excluded. Their transcript is not read. The id is the
   * session file's name, which is how the consent list names it.
   */
  readonly excludeSessions?: readonly string[];
  /**
   * Where `.cursor` and `.claude` live. Tests pass a temporary home.
   * Omit it to use this computer's home directory.
   */
  readonly historyRoots?: HistoryRoots;
  /** Injected in tests. Production installs the pinned memex and runs that. */
  readonly runMemex?: (args: readonly string[]) => Promise<string>;
  /**
   * The repository the messages were saved for, `OWNER/NAME`. When set, what the
   * correction hook saved for it (the person's own typing, nothing else) is
   * read first.
   */
  readonly repo?: string;
  /** Where the saved messages are. Tests pass a file. Omit it for this computer's own. */
  readonly saidFile?: string;
}

export interface MineReport {
  readonly available: boolean;
  readonly corrections: readonly Correction[];
  readonly searched: number;
  readonly note: string;
}

async function defaultRunMemex(args: readonly string[]): Promise<string> {
  const binary = await ensureMemex();
  const { stdout } = await exec(binary, args, { maxBuffer: 64 * 1024 * 1024 });
  return String(stdout);
}

/**
 * Whether a located session is one the caller asked for.
 *
 * Names from either side are accepted: the folder reader says `claude` and
 * `cursor`, and the harness ids are `claude-code` and `cursor-cli`. An empty
 * list means both tools. Any other name is not a store this reader opens.
 */
function sourceWanted(source: LocatedSession["source"], sources: readonly string[] | undefined): boolean {
  if (sources === undefined || sources.length === 0) return true;
  const names = source === "claude" ? ["claude", "claude-code"] : ["cursor", "cursor-cli"];
  return sources.some((s) => names.includes(s));
}

export async function memexAvailable(run = defaultRunMemex): Promise<boolean> {
  try {
    await run(["--version"]);
    return true;
  } catch {
    return false;
  }
}

export async function mineCorrections(opts: MineOptions): Promise<MineReport> {
  const look = locateSessions(opts.repoPath, opts.historyRoots);
  const wanted = look.sessions.filter((s) => sourceWanted(s.source, opts.sources));
  // What the hook saved at the moment each message was sent. Nothing in it
  // needs telling apart: it holds only what the person typed.
  const saved: readonly SaidLine[] =
    opts.saidFile !== undefined
      ? readSaid(opts.saidFile)
      : opts.repo !== undefined && opts.repo !== ""
        ? readSaid(saidPath(opts.repo, opts.historyRoots?.home))
        : [];
  const savedNote = saved.length === 0 ? "" : ` ${saved.length} message(s) saved by the correction hook were read too.`;

  if (wanted.length === 0 && saved.length === 0) {
    return {
      available: true,
      corrections: [],
      searched: 0,
      note: `No Claude Code or Cursor transcripts for this checkout. Looked in: ${look.lookedIn.join("; ")}.`,
    };
  }

  // A test injects the runner and can simulate a missing binary. Production
  // installs the pinned build instead of stopping. Without memex the old
  // sessions are skipped, and what the hook saved is still read.
  let sessions = wanted;
  let skipped = "";
  const run = opts.runMemex;
  const reader = run ?? defaultRunMemex;
  if (wanted.length > 0) {
    if (run !== undefined) {
      if (!(await memexAvailable(run))) {
        sessions = [];
        skipped =
          "memex is not installed, so past sessions were not read. Guardrails start from the " +
          "rule packs alone; install memex and re-run setup's guardrail phase to add the rest.";
      }
    } else {
      try {
        if (!(await memexAvailable(reader))) {
          sessions = [];
          skipped = `${wanted.length} session file(s) are on disk, and memex could not be installed to read them.`;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sessions = [];
        skipped = `${wanted.length} session file(s) are on disk, and memex could not be installed (${message}).`;
      }
    }
  }
  if (sessions.length === 0 && saved.length === 0) {
    return { available: false, corrections: [], searched: 0, note: skipped };
  }

  const threshold = opts.threshold ?? limit("mining_correction_threshold");
  const excluded = new Set(opts.excludeSessions ?? []);
  const seen = new Map<string, Correction>();
  let searched = 0;
  // Words already taken from the saved file, so the same message found again in
  // a session file is counted once.
  const heard = new Set<string>();

  saved.forEach((line, index) => {
    const { confidence, signals } = scoreCorrection(line.text);
    if (confidence < threshold) return;
    const clean = redact(line.text).trim();
    if (clean === "") return;
    heard.add(clean);
    const key = `said:${line.session}:${index}:${clean.slice(0, 40)}`;
    seen.set(key, {
      text: clean,
      source: line.agent === "" ? "hook" : line.agent,
      session: line.session,
      at: line.at === "" ? null : line.at,
      confidence: Math.round(confidence * 100) / 100,
      signals,
    });
  });

  for (const session of sessions) {
    if (excluded.has(session.session)) continue;
    searched++;
    // memex reads the session by id. The words that get scored come from the
    // transcript file, which is the same bytes the folder listing found. A
    // failure to launch memex for one id does not drop the others.
    try {
      await reader(["session", session.session, "--format", "json"]);
    } catch {
      // The file is still read below.
    }
    const turns = userTurnsFromTranscript(session.file, undefined, adapterFor(session.source));
    turns.forEach((text, index) => {
      const { confidence, signals } = scoreCorrection(text);
      if (confidence < threshold) return;
      const clean = redact(text).trim();
      if (clean === "" || heard.has(clean)) return;
      const key = `${session.session}:${index}:${clean.slice(0, 40)}`;
      const existing = seen.get(key);
      if (existing !== undefined && existing.confidence >= confidence) return;
      seen.set(key, {
        text: clean,
        source: session.source,
        session: session.session,
        at: null,
        confidence: Math.round(confidence * 100) / 100,
        signals,
      });
    });
  }

  const corrections = [...seen.values()].sort((a, b) => b.confidence - a.confidence);
  return {
    available: true,
    corrections,
    searched,
    note:
      (corrections.length === 0
        ? `No corrections in ${searched} Claude Code or Cursor session(s) for this checkout.`
        : `${corrections.length} correction(s) found across ${searched} session(s). Each is the user's ` +
          "own words, redacted of anything secret-shaped, and each is a rule they already wanted.") +
      savedNote +
      (skipped === "" ? "" : ` ${skipped}`),
  };
}

/** memex emits JSONL by default and a JSON array with --json-array. */
export function parseHits(out: string): readonly MemexHit[] {
  const trimmed = out.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed) as MemexHit[];
    } catch {
      return [];
    }
  }
  const hits: MemexHit[] = [];
  for (const line of trimmed.split("\n")) {
    const t = line.trim();
    if (t === "" || !t.startsWith("{")) continue;
    try {
      hits.push(JSON.parse(t) as MemexHit);
    } catch {
      // A progress line or a warning on stdout; the rest is still good.
    }
  }
  return hits;
}

/* --------------------------------------------------------------- clustering */

export interface CorrectionCluster {
  readonly theme: string;
  readonly corrections: readonly Correction[];
  readonly occurrences: number;
}

export const NOISE = new Set([
  "that", "this", "the", "and", "you", "your", "for", "with", "not", "dont", "don", "should",
  "would", "could", "have", "has", "was", "were", "are", "but", "its", "it", "all", "any",
  "use", "using", "used", "just", "like", "please", "can", "will", "did", "does", "about",
  "what", "when", "why", "how", "again", "actually", "instead", "always", "never", "stop",
]);

/**
 * Group corrections that are about the same thing.
 *
 * Shared significant words, because a correction repeated in different words
 * is still one rule — and the count is what decides whether it is worth a
 * guardrail. One correction is a preference; the same correction three times
 * is something the user should not have had to say three times.
 */
export function clusterCorrections(corrections: readonly Correction[]): readonly CorrectionCluster[] {
  const rawTerms = (c: Correction): string[] =>
    c.text
      .toLowerCase()
      // Issue and PR references are not content: they are unique per item, so
      // they cannot group anything, and they clutter a cluster's name.
      .replace(/\(#\d+\)|#\d+/g, " ")
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 3 && !NOISE.has(w));

  /**
   * A term common to most of the corpus distinguishes nothing.
   *
   * On a real repository this is what stops forty "fix: ..." commit subjects
   * collapsing into one cluster on the strength of the word "fix". Derived
   * from the corpus rather than kept as a hand-written list, because the
   * common words differ per repository — "fix" here, "migration" elsewhere —
   * and a list would always be the wrong one somewhere.
   */
  const frequency = new Map<string, number>();
  for (const c of corrections) {
    for (const w of new Set(rawTerms(c))) frequency.set(w, (frequency.get(w) ?? 0) + 1);
  }
  // Only where there is enough corpus for frequency to mean anything. Below
  // that, the commonest term in four corrections is often the very thing they
  // have in common — the signal, not the noise.
  const MIN_CORPUS = 15;
  const tooCommon = Math.ceil(corrections.length * 0.4);
  const distinguishing = (w: string): boolean =>
    corrections.length < MIN_CORPUS || (frequency.get(w) ?? 0) < tooCommon;

  const terms = (c: Correction): Set<string> => new Set(rawTerms(c).filter(distinguishing));

  /**
   * Matched against the cluster's *seed* terms, never against an accumulated
   * union.
   *
   * Growing the theme as items join is single-link clustering, and it drifts:
   * A shares two words with B, B shares two different words with C, and C
   * lands in A's cluster having nothing to do with it. On gh-aw's history that
   * pulled nine unrelated commits into one group. Holding the seed fixed keeps
   * a cluster about the thing it started as.
   */
  const clusters: { seed: Set<string>; items: Correction[] }[] = [];
  for (const c of corrections) {
    const t = terms(c);
    if (t.size === 0) continue;
    const match = clusters.find((cl) => {
      const shared = [...t].filter((w) => cl.seed.has(w)).length;
      // Two shared distinguishing terms, or one when there is only one to
      // share — "no any" and "stop using any" are the same rule.
      return shared >= 2 || (Math.min(t.size, cl.seed.size) <= 2 && shared >= 1);
    });
    if (match === undefined) clusters.push({ seed: t, items: [c] });
    else match.items.push(c);
  }

  return clusters
    .map((cl) => ({
      // The most confident correction's own words name the cluster: a theme
      // built from keywords reads like a tag cloud and tells nobody anything.
      theme: cl.items[0]!.text.slice(0, 120),
      corrections: cl.items,
      occurrences: cl.items.length,
    }))
    .sort((a, b) => b.occurrences - a.occurrences || b.corrections[0]!.confidence - a.corrections[0]!.confidence);
}

/* ------------------------------------------------------- proposed guardrails */

/** Normalized form for deciding whether two proposals are the same thing. */
export function classKey(problemClass: string): string {
  return problemClass
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    // The same filter the clusterer uses, so the two agree on what counts as
    // the same problem: "must use apiClient for network calls" and "network
    // calls must use apiClient" differ only by the word "for".
    .filter((w) => w.length > 3 && !NOISE.has(w))
    .sort()
    .join(" ");
}

/** What kind of fix a correction is asking for; a hint for whoever builds the guardrail. */
export type ProposedFix = "api_change" | "static_rule" | "verification" | "context";

/**
 * What kind of fix a correction is asking for.
 *
 * The order matters: it mirrors hardening's own ordered check, where the
 * strongest available fix wins. A correction about a shape the code could
 * forbid wants an API change; one about a pattern a linter could catch wants a
 * rule; one about behaviour wants a verification scenario; and only what none
 * of those can hold becomes a rule in words.
 */
export function proposedFix(text: string): ProposedFix {
  const t = text.toLowerCase();
  if (/\b(type|types|interface|signature|argument|parameter|return|enum|schema)\b/.test(t)) {
    return "api_change";
  }
  if (/\b(import|lint|format|naming|convention|unused|any|console\.log|style|pattern)\b/.test(t)) {
    return "static_rule";
  }
  if (/\b(test|tests|screenshot|click|render|flow|behaviou?r|broke|regression|works)\b/.test(t)) {
    return "verification";
  }
  // A standing prohibition or obligation is a rule, not a preference. Checked
  // last so a sentence that already names a type, a lint, or a behaviour
  // keeps that stronger fix.
  if (/\b(?:do not|don['’]t|dont|never|must|always|forbidden|prohibit|shall not)\b/.test(t)) {
    return "static_rule";
  }
  return "context";
}

/** The kind of guardrail a fix points at. Only a hint: whoever builds the guardrail may choose another. */
export const KIND_FOR_FIX: Readonly<Record<ProposedFix, GuardrailKind>> = {
  static_rule: "static",
  verification: "runtime",
  api_change: "prose",
  context: "prose",
};

/**
 * A short title for a proposal.
 *
 * Markdown and wrapping quotes come off. The title is the first sentence,
 * cut at 72 characters, so a person can scan it.
 *
 * quote: the source sentence.
 */
export function practiceTitle(quote: string): string {
  const words = quote
    .replace(/[*_`>#]/g, "")
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // A dot inside a name such as AGENTS.md is not the end of the sentence.
  const sentence = (words.split(/(?<=[.!?])\s+/)[0] ?? words).trim().replace(/[.!?]+$/, "");
  const short = sentence.length > 72 ? `${sentence.slice(0, 71).trimEnd()}…` : sentence;
  if (short === "") return "Untitled practice";
  return short.charAt(0).toUpperCase() + short.slice(1);
}

/** How many places a proposal says it came from. */
const MAX_PLACES = 3;

/** A guardrail id a person can read: the title's words and a short stamp of the problem, so the same problem gets the same id. */
export function proposalId(title: string, key: string): string {
  const words = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  const stamp = createHash("sha1").update(key).digest("hex").slice(0, 6);
  return `${words === "" ? "idea" : words}-${stamp}`;
}

/**
 * Turn clustered corrections into proposed guardrails: ideas waiting for a
 * person to accept them, which hardening builds and proves once they do.
 *
 * What is written is the rule and where it came from (a day, a kind of
 * session), never what the person typed to their agent.
 */
export function proposalsFrom(clusters: readonly CorrectionCluster[]): readonly Guardrail[] {
  return clusters.map((cl) => {
    const times = cl.corrections.map((c) => c.at).filter((a): a is string => a !== null).sort();
    const enforced = cl.corrections.map((c) => c.enforcement).filter((e) => e !== undefined);
    const sameEnforcement = enforced.length === cl.corrections.length && enforced.every((e) => e === enforced[0]);
    const fix = sameEnforcement ? enforced[0]! : proposedFix(cl.corrections.map((c) => c.text).join(" "));
    const factorySide = correctionTarget(cl.corrections.map((c) => c.text).join(" ")).target === "factory";
    const title = practiceTitle(cl.theme);
    const places = [...new Set(cl.corrections.map((c) => originFromTime(c.at)))].slice(0, MAX_PLACES);
    const span = times[0] === undefined ? "" : times[0].slice(0, 10) === times[times.length - 1]?.slice(0, 10) ? ` on ${times[0].slice(0, 10)}` : ` between ${times[0].slice(0, 10)} and ${times[times.length - 1]?.slice(0, 10)}`;
    return {
      id: proposalId(title, classKey(cl.theme)),
      kind: KIND_FOR_FIX[fix],
      title,
      rule: ruleFromText(cl.theme) ?? title,
      why:
        `People corrected an agent about this ${cl.occurrences} time${cl.occurrences === 1 ? "" : "s"}${span} (${places.join("; ")}).` +
        (factorySide ? " It may be about the factory itself rather than this repository." : ""),
      origin: "mining" as const,
      status: "proposed" as const,
    };
  });
}
