import type { SandboxUse, SandboxWay } from "../commands/sandbox.js";

/** The parts of a manifest that say how the product is used. */
export interface WayInput {
  readonly app_url?: string | null;
  readonly commands: { readonly run: string | null };
  readonly use?: SandboxUse;
}

/** A way, as the trial and the walkthrough read it: its address (if any) and whether its proof is a screenshot. */
export interface ResolvedWay extends SandboxWay {
  /** The web address this way is reached at, or null when it has none (a command, a file, a job). */
  readonly address: string | null;
  /** True when the way's proof is a screenshot. Web ways keep requiring one. */
  readonly needsScreenshot: boolean;
}

/** The address a way is reached at: its `reach` when that is a web address, else null. */
function addressOf(reach: string): string | null {
  const t = reach.trim();
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}

/**
 * How the product is used, as a list of ways. A record with `use` uses its
 * ways. A record with an `app_url` and no `use` is read as ONE web way:
 * start with the run command, ready when the address answers, reach it at the
 * address, drive it with a browser, proof is a screenshot. A record with
 * neither has no ways.
 *
 * @param m - The manifest, or any part of one that has these fields.
 * @returns The ways, in the order written.
 */
export function waysOf(m: WayInput): readonly ResolvedWay[] {
  if (m.use !== undefined) {
    return m.use.ways.map((w) => ({ ...w, address: addressOf(w.reach), needsScreenshot: /screenshot/i.test(w.proof) }));
  }
  if (m.app_url == null || m.app_url === "") return [];
  return [{
    name: "the web page",
    start: m.commands.run,
    ready_when: null,
    reach: m.app_url,
    tools: ["a browser"],
    proof: "a screenshot",
    address: m.app_url,
    needsScreenshot: true,
  }];
}

/**
 * The one way that serves a web address the runner starts and keeps running
 * for the roles: the first way with both an address and a start command.
 * Null for a product with nothing to serve.
 */
export function serverOf(m: WayInput): { readonly address: string; readonly command: string } | null {
  for (const w of waysOf(m)) {
    if (w.address !== null && w.start !== null && w.start.trim() !== "") return { address: w.address, command: w.start };
  }
  return null;
}
