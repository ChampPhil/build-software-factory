import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `bsf setup research-check` — has the sandbox builder read the research?
 *
 * Before the sandbox is booted, a researcher writes `.factory/sandbox/research.md`
 * (what the product is, how it is started and checked, what it needs from
 * outside, what takes time, where the journeys live, what could not be found).
 * The builder then writes `from_research` in the sandbox record: one line for
 * each finding, saying whether it followed the finding or differs and why.
 *
 * This only reads two files. It never runs anything and prints no value from
 * either file. It does not judge whether the research is right; it checks that
 * the research exists, is complete in shape, and was answered line by line.
 */

/** The seven headings, in order. The researcher's role file uses the same words. */
export const RESEARCH_SECTIONS: readonly string[] = [
  "What the product is",
  "How it is started today",
  "How it is checked today",
  "What it needs from outside",
  "What takes time or depends on chance",
  "Where each main journey really lives",
  "What it could not find",
];

/** Sections whose findings the builder must answer (2 to 5). */
const ANSWERED = [2, 3, 4, 5];

/** The three verdicts a section 3 item can carry. */
const VERDICT = /^\s*(?:[-*]\s*)?verdict\s*:\s*(adopt|repair|build new)\b\s*(.*)$/i;

/** One finding the builder has to answer. */
export interface Finding {
  readonly section: number;
  readonly text: string;
}

/** One part of research.md, between two headings. */
interface Section {
  readonly number: number;
  readonly body: readonly string[];
}

/**
 * Cut research.md into its seven sections.
 *
 * text: the file.
 * Returns the sections found by number, and the numbers that were missing.
 */
export function readSections(text: string): { found: Map<number, Section>; missing: number[] } {
  const found = new Map<number, Section>();
  let current: { number: number; body: string[] } | null = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const heading = /^##\s+(\d+)\.\s*(.*)$/.exec(line);
    if (heading !== null) {
      const number = Number(heading[1]);
      current = number >= 1 && number <= RESEARCH_SECTIONS.length && !found.has(number) ? { number, body: [] } : null;
      if (current !== null) found.set(number, current);
      continue;
    }
    if (/^#{1,2}\s/.test(line)) {
      current = null;
      continue;
    }
    if (current !== null) current.body.push(line);
  }
  const missing: number[] = [];
  for (let n = 1; n <= RESEARCH_SECTIONS.length; n += 1) if (!found.has(n)) missing.push(n);
  return { found, missing };
}

/** A bullet or numbered item starts a finding; lines under it belong to it. */
const ITEM = /^(?:[-*]|\d+[.)])\s+(.*)$/;

/**
 * The findings of one section: its top-level list items, each with its verdict.
 *
 * section: the section.
 * Returns each item's first line, and the verdict found anywhere in the item.
 */
export function findingsOf(section: Section): { text: string; verdict: string | null }[] {
  const out: { text: string; verdict: string | null; lines: string[] }[] = [];
  for (const line of section.body) {
    const item = ITEM.exec(line);
    // An item whose whole text is a verdict is a line of the item above it.
    if (item !== null && !VERDICT.test(line) && !/^\s/.test(line)) {
      out.push({ text: item[1]!.trim(), verdict: null, lines: [] });
      continue;
    }
    const last = out[out.length - 1];
    if (last === undefined) continue;
    last.lines.push(line);
    const v = VERDICT.exec(line);
    if (v !== null && last.verdict === null) last.verdict = v[1]!.toLowerCase();
  }
  for (const o of out) {
    const inline = /\bverdict\s*:\s*(adopt|repair|build new)\b/i.exec(o.text);
    if (o.verdict === null && inline !== null) o.verdict = inline[1]!.toLowerCase();
  }
  return out.map(({ text, verdict }) => ({ text, verdict }));
}

