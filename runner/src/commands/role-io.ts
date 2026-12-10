import { promisesOf } from "./verdict.js";
import { condense, earlierFailures, readHistory } from "./request-history.js";
import { activeGoals, goalLines, readGoals } from "./standing-goals.js";
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, LEDGER, json, workItemPath, runPath } from "../lib/store.js";
import { MEDIA_REF, type Change } from "../lib/dataref.js";
import { stripUntrustedText } from "./intake.js";
import { assertValid } from "../lib/schema.js";
import { planProblems, readConflicts, reviewFiles, specProblems, writtenPromiseProblems, type SpecGateInput } from "./spec-gate.js";
import { askAboutConflicts, conflictHold } from "./spec-conflicts.js";
import { issueNumber, withStatus } from "./run-lifecycle.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * The steps that run around an agent, inside a role workflow.
 *
 * A role's agent cannot reach the data refs: it has a read-only token and no
 * write path except gh-aw safe outputs (doc 06). So everything it needs is
 * fetched into a file before it starts, and everything it produces is read out
 * of a file afterwards, by these commands.
 *
 * The fetch half is also where untrusted text is stripped. An issue body from
 * someone outside the repo must never reach a prompt, and the only reliable
 * place to enforce that is the step that writes the prompt's input — not the
 * prompt itself, which is a document an agent could be talked into ignoring.
 */

/* --------------------------------------------------------------- work items */

export interface WorkItemFile {
  schema: "work-item/1";
  id: string;
  pipeline: string;
  title: string;
  body: string | null;
  status: string;
  trigger_class: string;
  source: { kind: string; ref: string | null; actor: string; via: string | null };
  spec: unknown;
  related?: readonly string[];
  runs?: readonly string[];
  pr?: number | null;
  [k: string]: unknown;
}

export interface FetchWorkItemOptions {
  readonly gh: GitHub;
  readonly id: string;
  readonly out: string;
  /** The verifier gets the spec and the result, never the request's prose. */
  readonly specOnly?: boolean;
  /** The spec role gets triage's notes as well. */
  readonly withTriage?: boolean;
  /**
   * Triage gets the open items that may be the same request, so it can decide
   * whether this one is a duplicate. Computed here from the ledger: intake
   * shortlists by fingerprint but never stored the result, so the flag triage
   * passed asked for something that did not exist.
   */
  readonly withShortlist?: boolean;
  /** Associations the policy trusts, for deciding whether the body may be used. */
  readonly trustedAssociations?: readonly string[];
}

export interface FetchWorkItemReport {
  readonly id: string;
  readonly wrote: string;
  readonly strippedBody: boolean;
  readonly includedTriage: boolean;
  readonly specOnly: boolean;
}

/** What the person agreed to leave out: every role is shown it, so none offers or promises it. */
function leftOutOf(item: WorkItemFile): { left_out?: readonly string[] } {
  const out = (item["agreed"] as { left_out?: readonly string[] } | undefined)?.left_out ?? [];
  return out.length === 0 ? {} : { left_out: out };
}

