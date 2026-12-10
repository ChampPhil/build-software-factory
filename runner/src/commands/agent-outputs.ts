import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contradictions, isGuardrailCheck, unexplainedEvidence, type Problem, type PromiseAnswer } from "@bsf/shared";
import { validate, type SchemaName } from "../lib/schema.js";
import { plainErrors } from "../lib/plain-errors.js";
import { checkManifest, parseManifest, recordedNotHolding, MANIFEST_PATH } from "../lib/evidence-manifest.js";
import { REPORT_DIRS } from "../lib/agent-dirs.js";
import { checkBreakdownDir, changedSince } from "./breakdown.js";
import { checkBriefDir } from "./brief.js";
import { filesOf, type PrReport } from "./pr-report.js";
import { checkRound, type Focus } from "./setup-round.js";
import { sandboxCheck } from "./sandbox-check.js";
import { inadequacyProblems } from "./sandbox.js";
import { specCheckProblems } from "./spec-check.js";
import { triageProblems } from "./run-lifecycle.js";
import { scoreProblems } from "./role-steps.js";
import { walkthroughCheckCommand } from "./sandbox-cli.js";
import { checkSurfaces, diskRepo, isCatchAll, loadContext, snapshotReader, type DraftSurface } from "../lib/picture.js";
import { ifBroken } from "../lib/factory-fault.js";
import { GUARDRAILS_PATH, listFromText, unsyncedProofs, type GuardrailList } from "../lib/guardrails.js";
import { missingCaptures, touchedSurfaces, type SurfaceRef } from "../lib/acceptance.js";
import { listFiles, SURFACE_KINDS } from "../lib/surfaces.js";
import type { SpecLike } from "./spec-gate.js";
import type { Journey } from "./setup-shapes.js";
import { proposalProblems } from "./guardrail-finder.js";

/**
 * Every JSON file an agent writes, in one table.
 *
 * Agents write their output into a folder (`/tmp/gh-aw/agent/bsf`). Most of it
 * used to be checked only after the agent had gone, so one wrong field threw
 * the whole file away and nobody could fix it. Now each file is registered
 * here with who writes it, where, the schema it must match, and the extra
 * rules the command that stores or uses it applies (the same functions, not
 * copies). `bsf check --role R` runs every file the role has written through
 * this table before the role may finish.
 *
 * A prompt that tells an agent to write a new JSON file must add it here; a
 * test reads every prompt and fails when it does not.
 */

export const AGENT_ROOT = "/tmp/gh-aw/agent/bsf";

/** The roles that write files, as `bsf check --role` names them. */
export const OUTPUT_ROLES = ["builder", "hardener", "verifier", "briefer", "spec", "triage", "scorer", "picture", "guardrail-finder", "setup", "walkthrough"] as const;
export type OutputRole = (typeof OUTPUT_ROLES)[number];

/** One thing wrong with a file, ready to print. */
export interface Fault {
  /** The file, relative to the root. */
  readonly file: string;
  /** What is wrong, in plain words, naming the part of the file when there is one. */
  readonly what: string;
}

/** What a check is given. */
interface Ctx {
  /** The surfaces this change touches; read from the picture of the repo and the checkout unless a test says. */
  readonly touched: () => Promise<readonly SurfaceRef[]>;
  /** The files this branch changed against the default branch, or null when that cannot be told. */
  readonly changed: () => string[] | null;
  /** The repository's guardrail list, as the checkout holds it. */
  readonly guardrails: () => GuardrailList;
  readonly root: string;
  readonly role: OutputRole;
  /** The file, relative to the root. */
  readonly rel: string;
  /** The file's folder (the report folder for a report). */
  readonly dir: string;
  readonly abs: string;
}

/** How a role's breakdowns are held to account, when its report names them. */
type Breakdowns = "own" | "brief" | "none";

