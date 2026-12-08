import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ROOT, OUTPUT_ROLES, checkRole, formatFaults, outputsOf, type OutputRole } from "./agent-outputs.js";

/**
 * `bsf check --role R [--root DIR] [--hook]`: every file the role has written, checked before it may finish.
 *
 * Plain mode prints each problem and exits 1 when there is any. `--hook` is
 * for a Claude Code `Stop` hook: it reads the hook's JSON on stdin and, when
 * there are problems, answers `{"decision":"block","reason":...}` so the agent
 * is sent back to fix them instead of ending. It stops blocking after
 * `MAX_BLOCKS` in one session (a counter file under the root), so an agent can
 * never loop for ever; the store step then says what is still wrong, as the
 * factory's own fault.
 */

/** How many times one session is sent back to fix its files. */
export const MAX_BLOCKS = 5;

const COUNTER = "check-hook.json";

interface Counter {
  readonly session: string;
  readonly blocks: number;
}

function readCounter(root: string): Counter | null {
  const file = join(root, COUNTER);
  if (!existsSync(file)) return null;
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as Partial<Counter>;
    return typeof c.session === "string" && typeof c.blocks === "number" ? { session: c.session, blocks: c.blocks } : null;
  } catch {
    return null;
  }
}

/** The hook's JSON from stdin, or an empty object when there is none. */
function readHookInput(): { session_id?: string } {
  try {
    const text = readFileSync(0, "utf8");
    return text.trim() === "" ? {} : (JSON.parse(text) as { session_id?: string });
  } catch {
    return {};
  }
}

/**
 * What the Stop hook says for one pass.
 *
 * @param faultsText - the problems as text, or "" when there are none
 * @param session - the agent session the hook was called for
 * @param root - where the block counter is kept
 * @returns the JSON line to print, or null to let the agent stop
 */
export function hookAnswer(faultsText: string, session: string, root: string): string | null {
  if (faultsText === "") return null;
  const had = readCounter(root);
  const blocks = had !== null && had.session === session ? had.blocks : 0;
  // The last pass lets the agent stop; the store step reports what is still wrong.
  if (blocks >= MAX_BLOCKS) return null;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, COUNTER), `${JSON.stringify({ session, blocks: blocks + 1 })}\n`);
  const reason = [
    `The files you wrote are not right yet, and the factory would throw the wrong parts away (you have been sent back ${blocks + 1} of ${MAX_BLOCKS} times).`,
    "",
    faultsText,
    "",
    "Fix these in the files, then finish.",
  ].join("\n");
  return JSON.stringify({ decision: "block", reason });
}

/**
 * Run the command.
 *
 * @param args - the flags
 * @param out - where to print
 * @param stdin - reads the hook's JSON; replaced in tests
 * @returns the exit code
 */
export async function checkCommand(
  args: Readonly<Record<string, string | boolean>>,
  out: (text: string) => void = (t) => process.stdout.write(t),
  stdin: () => { session_id?: string } = readHookInput,
  deps: Parameters<typeof checkRole>[2] = {},
): Promise<number> {
  const role = args["role"];
  if (typeof role !== "string" || !(OUTPUT_ROLES as readonly string[]).includes(role)) {
    out(`usage: bsf check --role ${OUTPUT_ROLES.join("|")} [--root DIR] [--hook]\n`);
    return 2;
  }
  const root = typeof args["root"] === "string" && args["root"] !== "" ? args["root"] : AGENT_ROOT;
  if (args["hook"] === true) {
    // A broken check must never trap the agent: any failure here lets it stop.
    try {
      const input = stdin();
      const faults = await checkRole(role as OutputRole, root, deps);
      const answer = hookAnswer(faults.length === 0 ? "" : formatFaults(faults), input.session_id ?? "session", root);
      if (answer !== null) out(`${answer}\n`);
    } catch {
      /* let it stop */
    }
    return 0;
  }
  const faults = await checkRole(role as OutputRole, root, deps);
  if (faults.length === 0) {
    const kinds = outputsOf(role as OutputRole).map((o) => o.spec.id).join(", ");
    out(`every file you wrote is in the right shape (${role} writes: ${kinds})\n`);
    return 0;
  }
  out(`${faults.length} problem${faults.length === 1 ? "" : "s"} to fix before you finish:\n\n${formatFaults(faults)}\n`);
  return 1;
}
