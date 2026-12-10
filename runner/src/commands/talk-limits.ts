import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Policy } from "../lib/types.js";
import { waysOf, type WayInput } from "../lib/ways.js";

/**
 * What the conversation is told about the factory itself, from the files that
 * define it, so a clash between the repository's own rules and the factory's
 * limits comes up before the person agrees, not after the build.
 *
 * Nothing here is a belief about any kind of repository. It states what the
 * policy and the sandbox manifest say, and nothing when they say nothing.
 */

/** No token the factory holds may write here: GitHub refuses it without a permission the App must never have. */
const NEVER_WRITABLE = ".github/workflows/";

interface Capabilities {
  readonly tier?: string;
  readonly tier_reason?: string | null;
  readonly app_url?: string | null;
  readonly commands?: { readonly run?: string | null };
  readonly use?: WayInput["use"];
  readonly capabilities?: {
    readonly exercised?: readonly string[];
    readonly not_exercised?: readonly { readonly what: string; readonly why: string }[];
  };
}

/** The sandbox manifest's account of what can be checked, or null when the factory has not recorded one. */
export function readSandboxCapabilities(root: string): Capabilities | null {
  const file = join(root, ".factory", "sandbox", "manifest.json");
  if (!existsSync(file)) return null;
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as Capabilities;
    return typeof m === "object" && m !== null ? m : null;
  } catch {
    return null;
  }
}

/** The factory's limits on what a request's pull request may change, in plain words. */
export function limitsText(policy: Policy | undefined, pipeline = "product_work"): string {
  const lines = [`- Nothing under \`${NEVER_WRITABLE}\` can be written by the factory at all. GitHub refuses it.`];
  const protectedPaths = policy?.paths?.protected ?? [];
  const excluded = policy?.protected_files?.exclude?.[pipeline] ?? [];
  const how = policy?.protected_files?.policy ?? "request-review";
  if (protectedPaths.length > 0) {
    const list = protectedPaths.map((p) => `\`${p}\``).join(", ");
    lines.push(
      how === "blocked"
        ? `- These paths are protected, and a change to one is refused: ${list}.`
        : how === "fallback-to-issue"
          ? `- These paths are protected, and a change to one becomes an issue instead of a pull request: ${list}.`
          : how === "allowed"
            ? `- These paths are protected, but a change to one is allowed: ${list}.`
            : `- These paths are protected. A change to one is allowed, and the pull request asks a person to review it: ${list}.`,
    );
  }
  if (excluded.length > 0) lines.push(`- For this kind of work these need no extra review: ${excluded.map((p) => `\`${p}\``).join(", ")}.`);
  return lines.join("\n");
}

/** What the sandbox can and cannot check, so the promises are worded and described accurately. */
export function sandboxText(m: Capabilities | null): string {
  if (m === null) {
    return "The factory has not recorded what its sandbox can check for this repository. Do not say promises are checked on the running app. Say they are checked with whatever the sandbox can run.";
  }
  const lines: string[] = [];
  if (m.tier !== undefined) {
    const ways = waysOf({ app_url: m.app_url ?? null, commands: { run: m.commands?.run ?? null }, ...(m.use === undefined ? {} : { use: m.use }) });
    // A product with no address is used through its ways, not through a server.
    const noServer = ways.length > 0 && !ways.some((w) => w.address !== null);
    const names = ways.map((w) => w.name).filter((n) => n.trim() !== "");
    lines.push(
      m.tier === "renders"
        ? noServer
          ? `- The sandbox can use the product the way its users do${names.length > 0 ? ` (${names.join("; ")})` : ""}, so promises about what a person sees or does can be checked on the running app.`
          : "- The sandbox starts the app and an agent can use it the way its users do, so promises about what a person sees or does can be checked on the running app."
        : m.tier === "build_and_test"
          ? noServer
            ? "- The sandbox builds the product and runs its tests. This product is used through its ways, not through a server, so a promise is checked by using it that way where the sandbox can, and by its tests where it cannot."
            : "- The sandbox builds the app and runs its tests, but cannot start it. Promises are checked by tests only, not on a running app."
          : "- The sandbox can neither build nor start the app. Promises are checked by reading the change only.",
    );
    if (typeof m.tier_reason === "string" && m.tier_reason.trim() !== "") lines.push(`  Why not further: ${m.tier_reason.trim()}`);
  }
  const caps = m.capabilities;
  if ((caps?.exercised ?? []).length > 0) lines.push(`- It can exercise: ${caps!.exercised!.join("; ")}.`);
  for (const n of caps?.not_exercised ?? []) lines.push(`- It cannot exercise ${n.what}: ${n.why}`);
  if ((caps?.not_exercised ?? []).length > 0) {
    lines.push("- A promise about anything it cannot exercise will be checked by tests only. Tell the person which promises are checked by tests only, in the message you post with them, or ask whether that is enough.");
  }
  return lines.join("\n");
}
