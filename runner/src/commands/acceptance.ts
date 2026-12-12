import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { isAnyGuardrailCheck, type Problem } from "@bsf/shared";
import {
  ACCEPTANCE_ROLE, MAX_RULES_TEXT, askJudge, asProblems, failedOf, faultSentence, judgeRequest, kindWords, notAffectedOf, openProblems, readSecondTime, touchedSurfaces,
  type NotAffected,
  type Ask, type CaptureBody, type CaptureLocation, type EarlierProblem, type LoadedCapture, type StoredAcceptance, type SurfaceInput,
} from "../lib/acceptance.js";
import { DiskLoader, loadPolicy } from "../lib/config.js";
import { MEDIA_REF } from "../lib/dataref.js";
import type { EvidenceArtifact } from "../lib/evidence-manifest.js";
import type { GitHub } from "../lib/github.js";
import { ifBroken } from "../lib/factory-fault.js";
import { askingProgress, callProgress, finishedProgress, judgePath, startedProgress, type JudgeProgress, type ProgressSink } from "../lib/judge-progress.js";
import { loadContext } from "../lib/picture.js";
import { priceRequest } from "../lib/prices.js";
import { FactoryStore, json, workItemPath } from "../lib/store.js";
import type { Surface } from "../lib/surfaces.js";
import type { Policy } from "../lib/types.js";
import type { Complete, ImageInput } from "./chief-of-staff.js";
import { contextSource } from "./picture-command.js";
import { readStoredReport, reportPath, type StoredReport } from "./pr-report.js";
import { scanProse } from "./repo-prose.js";
import { promisesOf, TESTS_STILL_RUN } from "./verdict.js";

/**
 * `bsf acceptance --work-item W --commit C [--attempt N] [--pr N]`: the
 * acceptance judge, run by code.
 *
 * For every surface the change touched, it gathers the captures of it that
 * the roles recorded, and asks the model one question: would the person who
 * asked accept this as finished? The answer is stored with the work item's
 * reports, bound to the commit, where the verdict reads it. No agent runs
 * here, so no agent can talk it round.
 */

/** The biggest picture sent whole. The Messages API refuses a picture over 5 MB. */
export const MAX_IMAGE_BYTES = 3_500_000;

const IMAGE_TYPES: Readonly<Record<string, ImageInput["mediaType"]>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};
const VIDEO_EXT = new Set([".mp4", ".webm", ".mov", ".mkv"]);

/** What the item says the person asked for, agreed and left out. */
export interface ItemFacts {
  readonly id: string;
  readonly goal?: string | null;
  readonly pr?: number | null;
  readonly pipeline?: string;
  readonly promises?: readonly string[];
  readonly agreed?: { readonly left_out?: readonly string[] };
}

/** Everything the judge's step is given. Each part is read by the caller, so a test can hand it any. */
export interface AcceptanceEnv {
  readonly workItem: string;
  readonly commit: string;
  readonly attempt: number;
  readonly now: string;
  readonly item: ItemFacts | null;
  /** Every surface the picture knows a person sees or reads, started or not, with the owners' overrides. */
  readonly surfaces: readonly Surface[];
  /** True when the picture could not be read at all (the fault is already said in the step's log). */
  readonly pictureUnreadable?: boolean;
  /** Surfaces the picture found but could not place (no kind or no files), by name. */
  readonly couldNotPlace?: readonly string[];
  /** The files the change changed; null when that could not be read. */
  readonly changed: readonly string[] | null;
  /** The roles' stored reports for this commit. */
  readonly reports: readonly StoredReport[];
  /** What this step stored on an earlier attempt, when it did. */
  readonly previous: StoredAcceptance | null;
  /** The repo's own written rules, as text. */
  readonly rules: string;
  readonly promises: readonly string[];
  /** The bytes of a stored capture, or null when it is not there. */
  readonly readMedia: (commit: string | null, path: string) => Promise<Buffer | null>;
  /** The model, or null when no key was given. */
  readonly complete: Complete | null;
  readonly model: string;
  /** The guardrail checks the verifier answered "not affected", for the second reader. Empty or absent: no second reading. */
  readonly notAffected?: readonly NotAffected[];
  /** The change's diff as text, for the second reader. */
  readonly diff?: string;
  /** Where to write progress as the judge goes, and the record it has written so far. Absent: nothing is written. */
  readonly progress?: { readonly start: JudgeProgress; readonly write: ProgressSink; readonly now: () => string };
}