interface Spot {
  readonly path: string;
  /** More files the same check covers, when one check reads them together. */
  readonly also?: readonly string[];
  /** The check reads the files itself; the main file is not parsed as one JSON document. */
  readonly own?: boolean;
  /** The rules run even when the role has written no such file: what is missing is the news. */
  readonly always?: boolean;
  /** For a report: how its breakdowns are checked. */
  readonly breakdowns?: Breakdowns;
  /** For a report: it must answer every promise the work item carries (read from `spec.json`). */
  readonly answersEveryPromise?: boolean;
  /** For a report: code a formal guardrail covers changed and its proof did not, so the report must say the proof still holds. */
  readonly proofSync?: boolean;
}

export interface OutputSpec {
  /** A short name for the kind of file. */
  readonly id: string;
  /** What the file is for, one line. */
  readonly about: string;
  /** Where each role writes it, relative to the root. */
  readonly spots: Readonly<Partial<Record<OutputRole, Spot>>>;
  /** The shared schema it must match, when it has one. */
  readonly schema?: SchemaName;
  /** The exact shape, printed under every problem so a writer can fix it without reading anything else. */
  readonly shape: string;
  /** More shape hints for a part of the file, by JSON pointer prefix. The longest match is printed. */
  readonly hints?: Readonly<Record<string, string>>;
  /** The rules the command that stores or uses the file applies on top of the schema. */
  readonly rules?: (doc: unknown, ctx: Ctx) => Promise<readonly string[]> | readonly string[];
}

const REPORT_SHAPE = `{
  "schema": "pr-report/2",
  "summary": ["what changed, one to three short lines"],
  "blocks": [{ "type": "file", "file": "files/after.png", "caption": "what it shows" }],
  "focus": [{ "title": "what to notice", "detail": "why" }],
  "answers": [
    { "promise": "<copied as written>", "answer": "holds", "seen": "directly", "evidence": "what you did and saw" },
    { "promise": "<copied as written>", "answer": "broken", "why": "why it is not true" },
    { "promise": "<copied as written>", "answer": "not_checked", "why": "what was missing" }
  ],
  "problems": [{ "what": "...", "where": "...", "expected": "...", "observed": "...", "promise": "<if about one>", "files": ["files/x.png"], "blocks": true, "next": "retry" }],
  "technical": "technical.md",
  "conceptual": "conceptual.md"
}`;

const ANSWER_HINT =
  'Each answer is exactly one of: { "promise", "answer": "holds", "seen": "directly" or "tests", "evidence": "what you did and saw", "files"? } or { "promise", "answer": "broken", "why", "files"? } or { "promise", "answer": "not_checked", "why" }. "why" belongs to broken and not_checked; "evidence" and "seen" belong to holds.';
const PROBLEM_HINT =
  'Each problem is { "what", "where"?, "expected"?, "observed"?, "promise"?, "files"?, "blocks": true or false, "next": "retry" or "needs_person", "need": required when next is "needs_person" }. "next" is just the word, never an object.';

/** A file's text, or null when it is not there. */
const readIf = (abs: string): string | null => (existsSync(abs) ? readFileSync(abs, "utf8") : null);

const readJson = (abs: string): { readonly doc: unknown } | { readonly bad: string } => {
  try {
    return { doc: JSON.parse(readFileSync(abs, "utf8")) };
  } catch (e) {
    return { bad: `it is not valid JSON (${(e as Error).message})` };
  }
};

/**
 * A guardrail check answered "not checked" is sent back once.
 *
 * Seen live: with 45 minutes to work, a verifier spent 29 seconds, skipped
 * three guardrail checks because "the change does not touch that code", and
 * the pull request stopped for a person. A guardrail check is owed on every
 * change, so the first report that skips one is refused with that said. The
 * second is taken as it is: by then the agent has either driven the check or
 * said what truly stopped it, and a real gap must still be able to reach a person.
 */
export function guardrailChecksSkipped(answers: readonly PromiseAnswer[], dir: string): string | null {
  const skipped = answers.filter((a) => a.answer === "not_checked" && isGuardrailCheck(a.promise));
  if (skipped.length === 0) return null;
  // Kept beside the report, so the check a later step runs on the same folder sees it was asked.
  const asked = join(dir, ".guardrail-checks-asked");
  if (existsSync(asked)) return null;
  writeFileSync(asked, "");
  return `${skipped.length} guardrail check${skipped.length === 1 ? " is" : "s are"} answered "not_checked". A guardrail check is owed on every change, whatever the change touched, so "this change does not touch that code" is not a reason. Do each one now in the running app, exactly as its steps say, and answer holds or broken. If something you need is truly missing after you tried, keep "not_checked", say in "why" what you did and what stopped you, and check the report again`;
}

