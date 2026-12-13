import { assertValid } from "../lib/schema.js";
import type { SandboxManifest } from "./sandbox.js";

type Service = SandboxManifest["services"][number];

export interface ServiceEdits {
  readonly services?: readonly Service[];
  readonly remove_services?: readonly string[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9./_:@-]*$/;

export function serviceEdits(manifest: SandboxManifest, add: unknown, remove: unknown): ServiceEdits {
  if (add === undefined && remove === undefined) return {};
  if ((add !== undefined && !Array.isArray(add)) || (remove !== undefined && !Array.isArray(remove))) {
    throw new Error("Service edits need lists of service recipes and service names to remove.");
  }
  const additions = (add ?? []) as readonly unknown[];
  const removals = (remove ?? []) as readonly unknown[];
  if (additions.length + removals.length > 20) throw new Error("Edit at most 20 services at a time.");
  const names = new Set<string>();
  for (const name of removals) {
    if (typeof name !== "string" || !NAME.test(name) || names.has(name)) throw new Error("Give each service to remove once, by its name.");
    names.add(name);
  }
  for (const service of additions) {
    if (service === null || typeof service !== "object" || Array.isArray(service)) throw new Error("Give each service as a recipe.");
    const { name, image } = service as { name?: unknown; image?: unknown };
    if (typeof name !== "string" || !NAME.test(name) || names.has(name)) throw new Error("Give each edited service a unique name.");
    if (typeof image !== "string" || !IMAGE.test(image)) throw new Error("Give each edited service a valid container image reference.");
    names.add(name);
  }
  const changes: ServiceEdits = { services: additions as readonly Service[], remove_services: removals as readonly string[] };
  const candidate = { ...manifest, services: applyServiceEdits(manifest.services, changes) };
  assertValid("sandbox", candidate);
  const ports = new Set<number>();
  for (const service of candidate.services) {
    for (const port of new Set([service.port, ...(service.extra_ports ?? [])])) {
      if (ports.has(port)) throw new Error("Two sandbox services cannot use the same host port.");
      ports.add(port);
    }
  }
  return changes;
}

export function applyServiceEdits(services: readonly Service[], changes: ServiceEdits): readonly Service[] {
  if (changes.services === undefined && changes.remove_services === undefined) return services;
  const next = new Map(services.map((service) => [service.name, service]));
  for (const name of changes.remove_services ?? []) next.delete(name);
  for (const service of changes.services ?? []) next.set(service.name, service);
  return [...next.values()];
}

export type EditableCommand = "build" | "test" | "coverage";
export type CommandEdits = Partial<Record<EditableCommand, string | null>>;

export function commandEdits(raw: unknown): CommandEdits {
  if (raw === undefined) return {};
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Give command edits as a map of command names to shell text or null.");
  }
  const edits: CommandEdits = {};
  for (const [name, text] of Object.entries(raw as Record<string, unknown>)) {
    if (name !== "build" && name !== "test" && name !== "coverage") {
      throw new Error("The available command edits are build, test, and coverage.");
    }
    if (text !== null && (typeof text !== "string" || !text.trim() || text.length > 16_384 || text.includes("\0"))) {
      throw new Error(`Give ${name} a shell command of at most 16,384 characters, or null to remove it.`);
    }
    edits[name] = text;
  }
  return edits;
}
