import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { guardrailWeakening, activeOf, type Guardrail, type GuardrailList } from "../lib/guardrails.js";
import { matchesAny } from "../lib/ui-paths.js";
import { proveFormal, type Run, type RunResult } from "./guardrails-prove.js";
import { shellBase } from "./sandbox.js";

/**
 * `bsf gates formal`: the formal gate.
 *
 * A formal guardrail is a property a machine checker proves. On a pull request
 * the gate runs only the proofs the change can affect: those whose covered code
 * changed, and those whose own folder changed. Each runs inside its time limit.
 *
 * A proof whose own definition changed (its folder, its command or its limit)
 * is also shown to fail on its seeded violation. Without that, one edit to the
 * command could turn a proof into a check that passes everything.
 *
 * The checker comes from the repo, so it runs with no secrets: only what a
 * shell needs to find tools, and a cache folder a setup script may install into.
 */

export const FORMAL_CACHE_ENV = "FACTORY_FORMAL_CACHE";

export interface FormalSelection {
  readonly guardrail: Guardrail;
  readonly why: "covered code changed" | "its proof changed";
  /** The proof's own definition changed, so its seeded violation is run too. */
  readonly definitionChanged: boolean;
}

const inFolder = (file: string, folder: string): boolean => file === folder || file.startsWith(`${folder.replace(/\/+$/, "")}/`);

/**
 * The active formal guardrails this change can affect.
 *
 * @param list - the list as the change leaves it
 * @param changedFiles - files the change touches
 * @param before - the list on the base branch, to tell a changed definition from an unchanged one
 */
export function selectFormal(list: GuardrailList, changedFiles: readonly string[], before?: GuardrailList): readonly FormalSelection[] {
  const was = new Map((before?.guardrails ?? []).map((g) => [g.id, g]));
  const out: FormalSelection[] = [];
  for (const g of activeOf(list)) {
    if (g.kind !== "formal") continue;
    const spec = g.spec ?? "";
    const proofChanged = spec !== "" && changedFiles.some((f) => inFolder(f, spec));
    const codeChanged = changedFiles.some((f) => matchesAny(f, g.covers ?? []));
    const old = was.get(g.id);
    const definitionChanged =
      proofChanged || (before !== undefined && (old === undefined || old.status !== "active" || old.command !== g.command || old.spec !== g.spec || old.time_limit_s !== g.time_limit_s));
    if (!definitionChanged && !codeChanged) continue;
    out.push({ guardrail: g, why: definitionChanged ? "its proof changed" : "covered code changed", definitionChanged });
  }
  return out;
}

/** Whether the proofs job has anything to do for this change: a proof to run, or a proof made weaker. */
export function anyFormalApplies(list: GuardrailList, before: GuardrailList, changedFiles: readonly string[]): boolean {
  return selectFormal(list, changedFiles, before).length > 0 || formalWeakening(before, list).length > 0;
}

/** What the gate says about one proof. */
export interface FormalOutcome {
  readonly id: string;
  readonly title: string;
  readonly ok: boolean;
  readonly why: string;
  readonly seconds: number;
  readonly reason: FormalSelection["why"];
}

export interface FormalGateResult {
  readonly conclusion: "success" | "failure" | "neutral";
  readonly outcomes: readonly FormalOutcome[];
  readonly weakening: readonly string[];
  readonly summary: string;
}

/**
 * A runner for a checker command: its own process group, killed whole when the
 * time is up (a shell that is stopped leaves the checker running and holding
 * the job open), and an environment that holds no secrets.
 */
export function closedRun(env: Readonly<Record<string, string>>): Run {
  return (command, cwd, limitS) =>
    new Promise<RunResult>((resolve) => {
      const child = spawn(command, { cwd, shell: true, env: { ...env }, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      let timedOut = false;
      const keep = (b: Buffer): void => {
        output = (output + b.toString("utf8")).slice(-4000);
      };
      child.stdout?.on("data", keep);
      child.stderr?.on("data", keep);
      const stop = (): void => {
        try {
          if (process.platform === "win32" || child.pid === undefined) child.kill("SIGKILL");
          else process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
        resolve({ code: null, timedOut: true, output: output.slice(-2000) });
      }, limitS * 1000);
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ code: 1, timedOut: false, output: `${output}${e.message}`.slice(-2000) });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (!timedOut) resolve({ code: code ?? 1, timedOut: false, output: output.slice(-2000) });
      });
    });
}