/** The checks a report gets on top of its schema. */
async function reportRules(doc: unknown, ctx: Ctx): Promise<readonly string[]> {
  const out: string[] = [];
  const r = doc as Partial<PrReport>;
  const spot = REGISTRY.find((s) => s.id === "pr-report")?.spots[ctx.role];
  const answers: readonly PromiseAnswer[] = Array.isArray(r.answers) ? (r.answers as PromiseAnswer[]) : [];
  const problems: readonly Problem[] = Array.isArray(r.problems) ? (r.problems as Problem[]) : [];
  for (const p of contradictions(answers, problems)) {
    out.push(`the promise "${p.slice(0, 80)}" is answered "holds" and also named by a problem that blocks the change. Say which is true: change the answer to "broken", or remove the blocking problem`);
  }
  // Evidence recorded as not holding is a failed check; the report has to say why.
  const manifestFile = join(ctx.dir, "evidence", "manifest.json");
  if (existsSync(manifestFile)) {
    const parsed = parseManifest(readFileSync(manifestFile, "utf8"));
    if (!parsed.ok) out.push(`the evidence record ${manifestFile.replace(`${ctx.root}/`, "")} is not valid: ${parsed.errors.slice(0, 3).join("; ")}`);
    else {
      for (const p of unexplainedEvidence(recordedNotHolding(parsed.manifest), answers, problems)) {
        out.push(`${p.files?.[0] ?? "a file"} was recorded as not holding ("${p.what.slice(0, 80)}"), and nothing in the report says why. Add a "broken" answer or a problem whose "files" names it`);
      }
    }
  }
  // Every file it points at has to exist in its folder; `@role/file` points at another role's.
  if (Array.isArray(r.blocks)) {
    for (const f of filesOf(r as PrReport)) {
      if (!existsSync(join(ctx.dir, f))) out.push(`it names ${f}, which is not in ${ctx.dir.replace(`${ctx.root}/`, "")}/. Write the file, or take it out of the report`);
    }
  }
  if (spot?.answersEveryPromise === true) {
    const promises = promisesOf(ctx.root);
    const said = new Set(answers.map((a) => a.promise.trim().replace(/\s+/g, " ").toLowerCase()));
    for (const p of promises) {
      if (!said.has(p.trim().replace(/\s+/g, " ").toLowerCase())) out.push(`the promise "${p.slice(0, 120)}" has no answer. Add one: holds, broken or not_checked`);
    }
  }
  if (spot?.answersEveryPromise === true) {
    const said = guardrailChecksSkipped(answers, ctx.dir);
    if (said !== null) out.push(said);
  }
  if (spot?.proofSync === true) out.push(...proofSyncProblems(r.focus ?? [], ctx));
  const mode = spot?.breakdowns ?? "none";
  if (mode === "own") for (const p of checkBreakdownDir(ctx.dir, changedSince(null))) out.push(`the breakdowns fall short: ${p}`);
  if (mode === "brief") for (const p of checkBriefDir(ctx.dir, join(ctx.root, "brief-context"))) out.push(`the briefing is incomplete: ${p}`);
  return out;
}

/**
 * Code a formal guardrail covers changed, and its proof did not.
 *
 * The change may be right (the proof still holds as it is) or the proof may
 * be stale. Only the one who made it can say which, so each case is listed
 * and the report must say it: a key thing to focus on whose title starts
 * "Proof still holds" and which names the guardrail and why. Changing the proof
 * in the same pull request is the other way to clear it.
 */