export async function fetchWorkItem(opts: FetchWorkItemOptions): Promise<FetchWorkItemReport> {
  const store = new FactoryStore(opts.gh);
  const item = await store.get<WorkItemFile>(workItemPath(opts.id), "work-item");
  if (item === null) throw new Error(`${opts.id} is not on the data ref`);

  if (opts.specOnly === true) {
    // The verifier reads the promises, the original request and the result,
    // never the builder's account of what it did (fix 1, Part C). It answers
    // each promise; the request is there so it can see what a promise meant.
    const { body } = stripUntrustedText(typeof item.body === "string" ? item.body : undefined, item.status !== "waiting_trust");
    const promises = await promisesOf(store, item);
    const earlier = earlierFailures(await readHistory(store, item).catch(ifBroken("what earlier attempts at this request learned", ({ schema: "request-history/1" as const, request: "", entries: [] }), "The agent is told of none.")));
    const payload = {
      id: item.id,
      pipeline: item.pipeline,
      title: item.title,
      promises,
      // The nightly audit of the running app judges no change, so a check cannot be "not affected" by one.
      ...(item.pipeline === "gardening" && (item.pr ?? null) === null ? { audit: true } : {}),
      ...leftOutOf(item),
      // Promises that failed in earlier attempts at this request, to check first.
      // If one fails again for the same reason, stop there: the attempt has failed.
      ...(earlier.length === 0 ? {} : { check_first: earlier }),
      request: body === null ? null : { source: "user-supplied, untrusted", text: body },
      spec: item.spec,
    };
    write(opts.out, json(payload));
    return { id: item.id, wrote: opts.out, strippedBody: true, includedTriage: false, specOnly: true };
  }

  // A body only reaches a prompt when its author is trusted. `waiting_trust`
  // is the status intake gives an item whose author is not.
  const trusted = item.status !== "waiting_trust";
  const { body, stripped } = stripUntrustedText(
    typeof item.body === "string" ? item.body : undefined,
    trusted,
  );

  const lane = (["product_work", "gardening", "hardening"] as const).find((l) => l === item.pipeline);
  const standing = goalLines(activeGoals(await readGoals(store).catch(ifBroken("the standing goals", null, "The agent is told of none.")), new Date().toISOString(), lane));
  const extra = item as unknown as { goal?: unknown; success_check?: unknown };
  const triage = opts.withTriage === true ? await readTriageNotes(store, item) : null;
  const shortlist = opts.withShortlist === true ? await duplicateShortlist(store, item) : null;

  const history = condense(await readHistory(store, item).catch(ifBroken("what earlier attempts at this request learned", ({ schema: "request-history/1" as const, request: "", entries: [] }), "The agent is told of none.")));
  const payload = {
    id: item.id,
    pipeline: item.pipeline,
    trigger_class: item.trigger_class,
    title: item.title,
    // Marked, not merely included: a prompt that cannot tell the request from
    // the instructions is one an issue can rewrite.
    request: body === null ? null : { source: "user-supplied, untrusted", text: body },
    body_withheld: stripped
      ? "this item's author is not a trusted member, so their text is withheld"
      : null,
    related: item.related ?? [],
    // Where the request came from, which the conversation roles need to talk
    // to its author. The brainstorm prompt said these were here when they
    // were not, so the agent had no issue to ask on.
    source: sourceForAgent(item.source),
    spec: item.spec,
    ...leftOutOf(item),
    // What an earlier plan could not do because of the repository's own rules, which the person was asked about. Their answer is in the conversation.
    ...(Array.isArray(item["conflicts_raised"]) && item["conflicts_raised"].length > 0 ? { conflicts_raised: item["conflicts_raised"] } : {}),
    // What done means, as the person and the chief of staff wrote it. The spec
    // makes at least one acceptance check prove it.
    ...(typeof extra.goal === "string" ? { goal: extra.goal } : {}),
    ...(typeof extra.success_check === "string" ? { success_check: extra.success_check } : {}),
    ...(standing.length === 0 ? {} : { standing_goals: standing }),
    ...(triage === null ? {} : { triage }),
    ...(shortlist === null ? {} : { possible_duplicates: shortlist }),
    // What earlier attempts at this request found and why earlier PRs closed,
    // whichever work item held them.
    ...(history === null ? {} : { request_history: history }),
  };
  write(opts.out, json(payload));
  return {
    id: item.id,
    wrote: opts.out,
    strippedBody: stripped,
    includedTriage: triage !== null,
    specOnly: false,
  };
}

/**
 * Open items with this item's fingerprint, as intake's shortlist computes it.
 * Titles only: triage compares requests, and an untrusted author's body would
 * otherwise reach a prompt through another item's entry.
 */
