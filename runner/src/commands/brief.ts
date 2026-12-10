import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, workItemPath } from "../lib/store.js";
import { readStoredReport, specMarkdown, type Block, type PrReport } from "./pr-report.js";
import { fromIndex, mergeManifests, resolveRef, type EvidenceManifest } from "../lib/evidence-manifest.js";
import { breakdownProblems, words } from "./breakdown.js";
import { ifBroken } from "../lib/factory-fault.js";
export { CONCEPTUAL_FLOOR, technicalFloor } from "./breakdown.js";

/**
 * The briefer's package: what a reviewer reads before they open the diff.
 *
 * A builder and a verifier each write what they did and what they saw, in
 * their own words, for their own purposes. Laid end to end that is a log, not
 * an explanation. The briefer is a third agent whose only job is the reader:
 * it is handed the whole change, the spec, and everything the other two
 * produced, and writes the one account a person needs, as if it were the
 * only thing they would ever read.
 *
 * This file is the factory's side of that. It does two things the agent
 * cannot be trusted to do for itself:
 *
 * - `writeBriefContext` lays out what the briefer reads (the diff, the spec,
 *   the other roles' reports and every picture they took) in one directory,
 *   so the agent needs no credentials and no network;
 * - `briefProblems` checks what the briefer wrote against the change, with
 *   fixed rules: every changed file is accounted for, every acceptance check
 *   is addressed, the diagrams are real diagrams, the gallery uses real
 *   evidence, and the breakdowns are as long as the change deserves. The
 *   agent runs it before it finishes; the store step runs it again and says
 *   on the PR what is still thin.
 */

/** One picture or probe the briefer may show, and where to find it. */
export interface EvidenceEntry {
  /** How a report block names it: `@verifier/home.png`. */
  readonly ref: string;
  readonly role: string;
  /** The caption the role gave it. */
  readonly caption: string;
  /** Where the file is, inside the context directory, when it could be fetched. */
  readonly path: string | null;
  readonly kind: "image" | "video" | "text";
}

/** What the checks need to know about the change. */
export interface BriefFacts {
  /** Paths the pull request changed. */
  readonly changed: readonly string[];
  /** The spec's acceptance checks, as written. */
  readonly acceptance: readonly string[];
  /** The evidence refs the briefer may use. */
  readonly evidence: readonly EvidenceEntry[];
  /** What the roles recorded about each artifact; a briefer cites an artifact by its id, as `@role/id`. */
  readonly manifest?: EvidenceManifest;
  /** The change alters what a person sees in a browser. */
  readonly ui: boolean;
  /** Guardrail checks the verifier called "not affected" and a second reader doubted (or could not check): each needs a key thing to focus on. */
  readonly doubted?: readonly string[];
}

const IMAGE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const VIDEO = new Set([".mp4", ".webm", ".mov"]);
/** The first word of a Mermaid diagram, which is how a real one is told from prose in a fence. */
const DIAGRAM_KINDS = /^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|mindmap|timeline|gitGraph|C4Context|C4Container|quadrantChart|requirementDiagram|sankey-beta|xychart-beta|block-beta)\b/;
/** Files that change with every build and say nothing about the change. */
/** The fewest and most diagrams a briefing carries. */
export const DIAGRAMS_MIN = 0;
export const DIAGRAMS_MAX = 7;

/** The significant words of a sentence, for the rough "was this addressed" test. */
function keywords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z0-9][a-z0-9_-]{4,}/g) ?? []).filter((w) => !["should", "which", "there", "their", "about", "shows", "after", "before", "where", "being"].includes(w)))];
}

/**
 * Check a briefing against the change it explains.
 *
 * Every message is written as an instruction to the briefer, because the
 * same list is what it sees when it runs the check before finishing, and
 * what a reviewer sees on the PR if it finished anyway.
 *
 * @param report - the briefer's report.json
 * @param read - reads a file the briefer wrote, by the path in its report; null when it does not exist
 * @param facts - what the change is, from the pull request and the spec
 * @returns what is missing or thin, empty when the briefing is complete
 */