function proofSyncProblems(focus: readonly { readonly title?: string; readonly detail?: string }[], ctx: Ctx): readonly string[] {
  const list = ctx.guardrails();
  if (!list.guardrails.some((g) => g.kind === "formal" && g.status === "active")) return [];
  const changed = ctx.changed();
  if (changed === null || changed.length === 0) return [];
  const said = focus
    .filter((f) => (f.title ?? "").trim().toLowerCase().startsWith("proof still holds"))
    .map((f) => `${f.title ?? ""} ${f.detail ?? ""}`.toLowerCase());
  const out: string[] = [];
  for (const u of unsyncedProofs(list, changed)) {
    if (said.some((t) => t.includes(u.guardrail.title.toLowerCase()) || t.includes(u.guardrail.id.toLowerCase()))) continue;
    const files = u.files.slice(0, 3).join(", ") + (u.files.length > 3 ? ` and ${u.files.length - 3} more` : "");
    out.push(
      `${files} is covered by the proof "${u.guardrail.title}", and nothing in that proof (${u.guardrail.spec ?? ""}) changed in this branch. ` +
        `If the proof still holds, add a key thing to focus on whose title starts "Proof still holds" and whose text names "${u.guardrail.title}" and says why. ` +
        "If it does not hold, change the proof in this pull request",
    );
  }
  return out;
}

/** The promises the work item carries, as `spec.json` (the verifier's input) lists them. */
function promisesOf(root: string): readonly string[] {
  const file = join(root, "spec.json");
  if (!existsSync(file)) return [];
  const read = readJson(file);
  if ("bad" in read) return [];
  const p = (read.doc as { promises?: unknown })?.promises;
  return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
}

/** The work item's pipeline, from the input file the spec role is handed. Product work when it cannot be read. */
function pipelineOf(root: string): string {
  for (const name of ["work-item.json", "spec.json"]) {
    const file = join(root, name);
    if (!existsSync(file)) continue;
    const read = readJson(file);
    if ("doc" in read) {
      const p = (read.doc as { pipeline?: unknown } | null)?.pipeline;
      if (typeof p === "string") return p;
    }
  }
  return "product_work";
}

/** The setup round's own check (what `bsf setup submit` runs), without counting an attempt. */
function setupRules(_doc: unknown, ctx: Ctx): readonly string[] {
  const dir = dirname(ctx.abs);
  const briefPath = join(dir, "amend.json");
  if (!existsSync(briefPath)) return [];
  const read = readJson(briefPath);
  if ("bad" in read) return [];
  const brief = read.doc as { focus?: unknown; journeys?: unknown; skipped_sign_in?: unknown };
  const focus = brief.focus as Focus | undefined;
  if (focus === undefined) return [];
  const result = checkRound(focus, dir, {
    root: process.cwd(),
    saved: Array.isArray(brief.journeys) ? (brief.journeys as Journey[]) : [],
    skippedSignIn: Array.isArray(brief.skipped_sign_in) ? (brief.skipped_sign_in as string[]) : [],
  });
  // The report is checked on its own, with its exact shape; do not say it twice.
  return result.ok ? [] : result.problems.filter((p) => !p.startsWith("report/report.json"));
}