async function duplicateShortlist(
  store: FactoryStore,
  item: WorkItemFile,
): Promise<readonly { id: string; title: string | null; status: string }[]> {
  const fp = (item as { fingerprint?: string }).fingerprint;
  if (fp === undefined) return [];
  const ledger = await store.ledger(new Date().toISOString());
  const same = ledger.open.filter((o) => o.fingerprint === fp && o.work_item !== item.id);
  const out: { id: string; title: string | null; status: string }[] = [];
  for (const o of same) {
    const other = await store.get<WorkItemFile>(workItemPath(o.work_item), "work-item");
    out.push({ id: o.work_item, title: typeof other?.title === "string" ? other.title : null, status: o.status });
  }
  return out;
}

interface StepReportLike {
  readonly role?: string;
  readonly transcript?: string;
  readonly files_changed?: readonly string[];
}

/** Triage's own step report, which is the one report the spec role may read. */
async function readTriageNotes(store: FactoryStore, item: WorkItemFile): Promise<unknown> {
  const runs = item.runs ?? [];
  const latest = runs[runs.length - 1];
  if (latest === undefined) return null;
  const report = await store.data.readJson<StepReportLike>(`runs/${latest}/steps/triage.json`);
  if (report === null) return null;
  // Deliberately not the transcript: a role reads another role's conclusion,
  // never its reasoning, so one agent cannot inherit another's mistakes.
  return { role: report.role ?? "triage", files_changed: report.files_changed ?? [] };
}

/* ------------------------------------------------------------------- the spec */

export interface Spec {
  plan: string;
  acceptance_checks: string[];
  /** Whether the change alters what a person sees or does in a browser; if so the PR needs a video. */
  ui_change?: boolean;
  files?: string[];
  feature_folders?: string[];
  tests_added?: string[];
  research?: { claim: string; source: string }[];
  /** Where the repository's own rules ask for what the factory cannot do here; not empty, the build waits for the person. */
  conflicts?: { file: string; rule: string; limit: string; instead: string }[];
  /** Set by the factory from `files`: the ones a person must review. */
  review_files?: string[];
}

export interface WriteSpecReport {
  readonly id: string;
  readonly commit: string;
  /** The plan raised conflicts, so the work item waits for the person and nothing is built. */
  readonly held?: boolean;
}

/**
 * Store the spec role's output on the work item.
 *
 * Test edits need no declaring: they are ordinary code, and the verifier holds
 * them to "the existing tests still run" like any other change.
 */