export function briefProblems(report: PrReport, read: (rel: string) => string | null, facts: BriefFacts): string[] {
  const out: string[] = [];
  const technical = report.technical === undefined ? null : read(report.technical);
  const conceptual = report.conceptual === undefined ? null : read(report.conceptual);

  out.push(...breakdownProblems(technical, conceptual, facts.changed));

  const focusText = (report.focus ?? []).map((f) => `${f.title} ${f.detail}`).join("\n").toLowerCase();
  const unfocused = (facts.doubted ?? []).filter((c) => !focusText.includes(c.toLowerCase()));
  if (unfocused.length > 0) {
    out.push(`a second reader doubted the verifier's "not affected" answer for ${unfocused.map((c) => `"${c}"`).join("; ")}. Add a key thing to focus on for each, naming the check exactly as written here and saying what a person should look at`);
  }

  const prose = `${technical ?? ""}\n${conceptual ?? ""}\n${report.summary.join("\n")}\n${(report.focus ?? []).map((f) => `${f.title} ${f.detail}`).join("\n")}`.toLowerCase();
  const unaddressed = facts.acceptance.filter((a) => {
    const ks = keywords(a);
    if (ks.length === 0) return false;
    return ks.filter((k) => prose.includes(k)).length / ks.length < 0.4;
  });
  if (unaddressed.length > 0) {
    out.push(`these acceptance checks are not addressed anywhere in the briefing: ${unaddressed.slice(0, 6).map((a) => `"${a.slice(0, 90)}"`).join("; ")}. Say whether each holds and what showed it`);
  }

  const diagrams = report.blocks.filter((b): b is Extract<Block, { type: "diagram" }> => b.type === "diagram");
  if (diagrams.length < DIAGRAMS_MIN) out.push(`there are ${diagrams.length} diagram(s); a briefing carries ${DIAGRAMS_MIN} to ${DIAGRAMS_MAX} (what the system looked like, what changed, and how a request now flows through it are the usual three)`);
  if (diagrams.length > DIAGRAMS_MAX) out.push(`there are ${diagrams.length} diagrams; keep the ${DIAGRAMS_MAX} that explain the most`);
  const titles = new Set<string>();
  for (const d of diagrams) {
    const first = d.mermaid.split("\n").map((l) => l.trim()).find((l) => l !== "" && !l.startsWith("%%") && !l.startsWith("---"));
    if (d.mermaid.includes("```")) out.push(`diagram "${d.title}" contains a code fence; give only the Mermaid source`);
    else if (first === undefined || !DIAGRAM_KINDS.test(first) || d.mermaid.split("\n").filter((l) => l.trim() !== "").length < 3) {
      out.push(`diagram "${d.title}" is not valid Mermaid: it must start with a diagram type (flowchart, sequenceDiagram, classDiagram, stateDiagram-v2, erDiagram...) and have at least two more lines`);
    }
    if (titles.has(d.title)) out.push(`two diagrams are titled "${d.title}"; each needs its own title saying what it shows`);
    titles.add(d.title);
  }

  const known = new Map(facts.evidence.map((e) => [e.ref, e]));
  const files = report.blocks.filter((b): b is Extract<Block, { type: "file" }> => b.type === "file");
  const shown = files.filter((f) => IMAGE.has(extname(f.file).toLowerCase()) || VIDEO.has(extname(f.file).toLowerCase()));
  if (shown.length === 0 && facts.evidence.some((e) => e.kind !== "text")) out.push("the verifier and builder took pictures, and none is in the gallery; pick the ones a reader needs, in the order they should look at them");
  for (const f of files) {
    if (f.file.startsWith("@") && !known.has(f.file) && (facts.manifest === undefined || resolveRef(facts.manifest, f.file) === null)) {
      out.push(`the gallery uses ${f.file}, which is not one of the pictures the other roles took (see evidence/manifest.json: cite an artifact by its id, as @role/id)`);
    }
    if (f.caption.trim().length < 40) out.push(`the caption for ${f.file} is too short to tell a reader what to look at: say what the picture shows and what to notice in it`);
  }
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.file)) out.push(`${f.file} is in the gallery twice`);
    seen.add(f.file);
  }

  for (const d of report.documents ?? []) {
    const text = read(d.file);
    if (text === null) out.push(`the document "${d.title}" (${d.file}) was not written`);
    else if (words(text) < 150) out.push(`the document "${d.title}" is ${words(text)} words; a document is attached because it has something to say, at least 150 words of it`);
  }
  if (report.summary.join(" ").trim() === "") out.push("the summary is empty");
  return out;
}

