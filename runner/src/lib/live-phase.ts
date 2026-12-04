/**
 * A phase of a step that is not the agent (the sandbox's install, a gate's
 * check), told to the live reporter running beside it.
 *
 * Appended to a file the reporter reads on its next tick, so a phase costs no
 * token and no write to GitHub of its own. When no reporter runs, nothing is
 * written.
 */
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export function liveDir(): string {
  return join(process.env["RUNNER_TEMP"] ?? "/tmp", "bsf-live");
}

export const PHASES_FILE = "phases.jsonl";

export function livePhase(text: string, now: Date = new Date()): void {
  const dir = liveDir();
  if (!existsSync(join(dir, "serve.pid"))) return;
  try {
    appendFileSync(join(dir, PHASES_FILE), `${JSON.stringify({ at: now.toISOString(), phase: text })}\n`);
  } catch {
    /* only for showing */
  }
}