export interface AcceptanceOutcome {
  readonly stored: StoredAcceptance;
  /** The report the verdict reads: each failed item is a blocking problem. */
  readonly report: StoredReport;
  /** One line for the job log. */
  readonly line: string;
}

const same = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * What the picture says a named surface is, from the code (the picture
 * agent's `evidence`, carried on the stored surface but not on the `Surface`
 * type every other reader uses). Undefined when the picture does not name
 * this surface or says nothing about it: the judge is then given no claim to
 * check a capture against, exactly as before this field existed.
 */
function surfaceEvidence(env: AcceptanceEnv, name: string): string | undefined {
  const found = env.surfaces.find((s) => same(s.name, name));
  const ev = (found as { evidence?: string } | undefined)?.evidence;
  return ev === undefined || ev.trim() === "" ? undefined : ev;
}

const TEXT_BYTES = 60_000;

/** One stored capture, turned into what the judge can be shown. */
async function bodyOf(env: AcceptanceEnv, report: StoredReport, a: EvidenceArtifact): Promise<CaptureBody> {
  const ext = extname(a.file).toLowerCase();
  let file = a.file;
  if (VIDEO_EXT.has(ext)) {
    // A recording cannot be sent; its preview picture can.
    if (a.poster === undefined) return { type: "note", why: "a recording, and it has no preview picture to look at" };
    file = a.poster;
  }
  const kind = extname(file).toLowerCase();
  const bytes = await env.readMedia(report.media_commit, `${report.media_prefix}/${file}`).catch(() => null);
  if (bytes === null) return { type: "note", why: "the file is not in the factory's storage" };
  const image = IMAGE_TYPES[kind];
  if (image !== undefined) {
    return bytes.length > MAX_IMAGE_BYTES
      ? { type: "note", why: `the picture is ${Math.round(bytes.length / 1_000_000)} MB, too big to send` }
      : { type: "image", mediaType: image, base64: bytes.toString("base64") };
  }
  // Anything with a zero byte in it is not text.
  const head = bytes.subarray(0, 4096);
  if (head.includes(0)) return { type: "note", why: `a ${kind === "" ? "binary" : kind.slice(1)} file, which can be shown only as a picture or as text` };
  return { type: "text", text: bytes.subarray(0, TEXT_BYTES).toString("utf8"), cut: bytes.length > TEXT_BYTES };
}

/** A capture the role looked at and gave no surface to. */
const untaggedViewed = (a: EvidenceArtifact): boolean => a.observed !== "not_viewed" && (a.surface === undefined || a.surface.trim() === "");

/**
 * The captures of one surface, from the roles' reports, with a capture of the existing output beside each when one was named.
 *
 * A capture is matched to a surface by the surface the role tagged it with. A role that tagged none
 * still looked at the change, so when nothing is tagged to this surface and `useUntagged` is set,
 * the untagged captures that were looked at are used, and marked as untagged for the judge.
 */
