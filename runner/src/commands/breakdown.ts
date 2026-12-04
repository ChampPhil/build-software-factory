/**
 * The two breakdowns every factory pull request carries, and the one standard
 * they are held to.
 *
 * `technical.md` and `conceptual.md` are the only prose most people read
 * about a change. Whoever writes them (the briefer, or the builder, hardener
 * or setup agent when there is no briefing) writes for the same reader: someone
 * who barely knows the codebase and wants to understand the change from the
 * ground up after one read. `BREAKDOWN_GUIDE` says how, `bsf report guide`
 * prints it for the role about to write, and `breakdownProblems` checks what
 * can be checked by fixed rules: that the parts are there, in the order that
 * builds understanding, long enough, about every file, and in short sentences.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";

/** Files a breakdown need not explain: lockfiles, generated output and pictures. */
export const NOISE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum)$|\.(snap|lock|map)$|(^|\/)\.factory\/verification\/|\.(png|jpe?g|gif|webp|mp4|webm|ico|woff2?)$/i;
/** Wording that means the text was not finished. */
export const UNFINISHED = /\b(TODO|TBD|FIXME|lorem ipsum|to be written|coming soon)\b/i;

/** How many words a piece of text has. */
export const words = (text: string): number => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []).length;

/**
 * How long the technical breakdown must be, in words, for a change of this size.
 *
 * @param files - how many files the change touches that matter
 * @returns a floor that grows with the change and stops growing at 12 files, so a large change
 *   is not asked for a book and a one-line change is still explained properly
 */
export function technicalFloor(files: number): number {
  return 400 + 120 * Math.min(Math.max(files, 1), 12);
}

/** The shortest the conceptual breakdown may be, in words. */
export const CONCEPTUAL_FLOOR = 400;

/** The conceptual breakdown's sections, in the order that builds understanding. */
export const CONCEPTUAL_SECTIONS = [
  "The problem",
  "The idea",
  "How it works, step by step",
  "What we chose not to do",
  "What to watch for",
] as const;

/** The technical breakdown opens and closes with these; one section per changed file goes between. */
export const TECHNICAL_FIRST = "Start here";
export const TECHNICAL_LAST = "What was not tested";

/** The longest a sentence may run, and the longest the average may be, in words. */
export const SENTENCE_MAX = 32;
export const SENTENCE_AVERAGE_MAX = 20;

/**
 * The standard, as the writing role reads it. One text for every role, so a
 * PR without a briefing reads as well as one with.
 */
