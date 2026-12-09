import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitHub } from "../lib/github.js";
import { detectionUsd, DETECTION, type BudgetDoc, type BudgetMeasure } from "./budget.js";
import { ifBroken } from "../lib/factory-fault.js";

/**
 * Holds whose step has ended but never settled: settled from what the step
 * measured, and charged its allowance only when nothing was measured.
 *
 * A hold outlives its step when the settle job did not run (the workflow was
 * cancelled) or when its record was lost to a concurrent write. Charging
 * those their whole allowance, as the sweep did, charged a step that was already
 * paid for a second time at the most it could have cost: on trinsports, four
 * finished steps held $15.60 and blocked a sandbox repair. The step's own
 * measure is still in its run's artifacts, so it is read from there.
 */

export interface StaleHold {
  readonly key: string;
  readonly model?: string;
  readonly started_at: string;
}

export interface HoldVerdict {
  readonly key: string;
  readonly agentUsd: number | null;
  readonly detectionUsd: number | null;
  readonly pipeline?: string;
  readonly model?: string;
  readonly tokens?: BudgetMeasure["tokens"];
  readonly why: string;
}

/** The run and attempt a budget key names: `<run_id>-<attempt>-<job>`. */
export function runOfKey(key: string): { run: number; attempt: number } | null {
  const m = /^(\d+)-(\d+)-/.exec(key);
  return m === null ? null : { run: Number(m[1]), attempt: Number(m[2]) };
}

export interface SweepDeps {
  /** The run attempt's status, or null when GitHub does not know it. */
  readonly runStatus: (run: number, attempt: number) => Promise<{ status: string; updated_at: string } | null>;
  /**
   * Unpack the run's artifact with this name into a fresh directory, or null
   * when there is none. Throws when that cannot be told, or it cannot be read.
   */
  readonly artifact: (run: number, name: string) => Promise<string | null>;
  readonly log: (l: string) => void;
}

/** Settle after this long past the run's end: its own settle job would have run by then. */
const GRACE_MS = 20 * 60 * 1000;
/** A hold this old whose step left every cost behind lost its settle, even with the run still going. */
const SETTLE_DUE_MS = 30 * 60 * 1000;

/**
 * Which holds can be settled now, and with what.
 *
 * A step's own measure settles its hold as soon as it is complete (the agent's
 * cost and the detection artifact) and its settle job is over: the run ended,
 * or the hold is older than a settle takes. A hold with no measure is charged
 * its allowance only once its run ended (plus a grace period) or it is older
 * than maxAgeSec. When GitHub cannot be asked (a spent rate limit, a failed
 * download) the hold is left for the next sweep: it still counts against the
 * budget, and the measured cost is not given up.
 */
export async function staleHolds(doc: BudgetDoc, now: string, maxAgeSec: number, deps: SweepDeps): Promise<readonly HoldVerdict[]> {
  const out: HoldVerdict[] = [];
  for (const h of doc.inflight) {
    const ref = runOfKey(h.key);
    const age = Date.parse(now) - Date.parse(h.started_at);
    const tooOld = age > maxAgeSec * 1000;
    const st = ref === null ? null : await deps.runStatus(ref.run, ref.attempt).catch(ifBroken("a run's status", null, "It is treated as unknown."));
    const ended = st !== null && st.status === "completed";
    const graced = st !== null && ended && Date.parse(now) - Date.parse(st.updated_at) > GRACE_MS;
    if (!ended && !tooOld && age <= SETTLE_DUE_MS) continue;
    let found: Found | null = null;
    try {
      found = ref === null ? null : await measureOf(h.key, ref.run, deps);
    } catch (e) {
      deps.log(`budget: ${h.key} keeps its hold: its measure could not be read yet (${(e as Error).message.split("\n")[0] ?? ""})`);
      continue;
    }
    const m = found?.m;
    const agentUsd = typeof m?.agent_usd === "number" ? m.agent_usd : null;
    if (!graced && !tooOld && !(agentUsd !== null && found?.complete === true)) continue;
    out.push({
      key: h.key,
      agentUsd,
      detectionUsd: found?.detUsd ?? null,
      ...(typeof m?.pipeline === "string" ? { pipeline: m.pipeline } : {}),
      ...(typeof m?.model === "string" && m.model !== "" ? { model: m.model } : {}),
      ...(m?.tokens === undefined ? {} : { tokens: m.tokens }),
      why: `${ended ? "its run ended" : tooOld ? "older than the limit" : "its settle did not happen"}; ${agentUsd === null ? "no measure found, charged its allowance" : `measured $${agentUsd.toFixed(4)}`}`,
    });
  }
  return out;
}

interface Found {
  readonly m: BudgetMeasure;
  readonly detUsd: number | null;
  /** Everything the step was going to leave is there. */
  readonly complete: boolean;
}

/**
 * What a step left behind: its measure, and what its threat detection cost.
 * Null when there is no readable measure; throws when GitHub could not say.
 */
async function measureOf(key: string, run: number, deps: SweepDeps): Promise<Found | null> {
  const dir = await deps.artifact(run, `budget-${key}`);
  const file = dir === null ? null : join(dir, "measure.json");
  if (file === null || !existsSync(file)) return null;
  let m: BudgetMeasure;
  try {
    m = JSON.parse(readFileSync(file, "utf8")) as BudgetMeasure;
  } catch {
    return null;
  }
  if (m.key !== key) return null;
  if ((m.detection_artifact ?? "") === "") return { m, detUsd: null, complete: true };
  const det = await deps.artifact(run, m.detection_artifact);
  return { m, detUsd: det === null ? null : detectionUsd(det, DETECTION.model, deps.log), complete: det !== null };
}

/** The real lookups, through the gh CLI. */
export function githubSweepDeps(gh: GitHub, log: (l: string) => void): SweepDeps {
  return {
    runStatus: async (run, attempt) => {
      const r = await gh.get<{ status: string; updated_at: string }>(`repos/${gh.repo}/actions/runs/${run}/attempts/${attempt}`);
      return { status: r.status, updated_at: r.updated_at };
    },
    artifact: async (run, name) => {
      const list = await gh.get<{ artifacts: { id: number; name: string; expired: boolean }[] }>(
        `repos/${gh.repo}/actions/runs/${run}/artifacts?name=${encodeURIComponent(name)}&per_page=5`,
      );
      const a = list.artifacts.find((x) => x.name === name && !x.expired);
      if (a === undefined) return null;
      const dir = mkdtempSync(join(tmpdir(), "bsf-artifact-"));
      const zip = join(dir, "a.zip");
      const dl = spawnSync("gh", ["api", `repos/${gh.repo}/actions/artifacts/${a.id}/zip`], { maxBuffer: 64 * 1024 * 1024 });
      if (dl.status !== 0) throw new Error(`could not download ${name}: ${String(dl.stderr).trim()}`);
      writeFileSync(zip, dl.stdout);
      const out = join(dir, "out");
      mkdirSync(out);
      const u = spawnSync("unzip", ["-q", "-o", zip, "-d", out]);
      if (u.status !== 0) throw new Error(`could not unpack ${name}`);
      return out;
    },
    log,
  };
}