/** Lower-case words only, so punctuation and quoting do not decide a match. */
function squash(text: string): string {
  return text.toLowerCase().replace(/[`*_"'()[\]]/g, "").replace(/\s+/g, " ").trim();
}

/** Whether a from_research line answers a finding: one holds the other's words. */
function answers(finding: string, line: string): boolean {
  const a = squash(finding.replace(/\bverdict\s*:.*$/i, ""));
  const b = squash(line);
  if (a === "" || b === "") return false;
  return b.includes(a) || a.includes(b);
}

/** What `checkResearch` reports. */
export interface ResearchCheck {
  readonly problems: readonly string[];
}

/**
 * Check the research file against the sandbox record.
 *
 * research: the research file's path.
 * manifest: the sandbox record's path.
 * Returns plain sentences, one per thing to fix; none when it is all in order.
 */
export function checkResearch(research: string, manifest: string): ResearchCheck {
  if (!existsSync(research)) {
    return {
      problems: [
        "There is no research file, so the sandbox would be built without anyone first finding out how the product already runs. " +
          "Start the research agent, wait for it to write the file, then build the sandbox from it.",
      ],
    };
  }
  const problems: string[] = [];
  const { found, missing } = readSections(readFileSync(research, "utf8"));
  for (const n of missing) problems.push(`The research file has no section "## ${n}. ${RESEARCH_SECTIONS[n - 1]}". Add it, even if all it says is what was not found.`);
  for (const [n, section] of found) {
    if (section.body.every((l) => l.trim() === "")) {
      problems.push(`Section ${n} of the research file ("${RESEARCH_SECTIONS[n - 1]}") is empty. Say what was found, or that nothing was found and what was tried.`);
    }
  }
  const section3 = found.get(3);
  if (section3 !== undefined) {
    for (const f of findingsOf(section3)) {
      if (f.verdict === null) {
        problems.push(`In section 3, "${f.text}" has no verdict. Add a line "verdict: adopt", "verdict: repair" or "verdict: build new", with the reason.`);
      }
    }
  }
  const findings: Finding[] = [];
  for (const n of ANSWERED) {
    const section = found.get(n);
    if (section === undefined) continue;
    for (const f of findingsOf(section)) findings.push({ section: n, text: f.text });
  }
  let lines: readonly { finding: string; status: string; why: string }[] = [];
  let unreadable = false;
  if (!existsSync(manifest)) {
    unreadable = true;
    problems.push("There is no sandbox record to compare with the research, so no finding was answered.");
  } else {
    try {
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { from_research?: unknown };
      if (Array.isArray(parsed.from_research)) lines = parsed.from_research as typeof lines;
    } catch {
      unreadable = true;
      problems.push("The sandbox record cannot be read, so no finding was answered.");
    }
  }
  if (!unreadable) {
    for (const [i, l] of lines.entries()) {
      if (typeof l?.finding !== "string" || l.finding.trim() === "" || (l.status !== "followed" && l.status !== "differs") || typeof l.why !== "string" || l.why.trim() === "") {
        problems.push(`Line ${i + 1} of "from_research" in the sandbox record needs a finding, a status of "followed" or "differs", and a reason in "why".`);
      }
    }
    for (const f of findings) {
      if (!lines.some((l) => typeof l?.finding === "string" && answers(f.text, l.finding))) {
        problems.push(
          `The finding "${f.text}" (section ${f.section}) has no line in "from_research" in the sandbox record. ` +
            `Add one saying whether you followed it or differ from it, and why.`,
        );
      }
    }
  }
  return { problems };
}

/**
 * Run the check for a checkout and print what to fix.
 *
 * root: the checkout.
 * paths: other files to read, for the cloud flow, where the saved copy is not in the checkout.
 * Returns 0 when all is in order, 1 when something must be fixed.
 */
export function runResearchCheck(root: string, paths: { research?: string; manifest?: string } = {}): number {
  const research = paths.research ?? join(root, ".factory/sandbox/research.md");
  const manifest = paths.manifest ?? join(root, ".factory/sandbox/manifest.json");
  const { problems } = checkResearch(research, manifest);
  if (problems.length === 0) {
    process.stdout.write("The research is complete and every finding is answered in the sandbox record.\n");
    return 0;
  }
  process.stderr.write(`The research is not ready to build on:\n${problems.map((p) => `- ${p}`).join("\n")}\n`);
  return 1;
}