export const BREAKDOWN_GUIDE = `# How to write technical.md and conceptual.md

These two files are the only thing most people will read about this change.
Write them for one reader: a smart person who has never opened this codebase.
They will read each file once, top to bottom. When they finish, they should
think "now I really get it". Everything below serves that.

## How to write, in both files

- Build from the ground up. Explain a thing before you use it. Never name a
  part of the system before saying, in plain words, what that part is for.
- Short sentences. One idea per sentence. Most sentences under 20 words, none
  over ${SENTENCE_MAX}. A sentence with "which", "while" and "so that" is three.
- Plain words. Say "the page that lists invoices", not "the InvoiceIndex
  route". When the code name matters, give the plain words first, then the
  name: "the page that lists invoices (\`app/invoices/page.tsx\`)".
- Explain every term the first time it appears. If a newcomer would stop and
  ask "what is that?", answer it in the same sentence or the next.
- Use a concrete example. Follow one real thing through the change: one
  request, one click, one record, one file. Abstract rules come after it.
- Say why, not just what. Every change exists for a reason; give it.
- Use the real names from the code. Never invent a name or a behaviour you did
  not see in the diff, the code or a picture.
- No filler. No "this PR", "robust", "seamless", "leverage", "various".

## conceptual.md: what the change means

Use exactly these sections, in this order, as \`##\` headings. Do not name
code, files or functions in the first two; plain words only.

1. **${CONCEPTUAL_SECTIONS[0]}** — what was wrong or missing, told from the
   point of view of the person using the product or the factory. What did
   they see? Why did it matter? Start with a real example.
2. **${CONCEPTUAL_SECTIONS[1]}** — the solution as one simple mental picture,
   before any code. An analogy helps when it is accurate. After this section
   the reader should be able to guess roughly what the code does.
3. **${CONCEPTUAL_SECTIONS[2]}** — walk the example from section 1 through the
   new behaviour, one step at a time. Number the steps. Now you may name the
   parts, each with its plain meaning first.
4. **${CONCEPTUAL_SECTIONS[3]}** — the other ways this could have been done,
   and why this way won. What was left out on purpose.
5. **${CONCEPTUAL_SECTIONS[4]}** — what this change commits the codebase to,
   what could go wrong later, and what a future change must keep true.

## technical.md: how the change works

1. **${TECHNICAL_FIRST}** (\`##\`) — a plain map of the parts involved before
   any detail: each part, what it is for, and how they connect. Say where a
   request or a run enters, and where it ends. A reader who stops here should
   still know which file to open for what.
2. **One section per file** the change touches (lockfiles and generated files
   aside), with the file's path as its \`##\` heading. For each: what the file
   is for in one sentence, what it did before, what it does now, and why. Name
   the functions, components, routes, fields and queries involved. Say what
   calls the new code and what the new code calls. Explain each line or branch
   a newcomer would not understand on sight. Order the files the way the data
   flows, not alphabetically.
3. Then what cuts across files: the order things happen in, error and empty
   states, data that is added, changed or removed, and anything that depends
   on a setting or an environment variable.
4. **${TECHNICAL_LAST}** (\`##\`) — what no test covers, and what the checks
   did and did not exercise.

## Before you finish

Run \`bsf report breakdown-check --dir <your report directory>\` and fix what
it lists. It checks the sections, the length, that every changed file is
explained, and the sentence lengths. It cannot check that a newcomer would
understand you: read your text once as that newcomer and fix every place you
would have stopped.
`;

/** One heading line's text, without the hashes. */
function headings(text: string, level: number): string[] {
  const hashes = "#".repeat(level);
  return text
    .split("\n")
    .filter((l) => l.startsWith(`${hashes} `))
    .map((l) => l.slice(level + 1).trim());
}

/** Normalised heading text for matching: lowercase, no trailing punctuation, no bold. */
const norm = (h: string): string => h.replace(/[*_`]/g, "").replace(/[.:\s]+$/, "").trim().toLowerCase();

/**
 * The prose of a markdown text as blocks: paragraphs and list items, with
 * code blocks, tables and headings removed. A wrapped line stays in its block.
 */
function proseBlocks(text: string): string[] {
  const lines = text.replace(/```[\s\S]*?```/g, "\n").split("\n");
  const blocks: string[][] = [[]];
  for (const line of lines) {
    if (line.trim() === "" || /^\s*(#|\||<)/.test(line)) {
      blocks.push([]);
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item !== null) blocks.push([item[2] ?? ""]);
    else blocks[blocks.length - 1]?.push(line.trim());
  }
  return blocks.map((b) => b.join(" ")).filter((b) => b.trim() !== "");
}

/** The sentences of a text's prose. A list item or a paragraph ends a sentence too. */
export function sentences(text: string): string[] {
  return proseBlocks(text)
    .map((b) => b.replace(/`[^`]*`/g, "code").replace(/\s+/g, " "))
    .flatMap((block) => block.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/))
    .map((s) => s.trim())
    .filter((s) => words(s) > 0);
}