/** Read a file the briefer wrote, refusing any path that leaves its directory. */
function readInside(dir: string): (rel: string) => string | null {
  return (rel) => {
    const p = normalize(join(dir, rel));
    if (!p.startsWith(normalize(dir)) || !existsSync(p)) return null;
    return readFileSync(p, "utf8");
  };
}

/**
 * Check what a briefer wrote on disk against the context it was given.
 *
 * @param dir - the directory holding the briefer's report.json and documents
 * @param contextDir - the directory `writeBriefContext` made
 * @returns the problems, or one saying there is no report to check
 */
export function checkBriefDir(dir: string, contextDir: string): string[] {
  const file = join(dir, "report.json");
  if (!existsSync(file)) return ["there is no report.json yet: write the briefing to it"];
  let report: PrReport;
  try {
    report = JSON.parse(readFileSync(file, "utf8")) as PrReport;
  } catch (e) {
    return [`report.json is not valid JSON: ${e instanceof Error ? e.message : String(e)}`];
  }
  const facts = JSON.parse(readFileSync(join(contextDir, "facts.json"), "utf8")) as BriefFacts;
  return briefProblems(report, readInside(dir), facts);
}

const MAX_DIFF = 600_000;
const MAX_PICTURES = 40;

/**
 * Lay out everything the briefer reads, in one directory.
 *
 * What is written there:
 * - `change.diff` and `files.json`: the pull request, as patches and as a list;
 * - `spec.md` and `facts.json`: the spec and the facts the checks use;
 * - `builder-report.json`, `verifier-report.json`: what the other roles wrote and found, verbatim;
 * - `evidence/`: every picture and probe those roles stored, with `evidence/index.json` naming each by the
 *   `@role/file` ref a gallery block uses.
 *
 * A picture that cannot be fetched (too large for the API) is still listed
 * and still usable by ref: the briefer cannot look at it, but it can say it
 * exists.
 *
 * @param opts.gh - repository client
 * @param opts.workItem - the work item
 * @param opts.pr - the pull request
 * @param opts.out - the directory to write into
 * @param opts.uiChange - whether the change alters what a person sees; defaults to the spec's `ui_change`
 */
