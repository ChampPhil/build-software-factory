import { checkRunId, failedStepOf, neverStarted, type JobFact } from "@bsf/shared";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, json } from "../lib/store.js";
import type { Complete } from "./chief-of-staff.js";
import { judgeReadable, sendBack } from "../lib/readable.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * The one place that explains a failure (fix 3).
 *
 * A failure used to be worded by whichever step noticed it, which is how a
 * refused payment was called a sandbox problem. Now every failure sends its
 * evidence here. Code sorts the evidence by facts GitHub always returns (did
 * the job ever start? which step failed?), never by reading a message. A small
 * model call then says the cause in plain words, and who can clear it.
 */

/** Who can clear a failure. */
export type Who = "factory" | "builder" | "you" | "account" | "wait";
export const WHOS: readonly Who[] = ["factory", "builder", "you", "account", "wait"];

export interface Explanation {
  /** The real cause, in plain words. */
  readonly cause: string;
  readonly who: Who;
  /** The one thing that clears it, in plain words. */
  readonly action: string;
  /** Whether it will probably clear on its own. */
  readonly clears_itself: boolean;
  /** Where the words came from: the model, or the facts alone when the model could not be reached. */
  readonly source: "model" | "facts";
}

// The facts that sort a job are shared with the dashboard, so both sort a failure the same way.
export { neverStarted, failedStepOf, checkRunId, type JobFact };

export interface JobEvidence {
  readonly job: string;
  /** What GitHub said about it, when it said anything. */
  readonly github_said: string | null;
}

export interface FailureEvidence {
  /** The step of the run that failed, as the factory names it. */
  readonly step: string;
  /** Jobs GitHub never started, with its reason from the check-run annotations. */
  readonly never_started: readonly JobEvidence[];
  /** Jobs that started and then failed, with the step that failed. */
  readonly failed_inside: readonly { readonly job: string; readonly step: string | null }[];
  /** What the step itself recorded (an agent's own words, a validator's finding). */
  readonly recorded: string | null;
}

/** What GitHub says about one job that never started: its check-run annotations. Null when it says nothing. */
async function annotationOf(gh: GitHub, job: JobFact): Promise<string | null> {
  const id = checkRunId(job.check_run_url);
  if (id === null) return null;
  const list = await gh
    .get<readonly { message?: string | null; title?: string | null }[]>(`repos/${gh.repo}/check-runs/${id}/annotations`)
    .catch(ifBroken("the annotations of a job", [], "The explanation has none."));
  const text = list.map((a) => (a.message ?? a.title ?? "").trim()).filter((m) => m !== "").join(" ");
  return text === "" ? null : text.slice(0, 600);
}

/**
 * Gather the evidence for a failed run step from the run's jobs.
 *
 * @param opts.gh - repository client
 * @param opts.step - the step that failed
 * @param opts.jobs - the run's jobs
 * @param opts.recorded - what the step recorded about itself, if anything
 */
export async function gatherEvidence(opts: { readonly gh: GitHub; readonly step: string; readonly jobs: readonly JobFact[]; readonly recorded?: string | null }): Promise<FailureEvidence> {
  const never = opts.jobs.filter(neverStarted);
  const sayings = await Promise.all(never.slice(0, 5).map((j) => annotationOf(opts.gh, j)));
  return {
    step: opts.step,
    never_started: never.slice(0, 5).map((j, i) => ({ job: j.name, github_said: sayings[i] ?? null })),
    failed_inside: opts.jobs.filter((j) => j.conclusion === "failure" && !neverStarted(j)).slice(0, 5).map((j) => ({ job: j.name, step: failedStepOf(j) })),
    recorded: opts.recorded === undefined || opts.recorded === null || opts.recorded.trim() === "" ? null : opts.recorded.trim().slice(0, 600),
  };
}

const SYSTEM = [
  "You explain why one step of an automated software factory failed. You get facts, not logs.",
  "Say the real cause in one or two short plain sentences, for someone who does not know how the factory is built. Start from what happened. No jargon, no internal names.",
  'A job that "never started" was refused or never picked up before it ran any code. Its cause is outside the work: the account, the runner, or GitHub. Never blame the code or the sandbox for it.',
  'Decide who can clear it: "factory" (it would pass on a retry), "builder" (the code or its output is wrong), "you" (an answer, a setting or a secret that a person must give), "account" (billing, spending limit or plan: only the account owner can fix it), or "wait" (an outage or a rate limit at GitHub or a model provider: nobody can do anything yet).',
  'Reply with JSON only: {"cause": string, "who": "factory"|"builder"|"you"|"account"|"wait", "action": string, "clears_itself": boolean}. "action" is the one thing that clears it, in plain words. Never include a secret.',
].join("\n");

const MAX = { cause: 400, action: 300 } as const;

/** Check a model's reply. Null when it is not a complete, valid explanation. */
export function parseExplanation(text: string): Explanation | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const cause = typeof raw["cause"] === "string" ? raw["cause"].trim() : "";
  const action = typeof raw["action"] === "string" ? raw["action"].trim() : "";
  const who = raw["who"];
  if (cause === "" || action === "" || typeof who !== "string" || !(WHOS as readonly string[]).includes(who) || typeof raw["clears_itself"] !== "boolean") return null;
  return { cause: cause.slice(0, MAX.cause), who: who as Who, action: action.slice(0, MAX.action), clears_itself: raw["clears_itself"], source: "model" };
}