/** What makes the text hard to read once: over-long sentences, or too long on average. */
function readability(name: string, text: string): string[] {
  const all = sentences(text);
  if (all.length === 0) return [];
  const out: string[] = [];
  const long = all.filter((s) => words(s) > SENTENCE_MAX);
  if (long.length > 0) {
    out.push(
      `the ${name} breakdown has ${long.length} sentence(s) over ${SENTENCE_MAX} words; split each into short sentences with one idea each: ` +
        long.slice(0, 3).map((s) => `"${s.split(" ").slice(0, 8).join(" ")}…"`).join("; "),
    );
  }
  const average = all.reduce((n, s) => n + words(s), 0) / all.length;
  if (average > SENTENCE_AVERAGE_MAX) {
    out.push(`the ${name} breakdown averages ${Math.round(average)} words a sentence; keep it under ${SENTENCE_AVERAGE_MAX} so it reads once`);
  }
  return out;
}

/** The text of one `##` section, up to the next `##` heading. */
function section(text: string, heading: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.startsWith("## ") && norm(l.slice(3)) === norm(heading));
  if (start < 0) return "";
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/**
 * Check the two breakdowns against the standard.
 *
 * Every message is an instruction to the writer, because the same list is what
 * it sees when it runs the check, and what a reviewer sees on the PR if it
 * finished anyway.
 *
 * @param technical - technical.md's text, or null when it was not written
 * @param conceptual - conceptual.md's text, or null when it was not written
 * @param changed - the files the change touches, or null when they are not known here
 * @returns what is missing or hard to read, empty when both meet the standard
 */