export async function writeBriefContext(opts: {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly pr: number;
  readonly out: string;
  readonly uiChange?: boolean;
}): Promise<{ readonly files: number; readonly evidence: number }> {
  const { gh, out } = opts;
  mkdirSync(join(out, "evidence"), { recursive: true });
  const store = new FactoryStore(gh);

  const pulls = await gh.pullFiles(opts.pr);
  writeFileSync(join(out, "files.json"), `${JSON.stringify(pulls.map((f) => ({ path: f.filename, status: f.status, ...(f.previous_filename === undefined ? {} : { from: f.previous_filename }) })), null, 2)}\n`);
  let diff = "";
  for (const f of pulls) {
    const piece = `diff --git a/${f.previous_filename ?? f.filename} b/${f.filename}\n# ${f.status}\n${f.patch ?? "(no patch: a binary file or too large to show)"}\n\n`;
    if (diff.length + piece.length > MAX_DIFF) {
      diff += `# …the rest of the diff (${pulls.length} files in all) is over ${MAX_DIFF} characters and was left out; read the files in the checkout.\n`;
      break;
    }
    diff += piece;
  }
  writeFileSync(join(out, "change.diff"), diff);

  const item = await store.get<{ title?: string; body?: string | null; id: string; pipeline?: string; spec?: { acceptance_checks?: string[]; ui_change?: boolean } | null }>(workItemPath(opts.workItem), "work-item");
  if (item !== null) writeFileSync(join(out, "spec.md"), `${specMarkdown(item)}\n\n---\n\nThe request, as written:\n\n${item.body ?? "(none)"}\n`);

  const entries: EvidenceEntry[] = [];
  const roleManifests: EvidenceManifest[] = [];
  for (const role of ["builder", "verifier"]) {
    const stored = await readStoredReport(store, opts.workItem, role);
    if (stored === null) continue;
    writeFileSync(join(out, `${role}-report.json`), `${JSON.stringify({ ...stored.report, role, attempt: stored.attempt }, null, 2)}\n`);
    const items: { readonly ref: string; readonly file: string; readonly poster?: string; readonly caption: string }[] = [];
    for (const b of stored.report.blocks) {
      if (b.type !== "file") continue;
      const hit = stored.manifest === undefined ? null : resolveRef(stored.manifest, b.file);
      items.push({ ref: `@${role}/${hit?.id ?? b.file}`, file: b.file, ...(b.poster === undefined ? {} : { poster: b.poster }), caption: b.caption });
    }
    // Artifacts the role kept that its report does not show are citable too.
    for (const a of stored.manifest?.artifacts ?? []) {
      if (items.some((i) => i.file === a.file)) continue;
      items.push({ ref: `@${role}/${a.id}`, file: a.file, caption: a.line });
    }
    const before = entries.length;
    for (const b of items) {
      const ext = extname(b.file).toLowerCase();
      const kind = IMAGE.has(ext) ? "image" : VIDEO.has(ext) ? "video" : "text";
      // A recording is shown by its preview; the video itself is not something the briefer can look at.
      const lookAt = kind === "video" ? b.poster : b.file;
      let path: string | null = null;
      if (lookAt !== undefined && entries.filter((e) => e.path !== null).length < MAX_PICTURES) {
        const local = join(out, "evidence", role, lookAt);
        if (kind === "text" && stored.inline[b.file] !== undefined) {
          mkdirSync(dirname(local), { recursive: true });
          writeFileSync(local, stored.inline[b.file]!);
          path = `evidence/${role}/${lookAt}`;
        } else if (stored.media_commit !== null) {
          const got = await gh
            .get<{ content?: string; encoding?: string }>(`repos/${gh.repo}/contents/${`${stored.media_prefix}/${lookAt}`.split("/").map(encodeURIComponent).join("/")}?ref=${stored.media_commit}`)
            .catch(ifBroken("a stored proof file", null, "The briefer is not given it."));
          if (got?.content !== undefined && got.content !== "" && got.encoding === "base64") {
            mkdirSync(dirname(local), { recursive: true });
            writeFileSync(local, Buffer.from(got.content, "base64"));
            path = `evidence/${role}/${lookAt}`;
          }
        }
      }
      entries.push({ ref: b.ref, role, caption: b.caption, path, kind });
    }
    // The role's own manifest where it wrote one; otherwise one derived from what it showed.
    roleManifests.push(stored.manifest ?? fromIndex(entries.slice(before), stored.commit === undefined ? {} : { commit: { [role]: stored.commit } }));
  }
  // What a second reader doubted, so the briefing can point a person at it. Absent when nobody doubted anything.
  const second = (await readStoredReport(store, opts.workItem, "acceptance"))?.acceptance?.second_reader;
  const doubted = second === undefined ? [] : second.status === "read" ? second.opinions.filter((o) => o.could_affect).map((o) => o.check) : second.asked.map((a) => a.check);
  if (second !== undefined && second.flags.length > 0) {
    writeFileSync(join(out, "second-look.md"), `A second reader looked again at guardrail checks the verifier called "not affected" by this change.\n\n${second.flags.map((f) => `- ${f}`).join("\n")}\n`);
  }
  writeFileSync(join(out, "evidence", "index.json"), `${JSON.stringify(entries, null, 2)}\n`);
  const manifest = mergeManifests(roleManifests);
  writeFileSync(join(out, "evidence", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const facts: BriefFacts = {
    changed: pulls.map((f) => f.filename),
    acceptance: item?.spec?.acceptance_checks ?? [],
    evidence: entries,
    manifest,
    ui: opts.uiChange ?? item?.spec?.ui_change === true,
    ...(doubted.length > 0 ? { doubted } : {}),
  };
  writeFileSync(join(out, "facts.json"), `${JSON.stringify(facts, null, 2)}\n`);
  return { files: pulls.length, evidence: entries.length };
}
