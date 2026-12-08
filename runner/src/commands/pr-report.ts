import { promiseChecklist, reportSummary, type NotDone, type ObviousError, type PromiseAnswer, type WeakProof } from "@bsf/shared";
import { matchesAny } from "../lib/ui-paths.js";
import { checkBreakdownDir } from "./breakdown.js";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import type { GitHub } from "../lib/github.js";
import { filesNamedIn } from "../lib/scope.js";
import { loadManifest } from "./sandbox.js";
import { MEDIA_REF } from "../lib/dataref.js";
import { FactoryStore, json, workItemPath } from "../lib/store.js";
import { assertValid } from "../lib/schema.js";
import { screenshotProblem } from "../lib/artifact-honesty.js";
import { clock, mb, processRecordings, FILE_CAP_BYTES, VIDEO_EXT as RECORDING_EXT, type RecordedVideo } from "../lib/recordings.js";
import { attributionMarkdown } from "../lib/brand.js";
import * as say from "../lib/messages.js";
import { modelRewriter, readableLines, type Rewriter } from "../lib/readable.js";
import type { Complete } from "./chief-of-staff.js";
import { MANIFEST_PATH, everyProof, noteFor, parseManifest, resolveRef, type EvidenceManifest } from "../lib/evidence-manifest.js";

/**
 * PR reports: what a person sees on every factory PR, setup PR and escalation.
 *
 * A role writes a report (schema/pr-report.json) and the files it points at.
 * The factory stores the files on the media ref, where each has a URL, and
 * renders the PR body from the reports itself, in one layout:
 *
 *   Summary                 three lines at most
 *   Proof                   files and diagrams, in the order the role chose;
 *                           the builder's, then the verifier's
 *   Key things to focus on  the biggest changes
 *   Read more               the spec, a technical and a conceptual breakdown
 *
 * Every proof file stays in the PR. When the body cannot hold them all, the
 * rest continue in one PR comment, never behind a link.
 */

export interface PrReport {
  readonly schema: "pr-report/1";
  readonly summary: readonly string[];
  readonly blocks: readonly Block[];
  readonly focus?: readonly { readonly title: string; readonly detail: string; readonly files?: readonly string[] }[];
  /** Only the verifier sets it: pass, fail (the change is wrong) or could_not_verify (its checks could not run). */
  readonly verdict?: Verdict;
  /** For a fail: one entry per failed check, written so the builder can act on it with nothing else to read. */
  readonly findings?: readonly Finding[];
  /** Only the verifier sets it: one answer per promise. Code decides the verdict from these (verdict.ts). */
  readonly answers?: readonly PromiseAnswer[];
  /** Only the verifier sets it: what the person who asked would see as obviously wrong. */
  readonly obvious_errors?: readonly ObviousError[];
  /** Any role: what it did not do. Never only a note: it keeps the work from being called done. */
  readonly not_done?: readonly NotDone[];
  readonly technical?: string;
  readonly conceptual?: string;
  /**
   * Only the briefer sets it: extra documents for the reader (a data model, a
   * decision record, a migration note), each a markdown file it wrote.
   */
  readonly documents?: readonly { readonly title: string; readonly file: string; readonly summary?: string }[];
}

/** What the verifier concluded: the change is right, the change is wrong, or nothing could be concluded. */
export type Verdict = "pass" | "fail" | "could_not_verify";

/**
 * One failed check, as the verifier found it.
 *
 * check: the acceptance check or journey that failed.
 * route: the page, route or endpoint it failed on, when there is one.
 * expected: what the spec said should happen.
 * observed: what happened instead, with any measurement.
 * evidence: files in the report directory that show it.
 */
export interface Finding {
  readonly check: string;
  readonly route?: string;
  readonly expected: string;
  readonly observed: string;
  readonly evidence?: readonly string[];
}

/**
 * Captions that admit the picture shows nothing.
 *
 * The first live install attached, to every PR, a screenshot of a page whose
 * library had been refused by the sandbox proxy — captioned, honestly, "the
 * canvas is not rendered because p5 did not load". The checks passed on
 * console output, so nothing failed, and the PR arrived dressed in evidence
 * that showed a blank page. A reviewer reads a picture before they read
 * anything, so proof that shows nothing is worse than no proof: it is
 * skimmed as if it meant something.
 *
 * The verifier is told to stop and report a sandbox problem instead. This is
 * the backstop for when it does not.
 */