export function breakdownProblems(technical: string | null, conceptual: string | null, changed: readonly string[] | null): string[] {
  const out: string[] = [];
  const meaningful = (changed ?? []).filter((p) => !NOISE.test(p));

  if (technical === null || technical.trim() === "") out.push("the technical breakdown is missing: write it as `technical` in report.json");
  else {
    const have = words(technical);
    const need = technicalFloor(meaningful.length);
    if (have < need) out.push(`the technical breakdown is ${have} words; a change touching ${Math.max(meaningful.length, 1)} file(s) needs at least ${need}. Go through it file by file and say what each change does and why`);
    const h2 = headings(technical, 2).map(norm);
    if (h2[0] !== norm(TECHNICAL_FIRST)) out.push(`the technical breakdown must open with a "## ${TECHNICAL_FIRST}" section: a plain map of the parts involved before any detail`);
    if (h2[h2.length - 1] !== norm(TECHNICAL_LAST)) out.push(`the technical breakdown must end with a "## ${TECHNICAL_LAST}" section`);
    const unnamed = meaningful.filter((p) => !technical.includes(p) && !technical.includes(p.split("/").pop() ?? p));
    if (unnamed.length > 0) out.push(`the technical breakdown never mentions ${unnamed.slice(0, 10).map((p) => `\`${p}\``).join(", ")}${unnamed.length > 10 ? ` and ${unnamed.length - 10} more` : ""}; every file the change touches needs its own explanation`);
    if (UNFINISHED.test(technical)) out.push("the technical breakdown contains unfinished text (TODO, TBD or similar)");
    out.push(...readability("technical", technical));
  }

  if (conceptual === null || conceptual.trim() === "") out.push("the conceptual breakdown is missing: write it as `conceptual` in report.json");
  else {
    if (words(conceptual) < CONCEPTUAL_FLOOR) out.push(`the conceptual breakdown is ${words(conceptual)} words; it needs at least ${CONCEPTUAL_FLOOR}: what the change means, why it is shaped this way, what was decided against, and what a reader must know to follow it`);
    const h2 = headings(conceptual, 2).map(norm);
    const wanted = CONCEPTUAL_SECTIONS.map(norm);
    const present = wanted.filter((w) => h2.includes(w));
    const inOrder = present.every((w, i) => i === 0 || h2.indexOf(w) > h2.indexOf(present[i - 1] ?? ""));
    if (present.length < wanted.length || !inOrder) {
      out.push(`the conceptual breakdown needs these ## sections, in this order: ${CONCEPTUAL_SECTIONS.map((s) => `"${s}"`).join(", ")}${present.length < wanted.length ? ` (missing: ${CONCEPTUAL_SECTIONS.filter((s) => !h2.includes(norm(s))).join(", ")})` : " (they are out of order)"}`);
    }
    for (const plain of CONCEPTUAL_SECTIONS.slice(0, 2)) {
      if (/`[^`]+`/.test(section(conceptual, plain))) out.push(`"${plain}" in the conceptual breakdown names code; say it in plain words and save the names for "${CONCEPTUAL_SECTIONS[2]}"`);
    }
    if (UNFINISHED.test(conceptual)) out.push("the conceptual breakdown contains unfinished text (TODO, TBD or similar)");
    out.push(...readability("conceptual", conceptual));
  }
  return out;
}

/**
 * Check the breakdowns a role wrote, from the paths its report.json names.
 *
 * @param dir - the role's report directory, holding report.json
 * @param changed - the files the change touches, or null when not known
 * @returns the problems; one saying so when there is no report to read
 */
export function checkBreakdownDir(dir: string, changed: readonly string[] | null): string[] {
  const file = join(dir, "report.json");
  if (!existsSync(file)) return ["there is no report.json yet"];
  let report: { technical?: unknown; conceptual?: unknown };
  try {
    report = JSON.parse(readFileSync(file, "utf8")) as { technical?: unknown; conceptual?: unknown };
  } catch (e) {
    return [`report.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}`];
  }
  const read = (rel: unknown): string | null => {
    if (typeof rel !== "string" || rel === "") return null;
    const p = normalize(join(dir, rel));
    return p.startsWith(normalize(dir)) && existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  return breakdownProblems(read(report.technical), read(report.conceptual), changed);
}

/**
 * The files the checkout's HEAD changes against a base, from git.
 *
 * @param base - the ref to compare with; when null, the merge base with the remote's default branch
 * @returns the paths, or null when git cannot say (no history, no remote)
 */
export function changedSince(base: string | null): string[] | null {
  const git = (...a: string[]): string => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const from = base ?? git("merge-base", "HEAD", "origin/HEAD");
    return git("diff", "--name-only", `${from}...HEAD`).split("\n").filter((l) => l !== "");
  } catch {
    return null;
  }
}

/** How many times a writer whose breakdowns fall short is run again with the check's output. */
export const BREAKDOWN_RETRIES = 3;

/** The prefix a stored briefing's shortfall notes carry. */
export const BRIEF_SHORT = "the briefing is incomplete: ";

/**
 * Whether a stored briefing should be written again, and what to tell the writer.
 *
 * @param stored - the briefing's stored report, or null when none was stored
 * @param attempt - the attempt the caller just ran
 * @returns `short` when that attempt's briefing fell short and retries remain; `feedback`
 *   is the check's own list, which the next attempt is given as its instructions
 */
export function briefShortfall(
  stored: { readonly attempt: number; readonly degraded?: readonly string[] } | null,
  attempt: number,
): { readonly short: boolean; readonly feedback: string; readonly why: string } {
  if (stored === null) return { short: false, feedback: "", why: "no briefing was stored, so there is nothing to write again" };
  if (stored.attempt !== attempt) return { short: false, feedback: "", why: `the stored briefing is attempt ${stored.attempt}, not ${attempt}` };
  const lacks = (stored.degraded ?? []).filter((d) => d.startsWith(BRIEF_SHORT)).map((d) => d.slice(BRIEF_SHORT.length));
  if (lacks.length === 0) return { short: false, feedback: "", why: `attempt ${attempt} meets the standard` };
  const retry = attempt - 1;
  if (retry >= BREAKDOWN_RETRIES) {
    return { short: false, feedback: "", why: `attempt ${attempt} still falls short after ${BREAKDOWN_RETRIES} retries; what it lacks stays on the PR` };
  }
  return {
    short: true,
    feedback: lacks.map((l) => `- ${l}`).join("\n"),
    why: `attempt ${attempt} falls short in ${lacks.length} way(s); retry ${retry + 1} of ${BREAKDOWN_RETRIES} is given the list`,
  };
}