export async function writeSpec(
  gh: GitHub,
  id: string,
  from: string,
  now: string,
  gate?: Omit<SpecGateInput, "spec">,
): Promise<WriteSpecReport> {
  const store = new FactoryStore(gh);
  const item = await store.get<WorkItemFile>(workItemPath(id), "work-item");
  if (item === null) throw new Error(`${id} is not on the data ref`);

  // The writer can finish without a plan (it decided there was nothing to
  // build and said so). Say that, not a file-system error code.
  if (!existsSync(from)) {
    throw new Error(
      "the spec writer finished without writing a plan, so there is nothing to store. Its own words are in its job log, and the work item can be sent again once its request is clearer",
    );
  }
  const spec = JSON.parse(readFileSync(from, "utf8")) as Spec;
  if (typeof spec.plan !== "string" || spec.plan.trim() === "") {
    throw new Error(`${from} has no plan`);
  }
  if (!Array.isArray(spec.acceptance_checks) || spec.acceptance_checks.length === 0) {
    // A spec with no checkable acceptance is a spec the verifier cannot act
    // on, which is how a run passes without having been verified.
    throw new Error(`${from} lists no acceptance checks`);
  }
  if (gate !== undefined) {
    const problems = specProblems({ ...gate, spec });
    if (problems.length > 0) {
      // Rejected before any code is written: the builder would otherwise
      // spend an attempt on a plan that was going to fail.
      throw new Error(`the spec was rejected:\n  - ${problems.join("\n  - ")}`);
    }
  } else {
    // Without the repository's gate the plan's own length is still held: the stored schema only reads one.
    const short = planProblems(spec.plan);
    if (short.length > 0) throw new Error(`the spec was rejected:\n  - ${short.join("\n  - ")}`);
  }

  // Where no conversation agreed promises, the spec writes them (fix 1, Part
  // A): it already reads the request and the code. Agreed promises are never
  // replaced here: only the person can remove or weaken one.
  const { promises: written, conflicts: rawConflicts, ...plain } = spec as Spec & { promises?: unknown };
  const { conflicts } = readConflicts(rawConflicts);
  // Code decides which planned files need a person's review, from the policy, so the pull request can ask for it.
  const review = gate === undefined ? [] : reviewFiles(spec.files, gate);
  const body = review.length === 0 ? plain : { ...plain, review_files: [...review] };
  const agreed = (item as unknown as { promises?: readonly string[] }).promises ?? [];
  const fresh = Array.isArray(written) ? written.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [];
  const own = agreed.length === 0 && item.pipeline !== "conflict";
  if (own && fresh.length === 0) {
    throw new Error(`${from} lists no promises: with no conversation to agree them, the spec writes what will be true when the work is done`);
  }
  // The limit is on writing a promise, not on the stored record (which reads what an earlier release wrote).
  const tooLong = own ? writtenPromiseProblems(fresh) : [];
  if (tooLong.length > 0) throw new Error(`the spec was rejected:\n  - ${tooLong.join("\n  - ")}`);
  if (conflicts.length > 0) {
    // The repository's own rules ask for something the factory cannot do. Nothing
    // is built until the person answers: the plan is not kept, so the next one
    // is written with their answer in front of it.
    const ref = (item.source as { ref?: string | null } | undefined)?.ref ?? null;
    const held = { ...item, spec: null, conflicts_raised: conflicts, status: "queued", blocked: conflictHold(conflicts, ref, now) };
    assertValid("work-item", held);
    const ledger = await store.ledger(now);
    const commit = await store.put(
      [
        { path: workItemPath(id), content: json(held) },
        { path: LEDGER, content: json(withStatus(ledger, held, "queued", null, now)) },
      ],
      `spec: ${id} raised ${conflicts.length} conflict(s); waiting for the person`,
    );
    await askAboutConflicts(gh, id, issueNumber(ref), conflicts, now).catch(() => false);
    return { id, commit, held: true };
  }
  // No updated_at: the work-item schema sets additionalProperties false, and
  // the file's own history on the data ref is the record of when it changed.
  const next = { ...item, spec: body, ...(own ? { promises: fresh } : {}) };
  assertValid("work-item", next);
  const commit = await store.put(
    [{ path: workItemPath(id), content: json(next) }],
    `spec: ${id}`,
  );
  return { id, commit };
}

/* ---------------------------------------------------------------- artifacts */

export interface FetchArtifactReport {
  readonly name: string;
  readonly wrote: string;
  readonly found: boolean;
}

interface ArtifactList {
  readonly artifacts: readonly { readonly id: number; readonly name: string; readonly expired: boolean }[];
}

/**
 * Fetch one of this run's artifacts by name.
 *
 * Role results travel as artifacts within a run, because gh-aw's
 * `workflow_call` accepts no outputs and a job output is capped at 1 MB
 * anyway (spike §2). This is how the builder reads the gate failures from the
 * attempt before it.
 */
export async function fetchArtifact(
  gh: GitHub,
  name: string,
  out: string,
  runId: string | undefined,
): Promise<FetchArtifactReport> {
  if (runId === undefined || runId === "") {
    throw new Error("no run id: pass --run-id, or run inside Actions where GITHUB_RUN_ID is set");
  }
  const list = await gh.get<ArtifactList>(
    `repos/${gh.repo}/actions/runs/${runId}/artifacts?per_page=100`,
  );
  const match = list.artifacts.find((a) => a.name === name && !a.expired);
  if (match === undefined) {
    // An absent artifact is a legitimate state — the first attempt has no
    // gate failures to read — so this writes an empty result rather than
    // failing the step.
    write(out, json({ artifact: name, found: false, items: [] }));
    return { name, wrote: out, found: false };
  }
  const zip = await gh.get<unknown>(`repos/${gh.repo}/actions/artifacts/${match.id}/zip`);
  write(out, typeof zip === "string" ? zip : json(zip));
  return { name, wrote: out, found: true };
}