/**
 * What the facts alone allow, for when the model cannot be reached. It claims
 * nothing it does not know: it quotes what GitHub said and sends the reader
 * to it. It never matches on the words of a message.
 */
export function factsOnly(e: FailureEvidence): Explanation {
  const first = e.never_started.find((j) => j.github_said !== null);
  if (e.never_started.length > 0) {
    return {
      cause: first?.github_said != null ? `GitHub did not start a job, and said: ${first.github_said}` : "GitHub did not start a job, and gave no reason.",
      who: "you",
      action: first?.github_said != null ? "Read GitHub's message above and fix what it names." : "Open the run on GitHub to see why the job did not start.",
      clears_itself: false,
      source: "facts",
    };
  }
  const inside = e.failed_inside[0];
  return {
    cause: inside !== undefined ? `The ${inside.step ?? inside.job} step failed.` : e.recorded ?? `The ${e.step} step failed before it finished.`,
    who: "factory",
    action: "The factory tries again on its own.",
    clears_itself: true,
    source: "facts",
  };
}

/**
 * Explain a failure: the model when it can be reached, the facts when not.
 *
 * @param e - the evidence
 * @param complete - one model call. There is no mode without it; a model that errors or answers badly falls back to the facts, which say so
 */
export async function explainFailure(e: FailureEvidence, complete: Complete): Promise<Explanation> {
  const ask = async (extra: string): Promise<Explanation | null> => {
    const done = await complete(SYSTEM, `Evidence (JSON):\n${JSON.stringify(e)}${extra}`);
    return done === null || done.error !== undefined ? null : parseExplanation(done.text);
  };
  const first = await ask("");
  if (first === null) return factsOnly(e);
  // Fix 9: the person reads this, so it is asked whether they would understand it
  // on first reading. If not, the writer gets the reason and one more try; if that
  // is no better either, the facts alone, which claim nothing they do not know.
  const asked = await judgeReadable(complete, "the explanation of why a step of an automated software factory failed", `${first.cause}\n${first.action}`);
  if (asked.ok) return first;
  const second = await ask(`\n\n${sendBack("Your first explanation", asked.reason)}`);
  if (second === null) return factsOnly(e);
  const again = await judgeReadable(complete, "the explanation of why a step of an automated software factory failed", `${second.cause}\n${second.action}`);
  return again.ok ? second : factsOnly(e);
}

/* ---------------------------------------------------------- repo-wide block */

/** The path on the data ref of the block that covers every request. */
export const REPO_BLOCK = "blocks/repo.json";

/** A cause that stops the whole repo, not one request. */
export interface RepoBlock {
  readonly reason: string;
  readonly action: string;
  readonly who: Who;
  readonly since: string;
  /** The Actions run that saw it. A job that starts in any other run clears it. */
  readonly run: string;
  readonly ref?: string | null;
}

export async function readRepoBlock(gh: GitHub): Promise<RepoBlock | null> {
  return new FactoryStore(gh).data.readJson<RepoBlock>(REPO_BLOCK).catch(ifBroken("whether the repository is blocked", null, "It is shown as not blocked."));
}

/** Set the repo-wide block. Unchanged when the same reason is already set. */
export async function setRepoBlock(gh: GitHub, block: Omit<RepoBlock, "since">, now: string): Promise<boolean> {
  const store = new FactoryStore(gh);
  const have = await store.data.readJson<RepoBlock>(REPO_BLOCK).catch(() => null);
  if (have !== null && have.reason === block.reason) return false;
  await store.put([{ path: REPO_BLOCK, content: json({ ...block, since: now }) }], "repo blocked: GitHub will not start jobs");
  return true;
}

/**
 * A job has started, so GitHub is starting jobs again: clear the block. A job
 * in the run that saw the refusal proves nothing (it was started before the
 * refusal), so only another run clears it.
 *
 * @param runId - the Actions run this job belongs to
 */
export async function clearRepoBlockOnStart(gh: GitHub, runId: string): Promise<boolean> {
  const store = new FactoryStore(gh);
  const have = await store.data.readJson<RepoBlock>(REPO_BLOCK).catch(ifBroken("whether the repository is blocked", null, "The block is left as it is."));
  if (have === null || runId.trim() === "" || have.run === runId) return false;
  await store.put([{ path: REPO_BLOCK, content: null }], "repo unblocked: a job started");
  return true;
}

/** Whether a cause reaches every request: the account, or GitHub not starting jobs at all. */
export const coversRepo = (e: FailureEvidence, x: Explanation): boolean => e.never_started.length > 0 && (x.who === "account" || x.who === "wait" || x.who === "you");

/** The one place that maps "who" onto the schema's frozen set of kinds. */
export const kindOfWho = (w: Who): "person" | "other" => (w === "you" || w === "account" ? "person" : "other");
