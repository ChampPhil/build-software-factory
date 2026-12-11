import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./agent-limits.js";

/**
 * What an agent can do in the sandbox it was given, read from the sandbox itself.
 *
 * Why this exists: an answer of "this sandbox cannot do that" was believed without being tested. One
 * verifier said it could not change the app's settings, while the runner sat beside it with a command
 * for exactly that. The factory knows what it gave the agent, so it can check the claim.
 *
 * Nothing here is specific to a product or a setting. The factory records only whether the agent has a
 * way to restart the app with other settings, and whether it has ever used it in this step.
 */

const ATTEMPTS = "restart-attempts.log";

/** Whether this step was given a way to start the app again with other settings. */
export function canRestartApp(dir: string = agentDir()): boolean {
  const given = process.env["BSF_CONTROL_URL"];
  if (given !== undefined && given !== "") return true;
  try {
    const info = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as { control?: unknown };
    return typeof info.control === "number";
  } catch {
    return false;
  }
}

/** Remember that the agent tried to restart the app. Only the fact and the time are kept: never a name or a value. */
export function noteRestartAttempt(dir: string = agentDir()): void {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, ATTEMPTS), `${new Date().toISOString()}\n`);
  } catch {
    /* the agent's folder is not there; nothing reads the note */
  }
}

export const restartTried = (dir: string = agentDir()): boolean => existsSync(join(dir, ATTEMPTS));

/** The phrase an answer may use to say that no setting is involved, which settles the question without a restart. */
export const NO_SETTING_PHRASE = "no setting is involved";

/**
 * The problem with a "this sandbox cannot do it" answer, or null when it stands.
 *
 * The answer stands when the agent has no way to restart the app, when it has tried that, or when it says
 * in its reason that no setting is involved.
 */
export function notPossibleHereProblem(promise: string, why: string, dir: string = agentDir()): string | null {
  if (!canRestartApp(dir) || restartTried(dir) || why.toLowerCase().includes(NO_SETTING_PHRASE)) return null;
  return `the promise "${promise.slice(0, 80)}" is answered "not_possible_here", but this sandbox lets you start the app again with other settings (\`bsf sandbox restart --set NAME=value\`) and you have not tried it. If the promise depends on a switch, a limit or any other setting, restart the app with it and check. If no setting is involved, say so at the start of "why" (${NO_SETTING_PHRASE.replace(/^no/, "No")}: ...) and then say what in this sandbox stops the check`;
}