/** The table. Order is the order problems are printed in. */
export const REGISTRY: readonly OutputSpec[] = [
  {
    id: "pr-report",
    about: "the account of the work a person reads on the pull request",
    spots: {
      builder: { path: `${REPORT_DIRS.builder}/report.json`, breakdowns: "own", proofSync: true },
      hardener: { path: `${REPORT_DIRS.hardener}/report.json`, breakdowns: "own", proofSync: true },
      verifier: { path: `${REPORT_DIRS.verifier}/report.json`, answersEveryPromise: true },
      briefer: { path: `${REPORT_DIRS.briefer}/report.json`, breakdowns: "brief" },
      setup: { path: `${REPORT_DIRS.setup}/report.json`, breakdowns: "none" },
    },
    schema: "pr-report",
    shape: REPORT_SHAPE,
    hints: { "/answers": ANSWER_HINT, "/problems": PROBLEM_HINT },
    rules: reportRules,
  },
  {
    id: "evidence-record",
    about: "what a role kept as evidence, and whether each piece holds (written by `bsf evidence add`)",
    spots: {
      builder: { path: `${REPORT_DIRS.builder}/${MANIFEST_PATH}`, always: true },
      hardener: { path: `${REPORT_DIRS.hardener}/${MANIFEST_PATH}`, always: true },
      verifier: { path: `${REPORT_DIRS.verifier}/${MANIFEST_PATH}`, always: true },
    },
    schema: "evidence-manifest",
    shape: `{ "schema": "evidence-manifest/1", "artifacts": [{ "id", "kind", "file", "commit", "check", "observed": "holds" | "does_not_hold" | "informational" | "not_viewed", "route", "viewport", "line", "role", "surface", "compare" }] }. Write it with \`bsf evidence add\`, not by hand.`,
    rules: looked,
  },
  {
    id: "sandbox-report",
    about: "a check the sandbox could not exercise, and what it would need",
    spots: { builder: { path: "sandbox-report.json" }, verifier: { path: "sandbox-report.json" } },
    shape: '{ "role": "verifier", "needs": "what the sandbox lacks", "paths": ["files that would change"], "why": "which check it blocked" }',
    rules: (doc) => inadequacyProblems(doc),
  },
  {
    id: "spec",
    about: "the plan the builder is given",
    spots: { spec: { path: "spec.json" } },
    shape: "the spec object described in the spec role's instructions; `bsf spec check` says what it lacks",
    rules: async (doc, ctx) => specCheckProblems(doc as SpecLike, pipelineOf(ctx.root)),
  },
  {
    id: "triage",
    about: "whether the work item goes on, and why",
    spots: { triage: { path: "triage.json" } },
    shape: '{ "outcome": "proceed" | "needs_info" | "duplicate" | ..., "reason": "one or two sentences", "question": "for needs_info", "duplicate_of": "wi_... for duplicate" }',
    rules: (doc) => triageProblems(doc),
  },
  {
    id: "scores",
    about: "the scorer's grades, one record per run and criterion",
    spots: { scorer: { path: "scores.json" } },
    shape: '{ "scores": [{ "run": "run_...", "role": "builder", "area": "src/x", "criterion": "...", "score": 2, "tag": "from the rubric", "detail": "one sentence" }] }',
    rules: (doc) => scoreProblems(doc),
  },
  {
    id: "finder-proposals",
    about: "the guardrails the finder proposes for parts of the product that have none",
    spots: { "guardrail-finder": { path: "finder/proposals.json" } },
    shape: '{ "proposals": [{ "kind": "static" | "formal" | "runtime" | "prose", "title": "a few plain words", "rule": "what the code must keep or never do", "why": "what could go wrong without it", "scope": ["src/x/**"] }] }',
    rules: (doc) => proposalProblems(doc),
  },
  {
    id: "picture-draft",
    about: "the surfaces the picture agent found, and what it could not map",
    spots: { picture: { path: "picture/draft.json" } },
    shape: '{ "surfaces": [{ "kind", "name", "paths": [], "start", "sizes": null, "evidence", "proof": { "started": true, "command", "note" } }], "unproven": [{ "name", "kind", "paths": [], "evidence", "why" }], "not_mapped": [{ "what", "why" }] }',
    rules: (doc) => {
      const d = doc as { surfaces?: unknown; unproven?: unknown; not_mapped?: unknown } | null;
      if (d === null || typeof d !== "object") return ["it must be an object"];
      const out: string[] = [];
      for (const k of ["surfaces", "unproven", "not_mapped"] as const) {
        if (d[k] !== undefined && !Array.isArray(d[k])) out.push(`"${k}" must be a list`);
      }
      for (const u of Array.isArray(d.unproven) ? (d.unproven as unknown[]) : []) {
        const e = (u !== null && typeof u === "object" ? u : {}) as { name?: unknown; kind?: unknown; paths?: unknown };
        const name = typeof e.name === "string" ? e.name : "an entry";
        if (e.kind !== undefined && !(SURFACE_KINDS as readonly unknown[]).includes(e.kind)) out.push(`the unproven "${name}" has a kind that is not one of: ${SURFACE_KINDS.join(", ")}`);
        if (e.paths !== undefined && (!Array.isArray(e.paths) || e.paths.some((x) => typeof x !== "string" || isCatchAll(x)))) {
          out.push(`the unproven "${name}" must list the files that make it, not the whole repo or a whole folder`);
        }
        if ((e.kind === undefined) !== (e.paths === undefined)) {
          out.push(`the unproven "${name}" needs both a kind and its paths, or neither: a change to it is looked at only when both are there`);
        }
      }
      if (!Array.isArray(d.surfaces)) return out;
      const objects = (d.surfaces as unknown[]).filter((s): s is DraftSurface => s !== null && typeof s === "object" && Array.isArray((s as DraftSurface).paths));
      if (objects.length !== d.surfaces.length) out.push("every surface needs a name, a kind and a list of paths");
      for (const r of checkSurfaces(objects, listFiles(process.cwd())).rejected) {
        out.push(`the surface "${r.name}" would be thrown away: ${r.why}. Fix it, or move it under "unproven" with the real reason`);
      }
      return out;
    },
  },
  {
    id: "sandbox-manifest",
    about: "the sandbox, as a complete hypothesis",
    spots: { setup: { path: "setup/manifest.json" } },
    schema: "sandbox",
    shape: "the sandbox manifest described in the setup agent's instructions",
    rules: (_doc, ctx) => (existsSync(ctx.abs) ? sandboxCheck({ file: ctx.abs }).problems : []),
  },
  {
    id: "setup-round",
    about: "the setup round's other files: the journey list, one new journey, the recipe's journeys",
    spots: { setup: { path: "setup/journeys.json", also: ["setup/new-journey.json", "setup/recipe-journeys.json"], own: true } },
    shape: "the file the amend's focus asks for: journeys.json, new-journey.json or recipe-journeys.json",
    rules: setupRules,
  },
  {
    id: "walkthrough",
    about: "the account of every journey clicked through, and every runtime check answered, in the running app",
    spots: { walkthrough: { path: "walkthrough/report.json" } },
    shape: "the skeleton `bsf sandbox walkthrough-check --template` writes, with every FILL IN replaced",
    rules: (_doc, ctx) => {
      const lines: string[] = [];
      const rc = walkthroughCheckCommand({ draft: true, file: ctx.abs, dir: dirname(ctx.abs) }, (line, err) => {
        if (err) lines.push(line);
      });
      return rc === 0 ? [] : lines;
    },
  },
];