async function capturesFor(
  env: AcceptanceEnv,
  surface: string,
  mine: (a: EvidenceArtifact) => boolean = (a) => a.surface !== undefined && same(a.surface, surface),
  useUntagged = false,
): Promise<{ captures: LoadedCapture[]; where: CaptureLocation[] }> {
  const captures: LoadedCapture[] = [];
  const where: CaptureLocation[] = [];
  const seen = new Set<string>();
  let untagged = false;
  const add = async (report: StoredReport, a: EvidenceArtifact, comparison: boolean): Promise<void> => {
    const key = `${report.role}/${a.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    captures.push({
      role: report.role, id: a.id, file: a.file, kind: a.kind, observed: a.observed, route: a.route, viewport: a.viewport, check: a.check,
      line: a.line, comparison, body: await bodyOf(env, report, a), ...(untagged && !comparison ? { untagged: true } : {}),
    });
    where.push({ surface, role: report.role, file: a.file, route: a.route, media_commit: report.media_commit, media_prefix: report.media_prefix });
  };
  const gather = async (pick: (a: EvidenceArtifact) => boolean): Promise<void> => {
    for (const r of env.reports) {
      const list = r.manifest?.artifacts ?? [];
      for (const a of list.filter(pick)) {
        await add(r, a, false);
        const other = a.compare === undefined ? undefined : list.find((x) => x.id === a.compare);
        if (other !== undefined) await add(r, other, true);
      }
    }
  };
  await gather(mine);
  // Every capture of the commit that may show this surface is looked at, not only the tagged
  // ones: one poor tagged recording must never hide another role's good screenshots.
  if (useUntagged) {
    untagged = true;
    await gather(untaggedViewed);
  }
  // What was looked at first, so a cap never drops it.
  captures.sort((x, y) => Number(x.comparison) - Number(y.comparison) || Number(y.observed !== "not_viewed") - Number(x.observed !== "not_viewed"));
  return { captures, where };
}

const LOOKED_AT_NOTHING = "Nothing here was looked at";

/** Why nothing was judged, in plain words, for the case where the picture matched no file and nothing was captured. */
function nothingSeenNote(env: AcceptanceEnv, known: number, changed: number): string {
  if (env.pictureUnreadable === true) {
    return `${LOOKED_AT_NOTHING}: the picture of this repo could not be read, and no role captured anything of this change.`;
  }
  if (known > 0) {
    return `${LOOKED_AT_NOTHING}: this change touches no surface that a person sees or reads (${changed} file${changed === 1 ? "" : "s"} changed).`;
  }
  const unplaced = env.couldNotPlace ?? [];
  if (unplaced.length > 0) {
    return `${LOOKED_AT_NOTHING}: the picture of this repo names ${unplaced.map((n) => `"${n}"`).join(", ")} but does not say which files make ${unplaced.length === 1 ? "it" : "them"}, and no role captured anything of this change.`;
  }
  return `${LOOKED_AT_NOTHING}: the picture of this repo names nothing that a person sees or reads, and no role captured anything of this change.`;
}

/**
 * The surfaces the roles captured something of, for a change the picture could not match to a surface.
 * A capture names its own surface when the role said which; the rest are taken together as one.
 */
function capturedSurfaces(env: AcceptanceEnv): { name: string; kind: Surface["kind"]; mine: (a: EvidenceArtifact) => boolean }[] {
  const seen = env.reports.flatMap((r) => r.manifest?.artifacts ?? []).filter((a) => a.observed !== "not_viewed");
  const out: { name: string; kind: Surface["kind"]; mine: (a: EvidenceArtifact) => boolean }[] = [];
  for (const a of seen) {
    const name = a.surface === undefined || a.surface.trim() === "" ? UNNAMED_SURFACE : a.surface.trim();
    if (out.some((o) => same(o.name, name))) continue;
    const known = env.surfaces.find((s) => same(s.name, name));
    out.push({
      name, kind: known?.kind ?? "other",
      mine: name === UNNAMED_SURFACE ? (x) => x.surface === undefined || x.surface.trim() === "" : (x) => x.surface !== undefined && same(x.surface, name),
    });
  }
  return out;
}

/** The name given to captures that say no surface of their own. */
export const UNNAMED_SURFACE = "what this change shows";

/** What an attempt is asked about from before. */
export function earlierFor(previous: StoredAcceptance | null, commit: string): EarlierProblem[] {
  if (previous === null) return [];
  if (previous.commit === commit) return [...(previous.earlier_asked ?? [])];
  return previous.status === "judged" ? openProblems(previous) : [...(previous.earlier_asked ?? [])];
}

const skipped = (env: AcceptanceEnv, note: string): StoredAcceptance => ({ status: "skipped", commit: env.commit, attempt: env.attempt, note });

/** A stored report that fails the change on each of the problems, and passes it on none. */
function reportOf(env: AcceptanceEnv, stored: StoredAcceptance, problems: readonly Problem[]): StoredReport {
  return {
    role: ACCEPTANCE_ROLE,
    attempt: env.attempt,
    commit: env.commit,
    report: { schema: "pr-report/2", summary: [], blocks: [], ...(problems.length === 0 ? {} : { problems }) },
    media_commit: null,
    media_prefix: "",
    inline: {},
    problems: [],
    ...(stored.status === "fault" && stored.note !== undefined ? { faults: [stored.note] } : {}),
    acceptance: stored,
    stored_at: env.now,
  };
}

/**
 * Judge what a change made.
 *
 * Skipped, with the reason, when the change touches no surface that a person
 * sees. A surface the change touched and nobody captured fails the change
 * without asking the model: there is nothing to judge. When the model cannot
 * be reached or its answer does not fit, the call is made again (see
 * `askJudge`); if it still fails, the result is a fault of the factory's, and
 * is never taken for a pass.
 */
export async function runAcceptance(env: AcceptanceEnv): Promise<AcceptanceOutcome> {
  const judged = await judgeChange(env);
  const asked = env.notAffected ?? [];
  if (asked.length === 0) return judged;
  // The second reader never changes whether the change passes: it only adds flags, and says so when it could not be reached.
  const second = await readSecondTime(env.complete, { diff: env.diff ?? "", asked }, (tokensIn, tokensOut) => priceRequest(env.model, { tokensIn, tokensOut, cacheRead: 0, cacheWrite: 0 }));
  const stored: StoredAcceptance = { ...judged.stored, second_reader: second };
  const said =
    second.status === "unreachable"
      ? `the second reader could not be reached, so ${asked.length} "not affected" answer${asked.length === 1 ? " was" : "s were"} not double-checked`
      : second.flags.length === 0
        ? `the second reader agreed with all ${asked.length} "not affected" answer${asked.length === 1 ? "" : "s"}`
        : `the second reader disagreed with ${second.flags.length} of ${asked.length} "not affected" answer${asked.length === 1 ? "" : "s"}`;
  return { stored, report: { ...judged.report, acceptance: stored }, line: `${judged.line}; ${said}` };
}

async function judgeChange(env: AcceptanceEnv): Promise<AcceptanceOutcome> {
  const done = (stored: StoredAcceptance, problems: readonly Problem[], line: string): AcceptanceOutcome => ({ stored, report: reportOf(env, stored, problems), line });
  const fault = (reason: string, extra: Partial<StoredAcceptance> = {}): AcceptanceOutcome => {
    const note = faultSentence(reason);
    return done({ status: "fault", commit: env.commit, attempt: env.attempt, note, ...extra }, [], note);
  };

  if (env.changed === null) return fault("it could not read which files the change touched");
  const known = env.surfaces.filter((s) => s.kind !== "none");
  let touched: { name: string; kind: Surface["kind"] }[] = touchedSurfaces(env.surfaces, env.changed);
  // Whether a change is judged never depends on whether the picture could start the app:
  // when the picture names no surface this change touches, what the roles captured is judged as it stands.
  let byCaptures = false;
  let found: { name: string; kind: Surface["kind"]; mine: (a: EvidenceArtifact) => boolean }[] = [];
  if (touched.length === 0) {
    found = capturedSurfaces(env);
    if (found.length === 0) {
      const note = nothingSeenNote(env, known.length, env.changed.length);
      return done(skipped(env, note), [], note);
    }
    byCaptures = true;
    touched = found;
  }

  const inputs: SurfaceInput[] = [];
  const locations: CaptureLocation[] = [];
  const nothing: { surface: string; kind: Surface["kind"] }[] = [];
  for (const s of touched) {
    const got = await capturesFor(env, s.name, found.find((f) => f.name === s.name)?.mine, !byCaptures);
    if (got.captures.length === 0) nothing.push({ surface: s.name, kind: s.kind });
    else {
      const evidence = surfaceEvidence(env, s.name);
      inputs.push({ name: s.name, kind: s.kind, captures: got.captures, ...(evidence === undefined ? {} : { evidence }) });
    }
    locations.push(...got.where);
  }
  // No capture, no judgement: that is the change's to fix, and the next attempt is told so.
  const uncaptured = nothing.map((n) => ({
    surface: n.surface,
    kind: n.kind,
    accept: false,
    problems: [{ what: `Nothing was captured of this ${kindWords(n.kind)}, so nobody has looked at what the change made.`, where: n.surface }],
  }));
  const earlier = earlierFor(env.previous, env.commit).filter((e) => inputs.some((i) => same(i.name, e.surface)) || e.surface === "");
  const ask: Ask = {
    commit: env.commit,
    attempt: env.attempt,
    surfaces: inputs.map((i) => ({ name: i.name, kind: i.kind })),
    earlier: earlier.map((e) => ({ what: e.what })),
  };

  let result: StoredAcceptance["result"];
  let cost: number | null = null;
  if (inputs.length > 0) {
    if (env.complete === null) return fault("no key for the model was given to this step (ANTHROPIC_API_KEY)", { earlier_asked: earlier });
    // What the judge will look at, written before the question is put: the page shows it while the model reads.
    let live = env.progress?.start;
    const publish = async (next: JudgeProgress): Promise<void> => {
      live = next;
      await env.progress?.write(next).catch(() => undefined);
    };
    if (live !== undefined && env.progress !== undefined) {
      const shown = inputs.map((i) => ({ name: i.name, kind: kindWords(i.kind), shown: i.captures.map((c) => c.file) }));
      live = askingProgress(live, shown, env.progress.now());
    }
    const request = judgeRequest({
      commit: env.commit, attempt: env.attempt, goal: env.item?.goal ?? null, promises: env.promises,
      leftOut: env.item?.agreed?.left_out ?? [], rules: env.rules, surfaces: inputs, earlier,
    });
    const judged = await askJudge(env.complete, request, ask, async (n, of) => {
      if (live !== undefined && env.progress !== undefined) await publish(callProgress(live, n, of, env.progress.now()));
    });
    cost = priceRequest(env.model, { tokensIn: judged.tokensIn, tokensOut: judged.tokensOut, cacheRead: 0, cacheWrite: 0 });
    if (!judged.ok) return fault(`${judged.reason} (asked ${judged.calls} times)`, { earlier_asked: earlier, cost_usd: cost });
    result = judged.result;
  } else {
    result = { schema: "acceptance/1", commit: env.commit, attempt: env.attempt, surfaces: [], earlier: [] };
  }
  const full = { ...result, surfaces: [...result.surfaces, ...uncaptured] };
  const files: Record<string, string[]> = {};
  for (const l of locations) (files[l.surface] ??= []).push(l.file);
  const failed = failedOf(full, files, earlier);
  const stored: StoredAcceptance = {
    status: "judged", commit: env.commit, attempt: env.attempt, result: full, earlier_asked: earlier, captures: locations, cost_usd: cost,
  };
  const verdict =
    failed.length === 0
      ? `the person who asked would accept what the change made (${full.surfaces.length} surface${full.surfaces.length === 1 ? "" : "s"} looked at)`
      : `the person who asked would not accept it: ${failed.length} problem${failed.length === 1 ? "" : "s"}`;
  const how = byCaptures ? `${env.pictureUnreadable === true ? "The picture of this repo could not be read" : "The picture of this repo names no surface these files belong to"}, so the judge looked at what was captured instead. ` : "";
  return done(stored, asProblems(failed), `${how}${verdict}`);
}

/** The change's files as one diff text, each file under its name. A file with no diff (binary, or too big) says so. */
export function diffText(files: readonly { readonly filename: string; readonly status?: string; readonly patch?: string }[]): string {
  return files.map((f) => `--- ${f.filename} (${f.status ?? "changed"})\n${f.patch ?? "(no diff is available for this file)"}`).join("\n\n");
}

/** The repo's own written rules, as text, from a checkout of the default branch. */
export async function rulesText(root: string): Promise<string> {
  let policy: Policy | null = null;
  try {
    policy = await loadPolicy(new DiskLoader(root));
  } catch {
    policy = null;
  }
  const scan = scanProse(root, policy);
  const out: string[] = [];
  let used = 0;
  for (const d of [...scan.docs.filter((x) => x.load === "always"), ...scan.docs.filter((x) => x.load === "on_demand")]) {
    if (used >= MAX_RULES_TEXT) break;
    const file = join(root, d.path);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8").slice(0, Math.min(8000, MAX_RULES_TEXT - used));
    used += text.length;
    out.push(`### ${d.path}\n${text}`);
  }
  return out.join("\n\n");
}