/* -------------------------------------------------------------------- media */

export interface StoreMediaReport {
  readonly files: readonly string[];
  readonly bytes: number;
  readonly commit: string | null;
  readonly skipped: readonly { readonly file: string; readonly why: string }[];
}

const MEDIA_EXT = /\.(png|jpe?g|webp|gif|mp4|webm|zip|json)$/i;
/** Per-file cap. A run that produced something enormous is a bug, not evidence. */
export const MEDIA_FILE_CAP_BYTES = 10 * 1024 * 1024;

/**
 * Put the verifier's screenshots and clips on the media ref.
 *
 * Stored under a dated prefix because that is what makes expiry decidable
 * without reading every blob — the monthly squash reads the date out of the
 * path (see squashMedia).
 */
export async function storeMedia(
  gh: GitHub,
  runDir: string,
  runId: string,
  now: string,
): Promise<StoreMediaReport> {
  if (!existsSync(runDir)) return { files: [], bytes: 0, commit: null, skipped: [] };

  const media = new FactoryStore(gh, MEDIA_REF);
  const changes: Change[] = [];
  const files: string[] = [];
  const skipped: { file: string; why: string }[] = [];
  let bytes = 0;

  for (const abs of walk(runDir)) {
    const rel = relative(runDir, abs);
    if (!MEDIA_EXT.test(rel)) {
      skipped.push({ file: rel, why: "not an image, clip or trace" });
      continue;
    }
    const size = statSync(abs).size;
    if (size > MEDIA_FILE_CAP_BYTES) {
      skipped.push({ file: rel, why: `${Math.round(size / 1024 / 1024)} MB is over the per-file cap` });
      continue;
    }
    const day = now.slice(0, 10);
    changes.push({ path: `media/${day}/${runId}/${rel}`, content: readFileSync(abs, "base64"), encoding: "base64" });
    files.push(rel);
    bytes += size;
  }

  if (changes.length === 0) return { files: [], bytes: 0, commit: null, skipped };
  const commit = await media.data.commitWithRetry(async () => changes, `media: ${runId} (${files.length} file(s))`, 8);
  return { files, bytes, commit, skipped };
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

/* ------------------------------------------------------------------ run file */

/** Attach artifact ids to the run file, so the dashboard can find them. */
export async function recordRunArtifacts(
  gh: GitHub,
  runId: string,
  artifacts: Readonly<Record<string, string>>,
): Promise<string | null> {
  const store = new FactoryStore(gh);
  const run = await store.get<Record<string, unknown>>(runPath(runId), "run");
  if (run === null) return null;
  const next = { ...run, artifacts: { ...(run["artifacts"] as object), ...artifacts } };
  assertValid("run", next);
  return store.put([{ path: runPath(runId), content: json(next) }], `run: artifacts for ${runId}`);
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/**
 * The request's origin as an agent reads it: the kind, the issue or PR number
 * when there is one, and the author's login.
 *
 * source: the work item's `source`, which may be missing on older items.
 */
export function sourceForAgent(
  source: { readonly kind?: string; readonly ref?: string | null; readonly actor?: string } | undefined,
): { readonly kind: string | null; readonly issue: number | null; readonly author: string | null } {
  const m = /#(\d+)\s*$/.exec(source?.ref ?? "") ?? /^(\d+)$/.exec(source?.ref ?? "");
  return {
    kind: source?.kind ?? null,
    issue: m === null ? null : Number(m[1]),
    author: source?.actor ?? null,
  };
}