/** The environment a proof's checker runs in: the shell's, plus where a setup script may keep what it installs. */
export function formalEnv(cache: string): Record<string, string> {
  return { ...shellBase(), [FORMAL_CACHE_ENV]: cache };
}

const lastLines = (text: string, n = 3): string => text.trim().split("\n").filter((l) => l.trim() !== "").slice(-n).join(" | ");

async function checkOnce(root: string, sel: FormalSelection, run: Run): Promise<{ ok: boolean; why: string }> {
  const g = sel.guardrail;
  const limit = g.time_limit_s ?? 60;
  const spec = join(root, g.spec ?? "");
  if (!existsSync(spec)) return { ok: false, why: `the proof folder ${g.spec ?? ""} does not exist` };
  const r = await run(g.command ?? "", spec, limit);
  if (r.timedOut) return { ok: false, why: `the checker did not finish in ${limit} seconds` };
  if (r.code !== 0) return { ok: false, why: `the checker found a case that breaks it: ${lastLines(r.output)}` };
  return { ok: true, why: "" };
}

/** Formal proofs a change made weaker: shorter reach, a longer time limit, or one removed. Those need a person. */
export function formalWeakening(before: GuardrailList, after: GuardrailList): readonly string[] {
  const formalIds = new Set(before.guardrails.filter((g) => g.kind === "formal" && g.status === "active").map((g) => g.id));
  return guardrailWeakening(before, after).filter((w) => formalIds.has(w.id)).map((w) => w.detail);
}

export async function runFormalGate(input: {
  readonly root: string;
  readonly list: GuardrailList;
  readonly before: GuardrailList;
  readonly changedFiles: readonly string[];
  readonly run: Run;
}): Promise<FormalGateResult> {
  const weakening = formalWeakening(input.before, input.list);
  const picked = selectFormal(input.list, input.changedFiles, input.before);
  const outcomes: FormalOutcome[] = [];
  for (const sel of picked) {
    const g = sel.guardrail;
    const started = Date.now();
    let ok: boolean;
    let why: string;
    if (sel.definitionChanged) {
      const p = await proveFormal(input.root, g, input.run);
      ok = p.ok === true;
      why = p.ok === true ? "" : p.ok === false ? p.why : "";
    } else {
      ({ ok, why } = await checkOnce(input.root, sel, input.run));
    }
    outcomes.push({ id: g.id, title: g.title, ok, why, seconds: Math.round((Date.now() - started) / 1000), reason: sel.why });
  }
  const failed = outcomes.filter((o) => !o.ok);
  const conclusion: FormalGateResult["conclusion"] = failed.length > 0 || weakening.length > 0 ? "failure" : outcomes.length === 0 ? "neutral" : "success";
  return { conclusion, outcomes, weakening, summary: summarizeFormal(outcomes, weakening, activeOf(input.list).filter((g) => g.kind === "formal").length) };
}

export function summarizeFormal(outcomes: readonly FormalOutcome[], weakening: readonly string[], formalCount: number): string {
  const lines: string[] = [];
  if (weakening.length > 0) {
    lines.push("## A proof got weaker", "", "This needs a trusted human's approval, whatever the auto-merge toggles say.", "");
    for (const w of weakening) lines.push(`- ${w}`);
    lines.push("");
  }
  const failed = outcomes.filter((o) => !o.ok);
  if (failed.length > 0) {
    lines.push("## A proof failed", "", "A proof is a rule that a checking program proves. These no longer hold, or could not be checked in time. Fix the code, or change the proof in this same pull request if the rule really changed.", "");
    for (const o of failed) lines.push(`- **${o.title}**: ${o.why}`);
    lines.push("");
  }
  const held = outcomes.filter((o) => o.ok);
  if (held.length > 0) {
    lines.push(`${held.length} of ${outcomes.length} proof(s) held:`, "");
    for (const o of held) lines.push(`- ${o.title} (${o.seconds}s, ${o.reason})`);
    lines.push("");
  }
  if (outcomes.length === 0) {
    lines.push(
      formalCount === 0
        ? "Not applicable: this repository has no proofs yet, so nothing was checked."
        : `Not applicable: none of the ${formalCount} proof(s) covers the files this change touches, so nothing was checked.`,
      "",
    );
  }
  return lines.join("\n").trimEnd();
}
