import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/**
 * What an agent step is allowed to spend, and how much it has, in a file the agent can read.
 *
 * Why this exists: a step is stopped the moment its model spending reaches its allowance, and what it had
 * not saved is lost. Before this, no agent was told its allowance or what it had used, so each one planned
 * as if it had no limit: one spent everything on code and had nothing left to show that it worked.
 *
 * How it works: the factory's live reporter already reads the step's spending from the model proxy, on the
 * runner. It writes that here, in the folder the agent can read. Every `bsf` command an agent runs then
 * prints one short line from it, so every role learns its limit without its prompt having to say so.
 */

/** The folder the runner shares with the agent step. */
export const AGENT_BSF_DIR = "/tmp/gh-aw/agent/bsf";

export interface Limits {
  /** The step's allowance, in dollars. */
  readonly cap_usd: number;
  /** What it has spent so far, in dollars. */
  readonly spent_usd: number;
  /** When this was written. */
  readonly at: string;
}

export const agentDir = (): string => process.env["BSF_AGENT_DIR"] ?? AGENT_BSF_DIR;
export const limitsPath = (dir: string = agentDir()): string => join(dir, "limits.json");

/** Write the limits file in one move, so a reader never sees half of it. */
export function writeLimits(doc: Limits, path: string = limitsPath()): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(doc)}\n`);
  renameSync(tmp, path);
}

/** The limits, or null when there is no file or it is not what this wrote. */
export function readLimits(path: string = limitsPath()): Limits | null {
  try {
    if (!existsSync(path)) return null;
    const o = JSON.parse(readFileSync(path, "utf8")) as Partial<Limits>;
    if (typeof o.cap_usd !== "number" || typeof o.spent_usd !== "number" || !(o.cap_usd > 0) || o.spent_usd < 0) return null;
    return { cap_usd: o.cap_usd, spent_usd: o.spent_usd, at: typeof o.at === "string" ? o.at : "" };
  } catch {
    return null;
  }
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/**
 * One line that tells an agent where it stands. It gets firmer as the allowance runs out, and it never
 * names a role: every role has something to save and a report to write.
 */
export function limitsNote(l: Limits): string {
  const used = Math.min(100, Math.round((l.spent_usd / l.cap_usd) * 100));
  const where = `${usd(l.spent_usd)} spent of ${usd(l.cap_usd)} (${used}% used)`;
  if (used >= 85) return `Your limit: ${where}. Almost out. Start nothing new. Save what you have and write your report now; a step that reaches its limit is stopped, and what it had not saved is lost.`;
  if (used >= 60) return `Your limit: ${where}. Do the most important work that is left first, and leave out what is optional. Keep enough to save your results and write your report.`;
  return `Your limit: ${where}. Plan the whole job to fit inside it, including saving your results and writing your report.`;
}

/**
 * Whether this program is the copy the factory placed in the agent's folder, which is the only place an agent runs it from.
 * The same program run by the runner itself, or by a person, lives somewhere else and prints nothing extra.
 */
export function runsInAgentFolder(script: string | undefined, dir: string = agentDir()): boolean {
  if (script === undefined || script === "") return false;
  return resolve(script).startsWith(resolve(dir) + sep);
}

/** The line to print after a command an agent ran, or null. */
export function limitsFooter(script: string | undefined, dir: string = agentDir()): string | null {
  if (!runsInAgentFolder(script, dir)) return null;
  const l = readLimits(limitsPath(dir));
  return l === null ? null : limitsNote(l);
}