/**
 * The role that makes an output must have looked at it.
 *
 * For each surface of the repo the change touches (a kind of `none` is never
 * touched), there must be one capture of it, recorded with
 * `bsf evidence add --surface`, that was looked at. What a surface is, and what
 * its capture is, comes from the repo's picture, so this holds for any kind of repo.
 */
async function looked(doc: unknown, ctx: Ctx): Promise<readonly string[]> {
  const parsed = doc === null ? null : checkManifest(doc);
  const own = parsed?.ok === true ? parsed.manifest.artifacts.filter((a) => a.role === ctx.role) : [];
  return missingCaptures(await ctx.touched(), own, ctx.role);
}

/**
 * The surfaces the change in this checkout touches: the files it changed
 * against the default branch, matched to the picture's surfaces. When that
 * cannot be told (no history, no picture, no access), nothing is asked of the
 * role here, and the acceptance judge still looks at the stored result.
 */
export async function touchedHere(
  deps: { readonly changed?: () => string[] | null; readonly snapshotDir?: string } = {},
): Promise<readonly SurfaceRef[]> {
  try {
    const changed = (deps.changed ?? (() => changedSince(null)))();
    if (changed === null || changed.length === 0) return [];
    // Inside the agent's sandbox there is no token, by design: a trusted step left a read-only copy of the picture instead.
    let data = snapshotReader(deps.snapshotDir);
    if (data === null) {
      const repo = process.env["GITHUB_REPOSITORY"] ?? "";
      const token = process.env["GH_TOKEN"] ?? process.env["GITHUB_TOKEN"] ?? "";
      if (repo === "" || token === "") return [];
      const [{ GitHub }, { FactoryStore }] = await Promise.all([import("../lib/github.js"), import("../lib/store.js")]);
      const store = new FactoryStore(new GitHub({ repo }));
      data = (p) => store.data.read(p);
    }
    // A hook must never hold an agent for long: no answer in time is no answer.
    const ctx = await Promise.race([
      loadContext({ data, repo: diskRepo(process.cwd()) }, new Date().toISOString()),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000).unref()),
    ]);
    return ctx === null ? [] : touchedSurfaces(ctx.lookAt, changed);
  } catch (err) {
    ifBroken("the picture of the repo, to see which surfaces this change touches", [], "Nothing is asked of you here; the acceptance judge still looks at what was captured.")(err);
    return [];
  }
}