/** What the command needs from the outside. */
export interface AcceptanceDeps {
  readonly gh: GitHub;
  readonly root: string;
  readonly now: string;
  readonly model: string;
  readonly complete: Complete | null;
}

/**
 * Run the judge for a work item's commit and store what it found.
 *
 * @returns the exit code: 0 when the change was judged or there was nothing to judge, 1 when the check could not run
 */
export async function acceptanceCommand(args: Readonly<Record<string, string | boolean>>, deps: AcceptanceDeps, out: (line: string) => void = (l) => process.stdout.write(`${l}\n`)): Promise<number> {
  const workItem = typeof args["work-item"] === "string" ? args["work-item"] : "";
  const commit = typeof args["commit"] === "string" ? args["commit"] : "";
  if (workItem === "" || commit === "") {
    out("usage: bsf acceptance --work-item W --commit C [--attempt N] [--pr N]");
    return 2;
  }
  const store = new FactoryStore(deps.gh);
  const media = new FactoryStore(deps.gh, MEDIA_REF);
  const item = await store.data.readJson<ItemFacts>(workItemPath(workItem)).catch(() => null);
  const prArg = Number(args["pr"]);
  const pr = Number.isInteger(prArg) && prArg > 0 ? prArg : typeof item?.pr === "number" ? item.pr : null;
  const reports: StoredReport[] = [];
  for (const role of ["verifier", "builder", "hardener"]) {
    const r = await readStoredReport(store, workItem, role).catch(() => null);
    if (r !== null && (r.commit === undefined || r.commit === commit)) reports.push(r);
  }
  const previous = (await readStoredReport(store, workItem, ACCEPTANCE_ROLE).catch(() => null))?.acceptance ?? null;
  const ctx = await loadContext(contextSource(store, deps.root), deps.now).catch(ifBroken("the picture of the repo", null, "The judge looks at what the roles captured instead."));
  const changed = pr === null ? null : await deps.gh.pullFiles(pr).then((f) => f.map((x) => x.filename)).catch(() => null);
  const attemptArg = Number(args["attempt"]);
  const attempt = Number.isInteger(attemptArg) && attemptArg > 0 ? attemptArg : Math.max(1, (previous?.attempt ?? 0) + (previous !== null && previous.commit !== commit ? 1 : 0));
  const promises = item === null ? [] : (await promisesOf(store, { ...item, id: workItem }).catch(() => item.promises ?? [])).filter((p) => p !== TESTS_STILL_RUN && !isAnyGuardrailCheck(p));
  const notAffected = notAffectedOf(reports.find((r) => r.role === "verifier")?.report.answers ?? []);
  const files = notAffected.length === 0 || pr === null ? [] : await deps.gh.pullFiles(pr).catch(() => []);
  // Progress is a courtesy to the page: a write that fails never fails the judge.
  const started = startedProgress(workItem, commit, attempt, deps.now);
  const write: ProgressSink = async (p) => {
    await store.put([{ path: judgePath(workItem), content: json(p) }], `judge ${workItem}: ${p.state}`);
  };
  await write(started).catch(() => undefined);
  const outcome = await runAcceptance({
    progress: { start: started, write, now: () => new Date().toISOString() },
    notAffected, diff: diffText(files),
    workItem, commit, attempt, now: deps.now, item, surfaces: ctx?.lookAt ?? [], pictureUnreadable: ctx === null,
    couldNotPlace: (ctx?.picture?.unproven ?? []).filter((u) => u.kind === undefined || u.paths === undefined || u.paths.length === 0).map((u) => u.name), changed, reports, previous,
    rules: await rulesText(deps.root).catch(() => ""), promises, complete: deps.complete, model: deps.model,
    readMedia: async (at, path) => {
      if (at === null) return null;
      const b64 = await media.data.readBase64At(at, path);
      return b64 === null ? null : Buffer.from(b64, "base64");
    },
  });
  // The last progress record goes in the same commit as the answer, so the page never shows one without the other.
  const last = (await store.data.readJson<JudgeProgress>(judgePath(workItem)).catch(() => null)) ?? started;
  const final = finishedProgress(last.commit === commit ? last : started, outcome.stored, new Date().toISOString());
  await store.put(
    [
      { path: reportPath(workItem, ACCEPTANCE_ROLE), content: json(outcome.report) },
      { path: judgePath(workItem), content: json(final) },
    ],
    `acceptance for ${workItem}`,
  );
  out(`${workItem}: ${outcome.line}`);
  return outcome.stored.status === "fault" ? 1 : 0;
}

