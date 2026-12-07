/**
 * A button that starts a workflow watches the run it started and says how it ended, where it was clicked (fix 3, part G).
 *
 * GitHub answers a dispatch with nothing: no run id. So the run is found by its workflow and the time of the
 * click. A run that ends badly is sorted by the facts GitHub returns for its jobs, the same ones the factory's
 * runner uses (`@bsf/shared`): a job that never started is told apart from a step that started and failed.
 */

import { checkRunId, failedStepOf, neverStarted, type JobFact } from "@bsf/shared";

/** What a dispatch sent: which workflow, when, and what the click was for, in words. */
export interface Dispatched {
  readonly workflow: string;
  readonly sentAt: number;
  /** For example "Dropping wi_1". */
  readonly what: string;
}

export const isDispatched = (x: unknown): x is Dispatched =>
  typeof x === "object" && x !== null && typeof (x as Dispatched).workflow === "string" && typeof (x as Dispatched).sentAt === "number" && typeof (x as Dispatched).what === "string";

export interface DispatchOutcome {
  readonly state: "done" | "failed" | "unknown";
  /** The reason, in words, for a failure. */
  readonly reason: string;
  readonly url: string | null;
}

/** The part of the client the watcher needs. */
export interface WatchApi {
  get<T>(path: string): Promise<T>;
  readonly repo: string;
}

interface RunInfo {
  readonly id: number;
  readonly status: string;
  readonly conclusion: string | null;
  readonly created_at: string;
  readonly html_url: string;
}

/** The words for how a finished run's jobs failed. Facts only: no message is read for its meaning. */
export async function reasonFromJobs(api: WatchApi, runId: number): Promise<string> {
  const jobs = await api.get<{ jobs?: JobFact[] }>(`repos/${api.repo}/actions/runs/${runId}/jobs?per_page=100`).then((r) => r.jobs ?? []).catch(() => []);
  const never = jobs.find(neverStarted);
  if (never !== undefined) {
    const id = checkRunId(never.check_run_url);
    const said = id === null ? "" : await api.get<readonly { message?: string | null }[]>(`repos/${api.repo}/check-runs/${id}/annotations`).then((l) => l.map((a) => (a.message ?? "").trim()).filter((m) => m !== "").join(" ")).catch(() => "");
    return said === "" ? "GitHub did not start a job, and gave no reason." : `GitHub did not start a job, and said: ${said.slice(0, 400)}`;
  }
  const failed = jobs.find((j) => j.conclusion === "failure");
  if (failed !== undefined) {
    const step = failedStepOf(failed);
    return step === null ? `The ${failed.name} job failed.` : `The "${step}" step of ${failed.name} failed.`;
  }
  return "The run did not finish well.";
}

/**
 * Wait for the run a click started, and say how it ended.
 *
 * @param api - the client
 * @param d - what was sent
 * @param opts.pollMs - the wait between looks
 * @param opts.timeoutMs - how long to look before saying it is not known
 * @param opts.sleep - test seam
 */
export async function watchDispatch(api: WatchApi, d: Dispatched, opts: { readonly pollMs?: number; readonly timeoutMs?: number; readonly sleep?: (ms: number) => Promise<void> } = {}): Promise<DispatchOutcome> {
  const pollMs = opts.pollMs ?? 4_000;
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const deadline = Date.now() + timeoutMs;
  let runId: number | null = null;
  let url: string | null = null;
  while (Date.now() < deadline) {
    try {
      if (runId === null) {
        const list = await api.get<{ workflow_runs?: RunInfo[] }>(`repos/${api.repo}/actions/workflows/${encodeURIComponent(d.workflow)}/runs?event=workflow_dispatch&per_page=5`);
        // The earliest run made after the click (GitHub's clock can be a few seconds off ours).
        const mine = (list.workflow_runs ?? []).filter((r) => Date.parse(r.created_at) >= d.sentAt - 10_000).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
        if (mine !== undefined) {
          runId = mine.id;
          url = mine.html_url;
        }
      }
      if (runId !== null) {
        const run = await api.get<RunInfo>(`repos/${api.repo}/actions/runs/${runId}`);
        if (run.status === "completed") {
          if (run.conclusion === "success") return { state: "done", reason: "", url };
          if (run.conclusion === "skipped" || run.conclusion === "neutral") return { state: "done", reason: "", url };
          return { state: "failed", reason: run.conclusion === "cancelled" ? "The run was cancelled." : await reasonFromJobs(api, runId), url };
        }
      }
    } catch {
      /* a failed look is not worth a message; the next one tries again */
    }
    await sleep(pollMs);
  }
  return { state: "unknown", reason: runId === null ? "GitHub has not shown the run yet." : "It is still going.", url };
}

/** The words for the place the button was clicked: which request, and done or failed with the reason. */
export function outcomeWords(what: string, o: DispatchOutcome): string {
  if (o.state === "done") return `${what}: done.`;
  if (o.state === "failed") return `${what} failed. ${o.reason}`;
  return `${what}: sent. ${o.reason} Check the Runs page.`;
}