/** Which kinds of file a role writes. */
export function outputsOf(role: OutputRole): readonly { readonly spec: OutputSpec; readonly spot: Spot }[] {
  return REGISTRY.flatMap((spec) => {
    const spot = spec.spots[role];
    return spot === undefined ? [] : [{ spec, spot }];
  });
}

/** Every path the registry knows, for a test that reads the prompts. */
export function registeredPaths(): readonly string[] {
  return REGISTRY.flatMap((s) => Object.values(s.spots).flatMap((p) => [p.path, ...(p.also ?? [])]));
}

const longest = (hints: Readonly<Record<string, string>> | undefined, pointer: string): string | undefined => {
  let best: string | undefined;
  let bestLen = -1;
  for (const [prefix, text] of Object.entries(hints ?? {})) {
    if ((pointer === prefix || pointer.startsWith(`${prefix}/`)) && prefix.length > bestLen) {
      best = text;
      bestLen = prefix.length;
    }
  }
  return best;
};

/**
 * Check every registered file a role has written.
 *
 * A file the role has not written is not a problem here: a role may end
 * without writing some files by design (a quiet night, a step with nothing
 * to prove). Whether a file that was needed is missing is for the command
 * that stores it to say. A file that is there must be right.
 *
 * @param role - the role that is about to finish
 * @param root - the folder the role writes into
 * @returns every fault, each with what is wrong and the exact shape expected
 */
export async function checkRole(
  role: OutputRole,
  root: string = AGENT_ROOT,
  deps: {
    readonly touched?: () => Promise<readonly SurfaceRef[]>;
    readonly changed?: () => string[] | null;
    readonly guardrails?: () => GuardrailList;
  } = {},
): Promise<readonly (Fault & { readonly shape: string })[]> {
  const out: (Fault & { readonly shape: string })[] = [];
  for (const { spec, spot } of outputsOf(role)) {
    const abs = join(root, spot.path);
    const present = [spot.path, ...(spot.also ?? [])].some((f) => existsSync(join(root, f)));
    if (!present && spot.always !== true) continue;
    const add = (what: string, pointer?: string): void => {
      out.push({ file: spot.path, what, shape: (pointer === undefined ? undefined : longest(spec.hints, pointer)) ?? spec.shape });
    };
    // A check that reads its own files (the setup round) is not given one parsed document.
    const read = spot.own === true || !present ? { doc: null } : readJson(abs);
    if ("bad" in read) {
      add(read.bad);
      continue;
    }
    const ctx: Ctx = { root, role, rel: spot.path, dir: dirname(abs), abs, touched: deps.touched ?? touchedHere, changed: deps.changed ?? (() => changedSince(null)), guardrails: deps.guardrails ?? (() => listFromText(readIf(join(process.cwd(), GUARDRAILS_PATH)))) };
    if (spec.schema !== undefined && present) {
      const checked = validate(spec.schema, read.doc);
      if (!checked.ok) {
        // Group the sentences by the part of the file they are about, so the right hint is printed with each.
        for (const e of checked.errors) {
          const [sentence] = plainErrors([e], read.doc);
          if (sentence !== undefined && !out.some((o) => o.file === spot.path && o.what === sentence)) add(sentence, e.path);
        }
      }
    }
    for (const what of (await spec.rules?.(read.doc, ctx)) ?? []) add(what);
  }
  return out;
}

/** The faults as the text a person or an agent reads. */
export function formatFaults(faults: readonly (Fault & { readonly shape: string })[]): string {
  const shapes = new Map<string, string>();
  const lines: string[] = [];
  for (const f of faults) {
    lines.push(`- ${f.file}: ${f.what}`);
    if (!shapes.has(f.shape)) shapes.set(f.shape, f.file);
  }
  const shown = [...shapes.keys()].map((s) => `The shape this file needs:\n${s}`);
  return [...lines, "", ...shown].join("\n").trimEnd();
}