/**
 * Put the capture files a failed attempt names in the builder's folder, and
 * say in the record where each one is, so the builder can look at them.
 *
 * @param text - the stored record of what failed (`gate-failures.json`)
 * @param dir - where the files go
 * @param read - the bytes of a stored capture, or null when it is gone
 * @param write - puts a file in the folder
 * @returns the record to write, and what was written or could not be fetched
 */
export async function withCaptureFiles(
  text: string,
  dir: string,
  read: (commit: string, path: string) => Promise<Buffer | null>,
  write: (path: string, bytes: Buffer) => void,
): Promise<{ readonly text: string; readonly wrote: readonly string[]; readonly missed: readonly string[] }> {
  let doc: { acceptance?: { items?: Record<string, unknown>[] } };
  try {
    doc = JSON.parse(text) as typeof doc;
  } catch {
    return { text, wrote: [], missed: [] };
  }
  const wrote: string[] = [];
  const missed: string[] = [];
  const target = dir.replace(/\/+$/, "");
  for (const item of doc.acceptance?.items ?? []) {
    const cap = item["capture"] as { name?: string; media_commit?: string | null; media_path?: string } | undefined;
    if (cap?.name === undefined || cap.media_commit == null || cap.media_path === undefined) continue;
    const path = `${target}/${cap.name}`;
    const bytes = await read(cap.media_commit, cap.media_path).catch(() => null);
    if (bytes === null) {
      item["file_missing"] = "the capture could not be fetched from the factory's storage";
      missed.push(cap.name);
      continue;
    }
    if (!wrote.includes(path)) write(path, bytes);
    item["file"] = path;
    wrote.push(path);
  }
  return { text: `${JSON.stringify(doc, null, 2)}\n`, wrote, missed };
}
