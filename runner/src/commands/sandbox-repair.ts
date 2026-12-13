import { assertValid } from "../lib/schema.js";
import { nameProblem } from "./sandbox-settings.js";
import type { SandboxManifest } from "./sandbox.js";

/** Apply the successful run-local edits without accepting any credential values. */
export function applyEnvRepair(manifest: SandboxManifest, edits: unknown): SandboxManifest {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 50) throw new Error("Expected 1 to 50 sandbox edits.");
  const env = new Map(manifest.env.map((v) => [v.name, v]));
  for (const edit of edits as readonly unknown[]) {
    if (edit === null || typeof edit !== "object" || Object.keys(edit).some((key) => !["why", "unset", "secret_as"].includes(key))) {
      throw new Error("A sandbox edit can only carry a reason, names to remove, and secret references.");
    }
    const { why, unset, secret_as: aliases } = edit as { why?: unknown; unset?: unknown; secret_as?: unknown };
    if (typeof why !== "string" || why.trim() === "" || why.length > 300 || !Array.isArray(unset) || !Array.isArray(aliases) || unset.length + aliases.length > 20) {
      throw new Error("Each sandbox edit must give a reason and at most 20 setting names or references.");
    }
    for (const name of unset) {
      if (typeof name !== "string" || nameProblem(name) !== null) throw new Error("The edit cannot remove a reserved or invalid name.");
      env.delete(name);
    }
    for (const alias of aliases) {
      const parsed = typeof alias === "string" ? /^([A-Za-z_]\w*)=([A-Za-z_]\w*)$/.exec(alias) : null;
      const name = parsed?.[1];
      const secret = parsed?.[2];
      if (name === undefined || secret === undefined || nameProblem(name) !== null || nameProblem(secret) !== null) {
        throw new Error("The edit must refer to a stored test credential using valid names.");
      }
      env.set(name, { name, secret, kind: "test_mode", why: why.replace(/\s+/g, " ").trim() });
    }
  }
  const candidate = { ...manifest, env: [...env.values()] };
  assertValid("sandbox", candidate);
  return candidate;
}