const PROOF_EXCUSES = [
  /\bnot render(ed|ing)?\b/i,
  /\bdid ?n[o']t load\b/i,
  /\bfailed to load\b/i,
  /\bblank (page|screen|canvas)\b/i,
  /\bcould ?n[o']t (be )?(load|render|start)/i,
  /\bERR_CERT_AUTHORITY_INVALID\b/i,
];

/** Image proof whose own caption says the app was not running. */
export function uselessProof(
  reports: readonly { readonly role: string; readonly report: { readonly blocks: readonly Block[] } }[],
): readonly string[] {
  const out: string[] = [];
  for (const r of reports) {
    for (const b of r.report.blocks) {
      if (b.type !== "file") continue;
      if (!IMAGE_EXT.has(extname(b.file).toLowerCase()) && !VIDEO_EXT.has(extname(b.file).toLowerCase())) continue;
      const excuse = PROOF_EXCUSES.find((re) => re.test(b.caption));
      if (excuse === undefined) continue;
      out.push(
        `${r.role} attached ${b.file} and its caption says the app was not running ` +
          `("${b.caption.slice(0, 120)}"). A picture of a page that did not render is not proof. ` +
          `Fix the sandbox — usually a host missing from .factory/sandbox/research-domains.txt, ` +
          `found with \`bsf scan-asset-hosts\` — and verify again.`,
      );
    }
  }
  return out;
}

export type Block =
  | { readonly type: "file"; readonly file: string; readonly caption: string; readonly poster?: string }
  | { readonly type: "diagram"; readonly title: string; readonly mermaid: string };

/** A report as stored on the data ref: where its files went, and text worth showing inline. */
export interface StoredReport {
  readonly role: string;
  readonly attempt: number;
  /** The PR commit the role judged. A verdict only counts for the commit it was given on. */
  readonly commit?: string;
  readonly report: PrReport;
  readonly media_commit: string | null;
  readonly media_prefix: string;
  /** Text proof (a log, an API response), kept so the PR can show it inline. */
  readonly inline: Readonly<Record<string, string>>;
  /** What the role recorded about each artifact it kept (`bsf evidence add`); absent when it wrote none. */
  readonly manifest?: EvidenceManifest;
  /** What each stored recording is, so the PR can say how long it runs and how big it is. */
  readonly videos?: readonly { readonly file: string; readonly seconds: number | null; readonly bytes: number }[];
  /** The report claims something that is not there. These fail the PR check. */
  readonly problems: readonly string[];
  /**
   * Proof that is present and diminished — a recording with no preview, a
   * summary line the tool shortened to fit. Said on the PR, never a failure.
   *
   * These used to go in `problems`, where any entry failed the check. So a PR
   * whose summary line was 282 characters and was successfully shortened to
   * 200 was rejected with "the PR does not show its proof", with the proof
   * sitting right there. The check is about whether there is proof, not about
   * whether the tooling had to tidy anything on the way.
   */
  readonly degraded?: readonly string[];
  /** Proof files the factory found show nothing (a blank screenshot, a recording of one still frame). Never evidence. */
  readonly weak?: readonly WeakProof[];
  readonly stored_at: string;
}

export const REPORT_FILE = "report.json";
const INLINE_CAP = 4000;
const TEXT_EXT = new Set([".json", ".txt", ".log", ".md", ".html", ".xml", ".csv", ".yaml", ".yml"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const VIDEO_EXT = RECORDING_EXT;

export const reportPath = (workItem: string, role: string): string => `reports/${workItem}/${role}.json`;
/** The evidence manifest of a work item, merged across roles, on the data ref. */
export const workItemManifestPath = (workItem: string): string => `reports/${workItem}/manifest.json`;
export type StoredWorkItemManifest = EvidenceManifest & { readonly media_prefix?: string };

function inside(dir: string, rel: string): string | null {
  const p = normalize(join(dir, rel));
  return p.startsWith(normalize(dir) + sep) ? p : null;
}

/** Every file a report points at, in order, without repeats. */
export function filesOf(r: PrReport): string[] {
  const out: string[] = [];
  const add = (f: string | undefined) => {
    if (f !== undefined && !out.includes(f)) out.push(f);
  };
  // `@role/file` points at a file another role stored; this report did not write it.
  for (const b of r.blocks) {
    if (b.type === "file") {
      if (!b.file.startsWith("@")) add(b.file);
      if (b.poster !== undefined && !b.poster.startsWith("@")) add(b.poster);
    }
  }
  add(r.technical);
  add(r.conceptual);
  for (const d of r.documents ?? []) add(d.file);
  return out;
}

/**
 * One acceptance-check caption, starting with `FAIL:` or `PASS:`.
 *
 * The dashboard's failed-verification card and its red and green lines are
 * built from those prefixes. A caption that already says FAIL or PASS keeps
 * that verdict and gains the colon. An acceptance check that does not say is
 * a pass unless its words say the check failed. A side-effect caption is left
 * as it was.
 *
 * caption: the words the verifier wrote under one file.
 */
export function verdictCaption(caption: string): string {
  const t = caption.trim();
  const marked = /^(?:FAIL(?:ED)?|PASS(?:ED)?)\b\s*[:,\-–—]?\s*(.*)$/i.exec(t);
  if (marked !== null) {
    const rest = (marked[1] ?? "").trim();
    return `${/^FAIL/i.test(t) ? "FAIL" : "PASS"}: ${rest}`.trimEnd();
  }
  if (!/^(?:acceptance check\b|check \d+\b)/i.test(t)) return t;
  const failed = /\b(fail|failed|fails|blank|0px|never|missing|wrong|does not|doesn't|did not|didn't)\b/i.test(t);
  return `${failed ? "FAIL" : "PASS"}: ${t}`;
}

/**
 * The verifier's file captions, each acceptance check marked pass or fail.
 *
 * report: the report about to be stored.
 */
export function withVerdictCaptions(report: PrReport): PrReport {
  return {
    ...report,
    blocks: report.blocks.map((b) => (b.type === "file" ? { ...b, caption: verdictCaption(b.caption) } : b)),
  };
}

/**
 * Put the recordings a role made into its report. A recording the report
 * already names is swapped for its stored copy and preview; one it never
 * mentioned is added at the front, because a person should see the video
 * before anything else. Either way the model does not decide whether a
 * recording reaches the PR: if it recorded, it is shown.
 */
export function attachRecordings(report: PrReport, items: readonly RecordedVideo[]): PrReport {
  if (items.length === 0) return report;
  const bySource = new Map(items.map((i) => [i.source, i]));
  const named = new Set<string>();
  const blocks = report.blocks.map((b): Block => {
    if (b.type !== "file") return b;
    const item = bySource.get(b.file);
    if (item === undefined) return b;
    named.add(item.source);
    const poster = item.poster ?? b.poster;
    return { type: "file", file: item.file, caption: b.caption, ...(poster === undefined ? {} : { poster }) };
  });
  const added = items
    .filter((i) => !named.has(i.source))
    .map((i): Block => ({
      type: "file",
      file: i.file,
      caption: `Screen recording of the running app (${i.source.replace(/^.*\//, "").replace(/\.[^.]+$/, "")})`,
      ...(i.poster === null ? {} : { poster: i.poster }),
    }));
  return { ...report, blocks: [...added, ...blocks] };
}

/** What `fitReport` made of a report: the report, what was written again, and what could not be made to fit. */
export interface Fitted {
  readonly report: PrReport;
  /** One plain sentence per text that was too long and was written again, shorter. */
  readonly rewritten: readonly string[];
  /** One plain sentence per text still over its limit, written to the writer so it can say it again. */
  readonly unresolved: readonly string[];
}

/**
 * Make a report fit the report's lengths and counts by writing text again, never by cutting it (fix 9).
 *
 * A text over its limit goes to the rewriter, which says the same thing in
 * fewer words. With no rewriter, or when it cannot, the text is left whole
 * and `unresolved` says exactly how far over it is, so the writer can say it
 * again. Not a word is dropped here: a summary line shortened by cutting
 * could stop mid-thought and still look finished.
 */
export async function fitReport(raw: PrReport, rewriter: Rewriter | null): Promise<Fitted> {
  const rewritten: string[] = [];
  const unresolved: string[] = [];
  const fit = async (what: string, value: string, max: number): Promise<string> => {
    if (value.length <= max) return value;
    const out = rewriter === null ? null : await rewriter.shorter(value, max, what);
    if (out === null) {
      unresolved.push(say.overLimit(what, value.length, max));
      return value;
    }
    rewritten.push(say.rewroteToFit(what));
    return out;
  };
  let lines = [...(raw.summary ?? [])];
  if (lines.length > 3) {
    const joined = rewriter === null ? null : await rewriter.fewer(lines, 3, "The summary");
    if (joined === null) unresolved.push(say.tooManyLines("The summary", lines.length, 3));
    else {
      rewritten.push(say.rewroteToFit("The summary"));
      lines = joined;
    }
  }
  const summary: string[] = [];
  for (const [i, line] of lines.entries()) summary.push(await fit(`Summary line ${i + 1}`, line, 200));
  const blocks: Block[] = [];
  for (const [i, b] of (raw.blocks ?? []).entries()) {
    blocks.push(b.type === "file" ? { ...b, caption: await fit(`The caption of block ${i + 1}`, b.caption, 300) } : { ...b, title: await fit(`The title of block ${i + 1}`, b.title, 200) });
  }
  let focus: { title: string; detail: string; files?: readonly string[] }[] | undefined;
  if (raw.focus !== undefined) {
    focus = [];
    for (const [i, f] of raw.focus.entries()) {
      focus.push({ ...f, title: await fit(`Focus item ${i + 1}'s title`, f.title, 120), detail: await fit(`Focus item ${i + 1}'s detail`, f.detail, 1000) });
    }
    if (focus.length > 6) unresolved.push(say.tooManyLines("The key things to focus on", focus.length, 6));
  }
  // A finding is what the builder reads on its next attempt, so a long one is
  // written again, not cut: a finding half as long would say less.
  let findings: Finding[] | undefined;
  if (raw.findings !== undefined) {
    findings = [];
    for (const [i, f] of raw.findings.entries()) {
      findings.push({
        ...f,
        check: await fit(`Finding ${i + 1}'s check`, f.check, 300),
        expected: await fit(`Finding ${i + 1}'s expected`, f.expected, 1500),
        observed: await fit(`Finding ${i + 1}'s observed`, f.observed, 1500),
        ...(f.route === undefined ? {} : { route: await fit(`Finding ${i + 1}'s route`, f.route, 300) }),
      });
    }
    if (findings.length > 20) unresolved.push(say.tooManyLines("The findings", findings.length, 20));
  }
  return { report: { ...raw, summary, blocks, ...(focus === undefined ? {} : { focus }), ...(findings === undefined ? {} : { findings }) }, rewritten, unresolved };
}
/**
 * Store a role's report: validate it, put its files on the media ref and the
 * report on the data ref. A file it names but did not write is a problem the
 * check reports, not a crash: the rest of the report is still worth showing.
 */
export async function storeReport(opts: {
  readonly gh: GitHub;
  readonly dir: string;
  readonly role: string;
  readonly workItem: string;
  readonly attempt: number;
  readonly now: string;
  /** The PR head commit the role judged; kept so a verdict is never applied to a later commit. */
  readonly commit?: string;
  /** Notes to keep with the report as degraded proof, such as what a briefing still lacks. */
  readonly notes?: readonly string[];
  /** One cheap model call, for judging the summary and writing over-long text again. Without it, text is shown as written. */
  readonly complete?: Complete | null;
}): Promise<StoredReport | null> {
  const file = join(opts.dir, REPORT_FILE);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as PrReport;
  const complete = opts.complete ?? null;
  const rewriter = modelRewriter(complete);
  const fitted = await fitReport(opts.role === "verifier" ? withVerdictCaptions(parsed) : parsed, rewriter);
  // Never cut, and a message's length never fails a step: what could not be made to fit is kept whole and noted.
  const trimmed = [...fitted.rewritten, ...fitted.unresolved];
  // The summary is the first thing a person reads, so it is judged for them. The
  // roles whose summary the PR shows are the ones asked; a verifier's summary is not the PR's.
  let judged = fitted.report;
  if (opts.role !== "verifier" && judged.summary.length > 0) {
    const read = await readableLines(complete, rewriter, "the summary at the top of a pull request, written for the person who asked for the change", "The summary", judged.summary);
    if (read.note !== null) trimmed.push(read.note);
    judged = { ...judged, summary: [...read.lines] };
  }
  // Recordings are made to fit before anything is stored, so the data ref only
  // ever holds the small copy and a runaway session cannot fill it.
  const recorded = processRecordings(opts.dir);
  const report = attachRecordings(judged, recorded.items);
  assertValid("pr-report", withoutLengthLimits(report));

  // Dated, because the monthly media squash decides expiry from the date in the
  // path, and recordings are the files most worth expiring.
  const prefix = `reports/${opts.now.slice(0, 10)}/${opts.workItem}/${opts.role}-${opts.attempt}`;
  const changes: { path: string; content: string; encoding: "base64" }[] = [];
  const inline: Record<string, string> = {};
  // Two kinds, kept apart. `problems` is the report claiming what is not
  // there; `degraded` is proof that is present and diminished. `trimmed` is
  // the second kind by definition — every entry in it is something the tool
  // successfully fixed.
  const problems: string[] = [...recorded.problems];
  const degraded: string[] = [...trimmed, ...recorded.degraded, ...(opts.notes ?? [])];
  const weak: WeakProof[] = [...recorded.weak];
  // The role's own account of what it kept. Its files are stored too, so the proof view can list them all.
  const manifestFile = join(opts.dir, MANIFEST_PATH);
  let manifest: EvidenceManifest | undefined;
  if (existsSync(manifestFile)) {
    const parsed = parseManifest(readFileSync(manifestFile, "utf8"));
    if (parsed.ok) manifest = parsed.manifest;
    else degraded.push(`${opts.role}'s evidence manifest was not stored: ${parsed.errors.slice(0, 3).join("; ")}`);
  }
  // A proving role's record lists every file its report shows, the recordings
  // attached above included. Item 20: the PR showed #130's video and the Proof
  // view, which read only what the agent added, did not.
  if (opts.role === "verifier" || opts.role === "builder") {
    const shown = report.blocks.filter((b): b is Extract<Block, { type: "file" }> => b.type === "file");
    manifest = everyProof(manifest, shown, opts.role, opts.commit ?? "");
  }
  const reported = new Set(filesOf(report));
  const extra = (manifest?.artifacts ?? []).map((a) => a.file).filter((f) => {
    const p = inside(opts.dir, f);
    return !reported.has(f) && p !== null && existsSync(p);
  });
  for (const rel of [...reported, ...new Set(extra)]) {
    const abs = inside(opts.dir, rel);
    if (abs === null || !existsSync(abs)) {
      // A role naming a file it never wrote is the report being wrong about
      // itself, which is the one thing here that has to fail.
      problems.push(`${opts.role} names ${rel}, which it did not write`);
      continue;
    }
    // A blank screenshot is a bad artifact, flagged as a problem with that file.
    if (extname(rel).toLowerCase() === ".png") {
      const blank = screenshotProblem(rel, abs);
      if (blank !== null) {
        degraded.push(blank);
        weak.push({ file: rel, why: blank });
      }
    }
    const size = statSync(abs).size;
    if (size > FILE_CAP_BYTES) {
      degraded.push(`${rel} is ${mb(size)} and could not be stored: over the ${mb(FILE_CAP_BYTES)} a proof file may be`);
      continue;
    }
    changes.push({ path: `${prefix}/${rel}`, content: readFileSync(abs, "base64"), encoding: "base64" });
    if (TEXT_EXT.has(extname(rel).toLowerCase()) && !rel.endsWith(".md")) {
      inline[rel] = readFileSync(abs, "utf8").slice(0, INLINE_CAP);
    }
  }
  const media = new FactoryStore(opts.gh, MEDIA_REF);
  const commit = changes.length === 0 ? null : await media.data.commitWithRetry(async () => changes, `${opts.role} report for ${opts.workItem}`, 8);
  const stored: StoredReport = {
    role: opts.role,
    attempt: opts.attempt,
    ...(opts.commit === undefined || opts.commit === "" ? {} : { commit: opts.commit }),
    report,
    media_commit: commit,
    media_prefix: prefix,
    inline,
    ...(manifest === undefined ? {} : { manifest }),
    ...(recorded.items.length === 0 ? {} : { videos: recorded.items.map((v) => ({ file: v.file, seconds: v.seconds, bytes: v.bytes })) }),
    problems,
    ...(degraded.length === 0 ? {} : { degraded }),
    ...(weak.length === 0 ? {} : { weak }),
    stored_at: opts.now,
  };
  const factory = new FactoryStore(opts.gh);
  const changesToPut = [{ path: reportPath(opts.workItem, opts.role), content: json(stored) }];
  // One manifest per work item for the dashboard: this role's artifacts replace its earlier ones.
  const prior = await factory.data.readJson<StoredWorkItemManifest>(workItemManifestPath(opts.workItem));
  if (manifest !== undefined || prior !== null) {
    const kept = (prior?.artifacts ?? []).filter((a) => a.role !== opts.role);
    const artifacts = [...kept, ...(manifest?.artifacts ?? [])];
    const roles = new Set(artifacts.map((a) => a.role));
    // A top-level prefix is right only when one role's media holds every file; otherwise each role's own stored prefix applies.
    const doc: StoredWorkItemManifest = { schema: "evidence-manifest/1", ...(roles.size === 1 && roles.has(opts.role as "verifier" | "builder") ? { media_prefix: prefix } : {}), artifacts };
    changesToPut.push({ path: workItemManifestPath(opts.workItem), content: json(doc) });
  }
  await factory.put(changesToPut, `${opts.role} report for ${opts.workItem}`);
  return stored;
}

/* --------------------------------------------------------------- proof gate */

/** Where a pull request's verification artifacts live, on the head being judged. */
export const VERIFICATION_DIR = ".factory/verification";

/**
 * What the proof check reads besides the role reports.
 *
 * Nothing is required of a pull request's proof: a change that has nothing to
 * watch says so. Only added markdown the request did not name is reported here.
 */
export interface ProofFacts {
  /** The work item's pipeline. Only product work and gardening add the checklist. */
  readonly pipeline?: string;
  /** The pull request body, where a mermaid fence or a markdown image can count. */
  readonly pullBody?: string | null;
  /**
   * Files under `.factory/verification/` on the pull request head: the diff,
   * plus the same directory when this checkout is that head.
   */
  readonly verificationFiles?: readonly string[];
  /** Files the pull request added. A new `.md` the request did not name fails. */
  readonly addedMarkdown?: readonly string[];
  /** Paths the request named: `spec.files` plus files named in the work item body. */
  readonly namedPaths?: readonly string[];
}

/**
 * Files under `.factory/verification/` in this checkout.
 *
 * Publish often runs on the default branch, so this is only half of the
 * search. The pull request diff's copies of the same directory are the other.
 *
 * @param root - the checkout
 */
export function listVerification(root: string): string[] {
  const dir = join(root, VERIFICATION_DIR);
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let entries: { name: string; isDirectory: () => boolean; isFile: () => boolean }[];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(abs, e.name), childRel);
      else if (e.isFile()) out.push(`${VERIFICATION_DIR}/${childRel}`.replace(/\\/g, "/"));
    }
  };
  walk(dir, "");
  return out;
}

/**
 * Proof the factory/pr-report check still requires.
 *
 * Accepted artifacts, in this order, and deduped by path:
 * a role-report image is a screenshot, a non-image non-video file is a
 * side-effect proof, and a diagram block is a diagram. A video is none of
 * those. A ```mermaid fence in the pull request body is a diagram when no
 * diagram was already found, and a markdown image whose URL ends in
 * png, jpg, jpeg, webp, gif, or svg is a screenshot on the same terms.
 * Under `.factory/verification/`, an image or `screenshot.*` is a screenshot,
 * `diagram.*`, `*.mmd`, or `*.mermaid` is a diagram, and `side-effect.*`,
 * `effect.*`, `response.*`, `trace.*`, `*.log`, or a text file
 * (json, txt, log, html, xml, csv, yaml, yml) is a side-effect proof.
 * Gardening passes with two of those proofs, or with a `before` path and a
 * distinct `after` path (a path segment, not the prefix of "beforehand").
 * An added markdown file fails unless its path is exactly one the request named.
 *
 * @param reports - the stored role reports
 * @param facts - the pull request body, verification files, and named paths
 */
export function proofGaps(
  reports: readonly { readonly role: string; readonly report: { readonly blocks: readonly Block[] } }[],
  facts: ProofFacts,
): string[] {
  const screenshots = new Set<string>();
  const sides = new Set<string>();
  const diagrams = new Set<string>();
  const placed: string[] = [];
  const take = (kind: "screenshot" | "side" | "diagram" | "video" | null, key: string): void => {
    if (kind === "screenshot") screenshots.add(key);
    else if (kind === "side") sides.add(key);
    else if (kind === "diagram") diagrams.add(key);
  };
  reports.forEach((r, ri) => {
    r.report.blocks.forEach((b, bi) => {
      const kind = blockKind(b);
      const key = b.type === "file" ? normPath(b.file) : `diagram:${ri}:${bi}`;
      take(kind, key);
      if (b.type === "file" && kind !== "video") placed.push(normPath(b.file));
    });
  });
  for (const file of facts.verificationFiles ?? []) {
    const path = normPath(file);
    const kind = verificationKind(path);
    take(kind, path);
    if (kind !== "video") placed.push(path);
  }
  const body = facts.pullBody ?? "";
  if (diagrams.size === 0 && /```mermaid\b/.test(body)) diagrams.add("diagram:body");
  if (screenshots.size === 0 && /!\[[^\]]*\]\([^)\s]+\.(?:png|jpe?g|webp|gif|svg)(?:[?#][^)]*)?\)/i.test(body)) {
    screenshots.add("screenshot:body");
  }

  const gaps: string[] = [];
  // No proof is mandated (FEEDBACK_V3 14.1 item 2): a docs edit, a refactor under tests or a config change may have nothing to watch.
  // What is checked is that proof which IS attached is honest, not how much of it there is.
  if (facts.addedMarkdown !== undefined) {
    const named = new Set((facts.namedPaths ?? []).map(normPath));
    const stray = [...facts.addedMarkdown]
      .map(normPath)
      .filter((p) => p.toLowerCase().endsWith(".md") && !named.has(p))
      .sort();
    for (const p of stray) gaps.push(`added markdown the request did not name: ${p}`);
  }
  return gaps;
}

/** A role-report block's place in the proof checklist. A video fills none of the required places. */
function blockKind(b: Block): "screenshot" | "side" | "diagram" | "video" | null {
  if (b.type === "diagram") return "diagram";
  const ext = extname(b.file).toLowerCase();
  if (VIDEO_EXT.has(ext)) return "video";
  if (IMAGE_EXT.has(ext)) return "screenshot";
  if (ext === ".mmd" || ext === ".mermaid") return "diagram";
  if (ext === ".md") return null;
  return "side";
}

/**
 * What a file under `.factory/verification/` counts as.
 *
 * An image or `screenshot.*` is a screenshot. `diagram.*`, `*.mmd`, and
 * `*.mermaid` are diagrams. A named side-effect file, a log, or another text
 * file is a side-effect proof. A video and a markdown file count as neither.
 *
 * @param path - the file's path, already using forward slashes
 */
function verificationKind(path: string): "screenshot" | "side" | "diagram" | "video" | null {
  const ext = extname(path).toLowerCase();
  const base = path.split("/").pop() ?? path;
  if (VIDEO_EXT.has(ext)) return "video";
  if (IMAGE_EXT.has(ext) || /^screenshot\./i.test(base)) return "screenshot";
  if (/^diagram\./i.test(base) || ext === ".mmd" || ext === ".mermaid") return "diagram";
  if (/^(?:side-effect|effect|response|trace)\./i.test(base) || ext === ".log") return "side";
  if (TEXT_EXT.has(ext) && ext !== ".md") return "side";
  return null;
}

function normPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/* ------------------------------------------------------------------- render */

export interface RenderInput {
  readonly repo: string;
  readonly kind: "change" | "setup" | "escalation";
  readonly reports: readonly StoredReport[];
  /** Links to the spec and anything else under Read more. */
  readonly links?: readonly { readonly label: string; readonly url: string }[];
  /** A footer line, such as the work item and run. */
  readonly footer?: string;
  /** For an escalation: why it stopped, shown first. */
  readonly lead?: readonly string[];
  /** The change touches what a person can see. A missing video is noted, and does not fail the check. */
  readonly needsVideo?: boolean;
  /**
   * Proof the check requires before a product or gardening pull request is cleared.
   * Omitted by escalation and by tests of the older report shape, which keep
   * the generic "there is no proof" line.
   */
  readonly proof?: ProofFacts;
  /** What to show when the builder wrote no summary: the spec's opening lines, then the changed files. */
  readonly fallbackSummary?: readonly string[];
  /**
   * The role that writes this PR's own account: the builder, or the hardener
   * when it opened the PR itself. Named in the problem when its report is
   * missing, so a crashed step reads as one.
   */
  readonly authorRole?: string;
  /** Planned roles that finished without storing a report: each is said as a crashed step, not missing proof. */
  readonly crashed?: readonly string[];
}

export interface Rendered {
  readonly body: string;
  /** Proof that did not fit in the body; it goes in one PR comment. */
  readonly continued: string | null;
  /** The report claims what is not there. These fail the PR check. */
  readonly problems: readonly string[];
  /** Proof present and diminished. Said on the check, never a failure. */
  readonly degraded: readonly string[];
}

export const MARKER = "<!-- bsf:pr-report v1 -->";
export const CONTINUED_MARKER = "<!-- bsf:pr-report-continued v1 -->";
/** GitHub's limit is 65,536 characters; this leaves room for its own additions. */
const BODY_LIMIT = 60_000;

const ROLE_HEADING: Readonly<Record<string, string>> = {
  builder: "From the builder",
  hardener: "From the hardener",
  verifier: "Checked independently by the verifier",
  setup: "From setup",
  briefer: "What was built, and how it was checked",
};

function url(repo: string, stored: StoredReport, rel: string, raw: boolean): string {
  const path = `${stored.media_prefix}/${rel}`.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${stored.media_commit ?? "HEAD"}/${path}${raw ? "?raw=true" : ""}`;
}

function fence(text: string, lang: string): string {
  const ticks = text.includes("```") ? "````" : "```";
  return `${ticks}${lang}\n${text.replace(/\s+$/, "")}\n${ticks}`;
}

export function renderBlock(repo: string, stored: StoredReport, b: Block, all: readonly StoredReport[] = []): string {
  // A briefing shows what the other roles stored by naming it, `@verifier/home.png`, not by copying it.
  if (b.type === "file" && b.file.startsWith("@")) {
    const m = /^@([a-z-]+)\/(.+)$/.exec(b.file);
    const from = m === null ? undefined : all.find((r) => r.role === m[1]);
    if (m === null || from === undefined) return `*${b.caption}* (${b.file} is not available)`;
    const poster = b.poster === undefined ? {} : { poster: b.poster.replace(/^@[a-z-]+\//, "") };
    // The ref names an artifact by its manifest id; the author's own line goes beside the briefer's caption.
    const artifact = from.manifest === undefined ? null : resolveRef(from.manifest, b.file);
    const notes = artifact === null ? [] : noteFor(artifact, b.caption);
    const rendered = renderBlock(repo, from, { type: "file", file: artifact?.file ?? m[2]!, caption: b.caption, ...poster }, all);
    return notes.length === 0 ? rendered : `${rendered}\n<sub>${notes.join(" · ")}</sub>`;
  }
  if (b.type === "diagram") return `**${b.title}**\n\n${fence(b.mermaid, "mermaid")}`;
  const ext = extname(b.file).toLowerCase();
  if (IMAGE_EXT.has(ext)) return `![${b.caption}](${url(repo, stored, b.file, true)})\n<sub>${b.caption}</sub>`;
  if (VIDEO_EXT.has(ext)) {
    // GitHub plays a video only from its own uploads, so an animated GIF (or a
    // still) of it stands in, linking to the file.
    const info = stored.videos?.find((v) => v.file === b.file);
    const meta = info === undefined ? "" : ` · ${[info.seconds === null ? null : clock(info.seconds), mb(info.bytes)].filter((x) => x !== null).join(" · ")}`;
    const video = url(repo, stored, b.file, true);
    return b.poster !== undefined
      ? `[![${b.caption} — play the video](${url(repo, stored, b.poster, true)})](${video})\n<sub>▶ ${b.caption}${meta} · [open the video](${video})</sub>`
      : `▶ [${b.caption} (video)](${video})${meta}`;
  }
  const text = stored.inline[b.file];
  if (text !== undefined) {
    const lang = ext === ".json" ? "json" : ext === ".yml" || ext === ".yaml" ? "yaml" : ext === ".xml" || ext === ".html" ? ext.slice(1) : "";
    const cut = text.length >= INLINE_CAP ? `\n\n[The whole file](${url(repo, stored, b.file, false)})` : "";
    return `<details open><summary>${b.caption}</summary>\n\n${fence(text, lang)}${cut}\n\n</details>`;
  }
  return `📎 [${b.caption}](${url(repo, stored, b.file, false)})`;
}

/** The PR body (and, when the proof will not fit, the comment it continues in). */
export function renderReport(input: RenderInput): Rendered {
  const problems: string[] = [];
  const degraded: string[] = [];
  const builder = input.reports.find((r) => r.role === "builder" || r.role === "hardener" || r.role === "setup") ?? input.reports[0];
  if (builder === undefined) {
    problems.push(
      input.authorRole === undefined
        ? "no role wrote a report"
        : `the ${input.authorRole}'s report was never written: its step ended without storing one, so this is a crashed step, not a finding about the change`,
    );
  }
  problems.push(...(input.crashed ?? []));
  for (const r of input.reports) {
    problems.push(...r.problems);
    degraded.push(...(r.degraded ?? []));
  }

  // With a briefing, the reader gets the briefer's account; what the builder
  // and the verifier produced is kept, as an appendix, not as the PR.
  const briefer = input.reports.find((r) => r.role === "briefer");
  // The same choice the dashboard's PR page makes, from the same records.
  const written = reportSummary(input.reports);
  // The Summary is the first thing a reviewer reads: never empty. If both the
  // builder's and the fallback are empty, the report fails and the PR stays a draft.
  const summary = written.length > 0 ? written : [...(input.fallbackSummary ?? [])];
  if (summary.length === 0) problems.push("no summary: the builder wrote none and nothing else could stand in for it");
  const head: string[] = [MARKER, ""];
  if (input.lead !== undefined && input.lead.length > 0) {
    head.push("### Why this stopped", "", ...input.lead.map((l) => `> ${l}`), "");
  }
  head.push("### Summary", "", ...summary.map((l) => `> ${l}  `), "");
  // Each promise and what became of it, from the verifier's answers; the dashboard draws the same lines.
  const promised = promiseChecklist(input.reports);
  if (promised.length > 0) head.push("### What was promised", "", ...promised, "");

  const proof: string[] = [];
  for (const r of briefer === undefined ? input.reports : [briefer]) {
    if (r.report.blocks.length === 0) continue;
    proof.push(`#### ${ROLE_HEADING[r.role] ?? r.role}`, "");
    for (const b of r.report.blocks) proof.push(renderBlock(input.repo, r, b, input.reports), "");
  }
  // The raw output of the other roles, for the reader who wants the source.
  const appendix: string[] = [];
  if (briefer !== undefined) {
    for (const r of input.reports) {
      if (r === briefer || r.report.blocks.length === 0) continue;
      appendix.push(`#### ${ROLE_HEADING[r.role] ?? r.role}`, "");
      for (const b of r.report.blocks) appendix.push(renderBlock(input.repo, r, b, input.reports), "");
    }
  }
  const gaps = input.proof === undefined ? [] : proofGaps(input.reports, input.proof);
  const checklist = input.proof?.pipeline === "product_work" || input.proof?.pipeline === "gardening";
  // A setup or amendment PR is proven by the boot that validated it; its link is the proof.
  const bootLinked = input.kind === "setup" && (input.links ?? []).length > 0;
  if (proof.length === 0 && !checklist && !bootLinked && builder !== undefined) problems.push("there is no proof: no screenshot, recording, log or diagram");
  problems.push(...gaps);
  if (input.needsVideo === true) {
    const hasVideo = input.reports.some((r) => r.report.blocks.some((b) => b.type === "file" && VIDEO_EXT.has(extname(b.file).toLowerCase())));
    if (!hasVideo) {
      degraded.push(
        "this change touches the UI, and no role recorded a video of it working. A video may be attached; its absence does not fail this check.",
      );
    }
  }
  problems.push(...uselessProof(input.reports));

  const focus = briefer?.report.focus !== undefined && briefer.report.focus.length > 0 ? briefer.report.focus : input.reports.flatMap((r) => r.report.focus ?? []);
  const tail: string[] = [];
  if (focus.length > 0) {
    tail.push("### Key things to focus on", "");
    for (const f of focus) {
      const files = (f.files ?? []).map((x) => `\`${x}\``).join(", ");
      tail.push(`- **${f.title}** — ${f.detail}${files === "" ? "" : ` (${files})`}`);
    }
    tail.push("");
  } else if (input.kind !== "escalation") {
    problems.push("there are no key things to focus on");
  }

  const more: string[] = [...(input.links ?? []).map((l) => `[${l.label}](${l.url})`)];
  if (builder !== undefined) {
    // The briefer's breakdowns are the ones written for a reader; the builder's are the fallback.
    const technical = briefer?.report.technical !== undefined ? { from: briefer, file: briefer.report.technical } : builder.report.technical !== undefined ? { from: builder, file: builder.report.technical } : null;
    const conceptual = briefer?.report.conceptual !== undefined ? { from: briefer, file: briefer.report.conceptual } : builder.report.conceptual !== undefined ? { from: builder, file: builder.report.conceptual } : null;
    if (technical !== null) more.push(`[Technical breakdown](${url(input.repo, technical.from, technical.file, false)})`);
    else if (input.kind !== "escalation") problems.push("there is no technical breakdown");
    if (conceptual !== null) more.push(`[Conceptual breakdown](${url(input.repo, conceptual.from, conceptual.file, false)})`);
    else if (input.kind !== "escalation") problems.push("there is no conceptual breakdown");
  }
  for (const d of briefer?.report.documents ?? []) more.push(`[${d.title}](${url(input.repo, briefer!, d.file, false)})`);
  if (appendix.length > 0) more.push("raw output from the builder and the verifier is in the first comment, under Appendix");
  if (more.length > 0) tail.push("### Read more", "", more.join(" · "), "");
  // What the briefing itself still lacks is said on the PR, because a thin
  // briefing read as a complete one is the failure it exists to prevent.
  if (briefer?.degraded !== undefined && briefer.degraded.length > 0) {
    tail.push("### What this briefing still lacks", "", ...briefer.degraded.map((d) => `- ${d}`), "");
  } else if (briefer === undefined && builder !== undefined) {
    // Without a briefing, the builder's (or hardener's, or setup's) breakdowns
    // are what a person reads, and the same is said of them.
    const short = (builder.degraded ?? []).filter((d) => d.startsWith("the breakdowns fall short: "));
    if (short.length > 0) tail.push("### What these breakdowns still lack", "", ...short.map((d) => `- ${d.slice("the breakdowns fall short: ".length)}`), "");
  }
  if (input.footer !== undefined) tail.push(`<sub>${input.footer}</sub>`);
  // The setup PR is a person's first sight of the factory, so it carries the byline.
  if (input.kind === "setup") tail.push("", `<sub>${attributionMarkdown()}</sub>`);

  const headText = head.join("\n");
  const tailText = tail.join("\n");
  // Proof blocks go in whole: the body takes as many as fit, the comment the rest.
  const blocks = splitBlocks(proof);
  const room = BODY_LIMIT - headText.length - tailText.length - 400;
  let used = 0;
  let cut = blocks.length;
  for (let i = 0; i < blocks.length; i++) {
    if (used + blocks[i]!.length > room) {
      cut = i;
      break;
    }
    used += blocks[i]!.length;
  }
  const inBody = blocks.slice(0, cut).join("\n");
  const rest = blocks.slice(cut).join("\n");
  const proofHeading = proof.length === 0 ? "" : `### Proof\n\n${inBody}${rest === "" ? "" : "\n_The rest of the proof continues in the comment below._\n"}\n`;
  // The appendix goes in the comment, collapsed, and is cut at a whole block
  // so the comment stays under GitHub's limit. Every file in it is still a link.
  let appendixText = "";
  if (appendix.length > 0) {
    const kept: string[] = [];
    let size = rest.length;
    const parts = splitBlocks(appendix);
    for (const p of parts) {
      if (size + p.length > BODY_LIMIT - 1500) break;
      kept.push(p);
      size += p.length;
    }
    const left = parts.length - kept.length;
    appendixText = `### Appendix: raw output\n\n<details><summary>What the builder and the verifier produced, unedited</summary>\n\n${kept.join("\n")}${left > 0 ? `\n_${left} more block(s) did not fit; they are stored with the run._\n` : ""}\n</details>`;
  }
  const continuedText = [rest === "" ? "" : `### Proof, continued\n\n${rest}`, appendixText].filter((t) => t !== "").join("\n\n");
  return {
    body: `${headText}\n${proofHeading}${tailText}`,
    continued: continuedText === "" ? null : `${CONTINUED_MARKER}\n\n${continuedText}`,
    problems,
    degraded,
  };
}

/** Proof lines grouped so a block (heading, image, caption) is never split. */
function splitBlocks(lines: readonly string[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    cur.push(l);
    if (l === "") {
      out.push(cur.join("\n"));
      cur = [];
    }
  }
  if (cur.length > 0) out.push(cur.join("\n"));
  return out;
}

/* ------------------------------------------------------------------ publish */

export const REPORT_CHECK = "factory/pr-report";

/** Every role that stores a report for a PR, in the order the PR shows them. */
export const REPORT_ROLES = ["builder", "hardener", "verifier", "briefer"] as const;

/**
 * Where the gates stand on a commit, as far as the PR report needs to know.
 *
 * done: `factory/gates` has reported on it, so every gate job, the verifier's included, has ended.
 * agentPlanned: whether the verifier was part of the plan; null while that is not known yet.
 */
export interface GatesState {
  readonly done: boolean;
  readonly agentPlanned: boolean | null;
  /**
   * The verifier was planned but never started, because a gate before it
   * failed. Its missing report is then no crash: the failing gate is the news.
   */
  readonly agentSkipped?: boolean;
}

/** Read `factory/gates` on a commit: whether it reported, and whether it planned the verifier. */
export async function gatesState(gh: GitHub, sha: string): Promise<GatesState> {
  try {
    const r = await gh.get<{ check_runs: { name: string; status: string; output?: { summary?: string | null } }[] }>(
      `repos/${gh.repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent("factory/gates")}&per_page=10`,
    );
    const done = r.check_runs.find((c) => c.name === "factory/gates" && c.status === "completed");
    if (done === undefined) return { done: false, agentPlanned: null };
    const summary = done.output?.summary ?? "";
    const planned = /^agent: planned/m.test(summary) ? true : /^agent: not planned/m.test(summary) ? false : null;
    return { done: true, agentPlanned: planned, ...(/^agent: planned, skipped/m.test(summary) ? { agentSkipped: true } : {}) };
  } catch {
    return { done: false, agentPlanned: null };
  }
}

/**
 * What the PR's proof should come from, given the pipeline and where the gates are.
 *
 * The PR report used to ask the same three roles for proof on every PR, and
 * judged as soon as it was asked: a PR whose verifier was still running was
 * red for "no proof", and a hardening PR, which no builder touches, was red
 * for "no role wrote a report" for good. Now it asks only for what the run
 * planned, waits for a planned role that has not finished, and calls a
 * planned role that finished without a report a crashed step.
 *
 * @param input.pipeline - the work item's pipeline
 * @param input.reports - the reports stored for the work item
 * @param input.head - the PR's head commit
 * @param input.gates - where the gates stand on that commit
 */
export function proofPlan(input: {
  readonly pipeline: string | undefined;
  readonly reports: readonly StoredReport[];
  readonly head: string | null;
  readonly gates: GatesState;
}): { readonly authorRole: string; readonly waitingOn: string | null; readonly crashed: readonly string[] } {
  const authorRole = input.pipeline === "hardening" && !input.reports.some((r) => r.role === "builder") ? "hardener" : "builder";
  const verifier = input.reports.find((r) => r.role === "verifier" && (r.commit === undefined || input.head === null || r.commit === input.head));
  // Which pipelines verify in the app is the gates' plan, not this module's:
  // until factory/gates reports, a verifier may still be running.
  if (verifier === undefined && !input.gates.done && input.gates.agentPlanned !== false) {
    return { authorRole, waitingOn: "the gates and the verifier", crashed: [] };
  }
  const crashed =
    verifier === undefined && input.gates.done && input.gates.agentPlanned === true && input.gates.agentSkipped !== true
      ? ["the verifier's report was never written: its job ended without storing one, so this is a crashed step, not a finding about the change. The factory-gates run on this commit has its log."]
      : [];
  return { authorRole, waitingOn: null, crashed };
}

interface SpecDoc {
  readonly title?: string;
  readonly body?: string | null;
  readonly spec?: { readonly files?: readonly string[]; readonly [k: string]: unknown } | null;
  readonly id: string;
  readonly pipeline?: string;
}

/**
 * Whether a PR must carry a video: product work whose spec says it touches
 * the UI. Gardening and hardening change no behavior on purpose, so their
 * proof is the gates' before-and-after, not a recording.
 */
export function needsVideo(item: SpecDoc | null, changedPaths: readonly string[] = [], uiPaths: readonly string[] = []): boolean {
  // The paths decide, not the spec agent's judgement of whether it is a UI
  // change: a server-only change was refused for "touching the UI" on that.
  return item?.pipeline === "product_work" && changedPaths.some((p) => matchesAny(p, uiPaths));
}

/** The spec, as markdown a person reads. */
export function specMarkdown(item: SpecDoc): string {
  const spec = item.spec ?? {};
  const lines = [`# ${item.title ?? item.id}`, ""];
  for (const [k, v] of Object.entries(spec)) {
    lines.push(`## ${k.replace(/_/g, " ")}`, "");
    if (Array.isArray(v)) for (const x of v) lines.push(`- ${typeof x === "string" ? x : `\`${JSON.stringify(x)}\``}`);
    else if (typeof v === "object" && v !== null) lines.push(fence(JSON.stringify(v, null, 2), "json"));
    else lines.push(String(v));
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Render a factory PR from its work item's reports: set the body, keep the
 * continued proof in one comment, and report factory/pr-report.
 */
export async function publishReport(opts: {
  readonly gh: GitHub;
  readonly workItem: string;
  readonly pr: number;
  readonly now: string;
  readonly footer?: string;
  /**
   * Where the gates stand on the PR's head, when the caller knows (`gates
   * record` does). Otherwise it is read from the head's `factory/gates` check.
   */
  readonly gates?: GatesState;
}): Promise<Rendered> {
  const store = new FactoryStore(opts.gh);
  const reports: StoredReport[] = [];
  for (const role of REPORT_ROLES) {
    const r = await store.data.readJson<StoredReport>(reportPath(opts.workItem, role));
    if (r !== null) reports.push(r);
  }
  const item = await store.get<SpecDoc>(workItemPath(opts.workItem), "work-item");
  const links: { label: string; url: string }[] = [];
  if (item?.spec != null) {
    const media = new FactoryStore(opts.gh, MEDIA_REF);
    const path = `reports/${opts.workItem}/spec.md`;
    const commit = await media.data.commitWithRetry(async () => [{ path, content: specMarkdown(item) }], `spec for ${opts.workItem}`, 8);
    links.push({ label: "Full spec", url: `https://github.com/${opts.gh.repo}/blob/${commit}/${path}` });
  }
  const pullFiles = await opts.gh.pullFiles(opts.pr).catch(() => []);
  const changedPaths = pullFiles.map((f) => f.filename);
  const pull = await opts.gh.pull(opts.pr).catch(() => null);
  const gates = opts.gates ?? (pull === null ? { done: false, agentPlanned: null } : await gatesState(opts.gh, pull.head.sha));
  const plan = proofPlan({ pipeline: item?.pipeline, reports, head: pull?.head.sha ?? null, gates });
  const fromDiff = pullFiles
    .filter((f) => f.status !== "removed" && f.filename.replace(/\\/g, "/").startsWith(`${VERIFICATION_DIR}/`))
    .map((f) => f.filename);
  const named = [
    ...(item?.spec?.files ?? []),
    ...filesNamedIn(typeof item?.body === "string" ? item.body : ""),
  ];
  const uiPaths = uiPathsFromCheckout();
  const rendered = renderReport({
    repo: opts.gh.repo,
    kind: "change",
    reports,
    links,
    needsVideo: needsVideo(item, changedPaths, uiPaths),
    proof: {
      ...(item?.pipeline === undefined ? {} : { pipeline: item.pipeline }),
      pullBody: pull?.body ?? null,
      verificationFiles: [...new Set([...fromDiff, ...listVerification(process.cwd())])],
      addedMarkdown: pullFiles.filter((f) => f.status === "added" && f.filename.toLowerCase().endsWith(".md")).map((f) => f.filename),
      namedPaths: named,
    },
    fallbackSummary: fallbackSummaryFor(item, changedPaths),
    footer: opts.footer ?? `Work item ${opts.workItem}`,
    authorRole: plan.authorRole,
    crashed: plan.crashed,
  });
  await opts.gh.send("PATCH", `repos/${opts.gh.repo}/pulls/${opts.pr}`, { body: rendered.body });
  await upsertContinued(opts.gh, opts.pr, rendered.continued);
  await reportCheck(opts.gh, opts.pr, rendered.problems, rendered.degraded, plan.waitingOn);
  return rendered;
}

async function upsertContinued(gh: GitHub, pr: number, text: string | null): Promise<void> {
  const comments = await gh.get<{ id: number; body?: string }[]>(`repos/${gh.repo}/issues/${pr}/comments?per_page=100`);
  const mine = comments.find((c) => (c.body ?? "").startsWith(CONTINUED_MARKER));
  if (text === null) {
    if (mine !== undefined) await gh.send("DELETE", `repos/${gh.repo}/issues/comments/${mine.id}`);
    return;
  }
  if (mine !== undefined) await gh.send("PATCH", `repos/${gh.repo}/issues/comments/${mine.id}`, { body: text });
  else await gh.send("POST", `repos/${gh.repo}/issues/${pr}/comments`, { body: text });
}

/* -------------------------------------------------------------------- setup */

/**
 * A setup PR's report: the setup agent's own, with the trial's screenshot of
 * the app running in the frozen sandbox put first, because that is the proof
 * a person most needs. Stored on the media ref under the setup run.
 */
/** Fields the schema caps, and the cap. Used only to check a report's shape: text past a cap is never cut from what is stored. */
const TEXT_CAPS: readonly { readonly path: readonly string[]; readonly max: number }[] = [
  { path: ["summary", "*"], max: 200 },
  { path: ["blocks", "*", "caption"], max: 300 },
  { path: ["blocks", "*", "title"], max: 200 },
  { path: ["focus", "*", "title"], max: 120 },
  { path: ["focus", "*", "detail"], max: 1000 },
  { path: ["findings", "*", "check"], max: 300 },
  { path: ["findings", "*", "route"], max: 300 },
  { path: ["findings", "*", "expected"], max: 1500 },
  { path: ["findings", "*", "observed"], max: 1500 },
];
const COUNT_CAPS: readonly { readonly key: string; readonly max: number }[] = [
  { key: "summary", max: 3 },
  { key: "focus", max: 6 },
  { key: "findings", max: 20 },
];

/**
 * A copy of a report with its lengths and counts brought within the schema, for
 * checking the report's shape only. What is stored is the report itself, whole:
 * a message's length never fails a step and never cuts a word.
 */
export function withoutLengthLimits<T>(report: T): T {
  const copy = structuredClone(report) as Record<string, unknown>;
  const sink: string[] = [];
  for (const c of TEXT_CAPS) clampAt(copy, c.path, c.max, "", sink);
  for (const c of COUNT_CAPS) if (Array.isArray(copy[c.key])) copy[c.key] = (copy[c.key] as unknown[]).slice(0, c.max);
  return copy as T;
}

function clampAt(node: unknown, path: readonly string[], max: number, label: string, out: string[]): void {
  if (path.length === 0 || node === null || typeof node !== "object") return;
  const [head, ...rest] = path;
  const holder = node as Record<string, unknown>;
  const keys = head === "*" ? (Array.isArray(node) ? node.map((_, i) => String(i)) : []) : [head as string];
  for (const k of keys) {
    const v = holder[k];
    if (rest.length === 0) {
      if (typeof v === "string" && v.length > max) {
        holder[k] = `${v.slice(0, max - 1).trimEnd()}…`;
        out.push(`${label}${k} was ${v.length} characters; the limit is ${max}`);
      }
    } else {
      clampAt(v, rest, max, `${label}${k}/`, out);
    }
  }
}

/**
 * The setup agent's report, as written. `over` lists the texts past the schema's
 * limits; they are written again by `fitReport`, never cut here.
 */
export function readReportFile(file: string): { report: PrReport | null; over: string[]; why: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { report: null, over: [], why: `it is not JSON (${(e as Error).message})` };
  }
  // A model sometimes writes a focus item as one sentence instead of
  // { title, detail }. The meaning is whole, so it is read as the detail,
  // under a title cut from its start, rather than failing the PR's check.
  const focusList = (raw as { focus?: unknown } | null)?.focus;
  if (Array.isArray(focusList)) {
    (raw as { focus: unknown[] }).focus = (focusList as unknown[]).map((f): unknown => {
      if (typeof f !== "string" || f.trim() === "") return f;
      const text = f.trim();
      const title = (text.split(/(?<=[.:;])\s/)[0] ?? text).slice(0, 80).trim();
      return { title, detail: text };
    });
  }
  // Whether the report can be used is judged on a copy with its long text cut,
  // so a line a few words over never makes the whole report unusable. The report
  // itself is returned whole: `fitReport` writes the long text again.
  const over: string[] = [];
  const probe = withoutLengthLimits(raw);
  for (const c of TEXT_CAPS) clampAt(structuredClone(raw), c.path, c.max, "", over);
  try {
    assertValid("pr-report", probe);
  } catch (e) {
    return { report: null, over, why: (e as Error).message.split("\n").slice(0, 3).join("; ") };
  }
  return { report: raw as PrReport, over, why: "" };
}

export async function renderSetupReport(opts: {
  readonly gh: GitHub;
  readonly dir: string;
  readonly trialDir: string;
  readonly runId: string;
  readonly tier: string;
  readonly extraFocus: readonly { readonly title: string; readonly detail: string }[];
  readonly links: readonly { readonly label: string; readonly url: string }[];
  readonly now: string;
  /** One cheap model call, for judging the summary and writing over-long text again. */
  readonly complete?: Complete | null;
}): Promise<Rendered> {
  const file = join(opts.dir, REPORT_FILE);
  const problems: string[] = [];
  const notes: string[] = [];
  let report: PrReport;
  const mechanical: PrReport = { schema: "pr-report/1", summary: [`The factory's sandbox for this repo, measured at tier ${opts.tier}.`], blocks: [] };
  if (existsSync(file)) {
    const parsed = readReportFile(file);
    const complete = opts.complete ?? null;
    const rewriter = modelRewriter(complete);
    const fitted = parsed.report === null ? null : await fitReport(parsed.report, rewriter);
    if (parsed.report === null || fitted === null) {
      // The agent's write-up is prose around a sandbox that has already been
      // measured. A write-up that will not parse must not stop the sandbox
      // from landing: say so, and describe the sandbox mechanically.
      problems.push(`the setup agent's report could not be used: ${parsed.why}`);
      report = mechanical;
    } else {
      // Text written again to fit is not missing proof, so it is a note, not a problem.
      notes.push(...fitted.rewritten, ...fitted.unresolved);
      const read = await readableLines(complete, rewriter, "the summary at the top of a pull request, written for the person who asked for the change", "The summary", fitted.report.summary);
      if (read.note !== null) notes.push(read.note);
      report = { ...fitted.report, summary: [...read.lines] };
      for (const n of notes) process.stdout.write(`  report text: ${n}\n`);
    }
  } else {
    problems.push("the setup agent wrote no report");
    report = mechanical;
  }
  const shot = join(opts.trialDir, "screenshot.png");
  const blocks: Block[] = [
    ...(existsSync(shot)
      ? [{ type: "file" as const, file: "trial/screenshot.png", caption: `The app running in the frozen sandbox, as the trial measured it (tier ${opts.tier})` }]
      : []),
    ...report.blocks,
  ];
  const full: PrReport = { ...report, blocks, focus: [...(report.focus ?? []), ...opts.extraFocus] };

  const prefix = `reports/${opts.now.slice(0, 10)}/setup-${opts.runId}/setup-1`;
  const changes: { path: string; content: string; encoding: "base64" }[] = [];
  const inline: Record<string, string> = {};
  for (const rel of filesOf(full)) {
    const abs = rel === "trial/screenshot.png" ? shot : inside(opts.dir, rel);
    if (abs === null || !existsSync(abs)) {
      problems.push(`setup names ${rel}, which it did not write`);
      continue;
    }
    changes.push({ path: `${prefix}/${rel}`, content: readFileSync(abs, "base64"), encoding: "base64" });
    if (TEXT_EXT.has(extname(rel).toLowerCase()) && !rel.endsWith(".md")) inline[rel] = readFileSync(abs, "utf8").slice(0, INLINE_CAP);
  }
  const commit = changes.length === 0 ? null : await new FactoryStore(opts.gh, MEDIA_REF).data.commitWithRetry(async () => changes, `setup report for run ${opts.runId}`, 8);
  // The setup PR has no briefing, so its breakdowns are held to the same standard and what they lack is said.
  const short = existsSync(file) ? checkBreakdownDir(opts.dir, null).map((d) => `the breakdowns fall short: ${d}`) : [];
  const stored: StoredReport = {
    role: "setup", attempt: 1, report: full, media_commit: commit, media_prefix: prefix, inline, problems, stored_at: opts.now,
    ...(short.length + notes.length === 0 ? {} : { degraded: [...notes, ...short] }),
  };
  return renderReport({ repo: opts.gh.repo, kind: "setup", reports: [stored], links: opts.links, footer: `Setup run ${opts.runId}` });
}

/** factory/pr-report on a PR, from the problems its render found. */
/**
 * The check on whether the PR shows its proof.
 *
 * It asks one question: is the proof there? Not whether the tooling had an
 * easy time of it. A recording stored at full size because the runner has no
 * ffmpeg, a summary line shortened to fit, a preview that could not be
 * made — those are said on the check and the check passes, because the proof
 * is on the PR and a person can watch it.
 *
 * It failed on any of them before, with the title "The PR does not show its
 * proof" over a PR carrying a working video of the feature. That told the
 * reader something untrue and blocked good work on the factory's own plumbing.
 */
export async function reportCheck(
  gh: GitHub,
  pr: number,
  problems: readonly string[],
  degraded: readonly string[] = [],
  waitingOn: string | null = null,
): Promise<void> {
  const head = (await gh.pull(pr)).head.sha;
  if (waitingOn !== null) {
    // A planned role has not finished. Judging now would call the PR's proof
    // missing while the role that produces it is still running.
    await gh.reportCheck({
      name: REPORT_CHECK,
      headSha: head,
      conclusion: "pending",
      title: `Waiting for ${waitingOn}`,
      summary:
        `Nothing is wrong yet: ${waitingOn} has not finished on this commit, and the proof it produces is part of this PR. ` +
        "This check is judged again as soon as factory/gates reports.",
    });
    return;
  }
  const ok = problems.length === 0;
  const notes = degraded.length === 0 ? "" : `\n\nWorth knowing, and not a reason to hold the PR:\n\n${degraded.map((d) => `- ${d}`).join("\n")}`;
  await gh.reportCheck({
    name: REPORT_CHECK,
    headSha: head,
    conclusion: ok ? "success" : "failure",
    title: ok
      ? degraded.length === 0
        ? "The PR shows its proof"
        : "The PR shows its proof, with notes"
      : "The PR does not show its proof",
    summary:
      (ok
        ? "Summary, proof, key things to focus on and the longer breakdowns are all on the PR."
        : `What is missing:\n\n${problems.map((p) => `- ${p}`).join("\n")}`) + notes,
  });
}


/**
 * `ui_paths` from the sandbox manifest in this checkout (the pull request head).
 *
 * The default branch's copy is not fetched. A pull request that fixes which
 * paths count as UI is the one this publish judges. None when setup has not
 * recorded any.
 */
function uiPathsFromCheckout(): string[] {
  const loaded = loadManifest(process.cwd());
  if (loaded.kind !== "ok") return [];
  return [...(loaded.manifest.ui_paths ?? [])];
}

/** The first 12 lines of the spec, then the changed files: what stands in for a missing summary. */
export function fallbackSummaryFor(item: SpecDoc | null, changedPaths: readonly string[]): string[] {
  const out: string[] = [];
  if (item?.spec != null) {
    out.push(
      ...specMarkdown(item)
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "" && !l.startsWith("#"))
        .slice(0, 12),
    );
  }
  if (changedPaths.length > 0) {
    out.push(`Changed ${changedPaths.length} file${changedPaths.length === 1 ? "" : "s"}: ${changedPaths.slice(0, 12).join(", ")}${changedPaths.length > 12 ? ", …" : ""}`);
  }
  return out;
}
