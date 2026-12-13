import { assertValid } from "../lib/schema.js";
import { appPortEdit, applyAppEdits, applyServiceEdits, commandEdits, serviceEdits } from "./sandbox-recipe-edits.js";
import { assertTestCredentials } from "./sandbox.js";
import { nameProblem } from "./sandbox-settings.js";
import type { SandboxManifest } from "./sandbox.js";

/** Apply the successful run-local edits without accepting any credential values. */
export function applySandboxRepair(manifest: SandboxManifest, edits: unknown): SandboxManifest {
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > 50) throw new Error("Expected 1 to 50 sandbox edits.");
  let services = manifest.services;
  let app = manifest;
  const env = new Map(manifest.env.map((v) => [v.name, v]));
  for (const edit of edits as readonly unknown[]) {
    if (edit === null || typeof edit !== "object" || Object.keys(edit).some((key) => !["why", "unset", "secret_as", "services", "remove_services", "commands", "app_port"].includes(key))) {
      throw new Error("Use setting names, test credential references, service edits, or commands in a shared repair.");
    }
    const { why, unset, secret_as: aliases, services: add, remove_services: remove, commands: commandChange, app_port: appPort } = edit as Record<string, unknown>;
    if (typeof why !== "string" || why.trim() === "" || why.length > 300 || !Array.isArray(unset) || !Array.isArray(aliases) || unset.length + aliases.length > 20) {
      throw new Error("Each sandbox edit must give a reason and at most 20 setting names or references.");
    }
    if (commandChange !== undefined || appPort !== undefined) app = applyAppEdits(app, commandEdits(commandChange), appPortEdit(appPort));
    const serviceChange = serviceEdits({ ...manifest, services }, add, remove);
    for (const service of serviceChange.services ?? []) assertTestCredentials(service.env ?? {});
    services = applyServiceEdits(services, serviceChange);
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
  const candidate = { ...app, services, env: [...env.values()] };
  assertValid("sandbox", candidate);
  return candidate;
}
