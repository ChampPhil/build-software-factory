import type { SandboxRecipe } from "@bsf/shared";

/**
 * What a repaired recipe gives up or reaches for compared with the one before it.
 * A repair that only fixes how the machine starts has all three lists empty.
 */
export interface RecipeComparison {
  /** Things that used to be there and are gone: a service, an app, a check, the starting data. */
  readonly removed: readonly string[];
  /** Tests that may now be easier to pass: a readiness test or a check that was changed, or a shorter wait. */
  readonly weakened: readonly string[];
  /** Places or values the machine may now reach that it could not before: a new host, a secret, a bigger machine. */
  readonly widened: readonly string[];
  /** True when any list above is not empty. A repair like that is refused and must try again. */
  readonly needsPerson: boolean;
}

/** The waits the machine uses when a recipe does not name one. A repair is measured against what was really in force. */
const DEFAULT_SERVICE_WAIT = 60;
const DEFAULT_DAEMON_WAIT = 90;
const DEFAULT_CHECK_WAIT = 600;

function byName<T extends { readonly name: string }>(list: readonly T[]): Map<string, T> {
  return new Map(list.map((x) => [x.name, x]));
}

/** A hostname (with any port left off) from an image reference, or null when it is the default public registry. */
export function imageRegistryHost(image: string): string | null {
  const first = image.split("/")[0] ?? "";
  if (image.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")) return first.toLowerCase();
  return null;
}

/** The names a value pulls in with ${NAME}. */
function valueReferences(env: Readonly<Record<string, string>> | undefined): Set<string> {
  const out = new Set<string>();
  for (const v of Object.values(env ?? {})) for (const m of v.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) out.add(m[1]!);
  return out;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
}

export function compareRecipes(before: SandboxRecipe, after: SandboxRecipe): RecipeComparison {
  const removed: string[] = [];
  const weakened: string[] = [];
  const widened: string[] = [];

  /* services */
  const afterServices = byName(after.services);
  const beforeServiceRefs = new Set(before.services.flatMap((s) => [...valueReferences(s.env)]));
  for (const svc of before.services) {
    const next = afterServices.get(svc.name);
    if (!next) { removed.push(`the helper service "${svc.name}" was taken out`); continue; }
    if (next.ready !== svc.ready) weakened.push(`the test that "${svc.name}" is ready was changed`);
    if ((next.timeout_sec ?? DEFAULT_SERVICE_WAIT) < (svc.timeout_sec ?? DEFAULT_SERVICE_WAIT)) weakened.push(`the wait for "${svc.name}" was made shorter`);
    if (svc.image && !next.image && !next.command) removed.push(`"${svc.name}" no longer starts anything`);
    if (next.image) {
      const host = imageRegistryHost(next.image);
      if (host && host !== (svc.image ? imageRegistryHost(svc.image) : null)) widened.push(`"${svc.name}" is now downloaded from a new place (${host})`);
    }
  }
  for (const svc of after.services) {
    if (before.services.some((b) => b.name === svc.name)) continue;
    if (svc.image) {
      const host = imageRegistryHost(svc.image);
      if (host) widened.push(`a new helper service "${svc.name}" is downloaded from ${host}`);
    }
  }
  for (const svc of after.services) for (const ref of valueReferences(svc.env)) if (!beforeServiceRefs.has(ref)) widened.push(`"${svc.name}" now reads the value ${ref}`);

  /* apps */
  const afterDaemons = byName(after.daemons);
  const beforeDaemonRefs = new Set(before.daemons.flatMap((d) => [...valueReferences(d.env)]));
  for (const d of before.daemons) {
    const next = afterDaemons.get(d.name);
    if (!next) { removed.push(`the app "${d.name}" was taken out`); continue; }
    if (next.ready !== d.ready) weakened.push(`the test that "${d.name}" is ready was changed`);
    if ((next.timeout_sec ?? DEFAULT_DAEMON_WAIT) < (d.timeout_sec ?? DEFAULT_DAEMON_WAIT)) weakened.push(`the wait for "${d.name}" was made shorter`);
  }
  for (const d of after.daemons) for (const ref of valueReferences(d.env)) if (!beforeDaemonRefs.has(ref)) widened.push(`"${d.name}" now reads the value ${ref}`);

  /* checks */
  const afterChecks = byName(after.checks);
  for (const c of before.checks) {
    const next = afterChecks.get(c.name);
    if (!next) { removed.push(`the check "${c.name}" was taken out`); continue; }
    if (next.command !== c.command) weakened.push(`the command of the check "${c.name}" was changed`);
    if ((next.timeout_sec ?? DEFAULT_CHECK_WAIT) < (c.timeout_sec ?? DEFAULT_CHECK_WAIT)) weakened.push(`the wait for the check "${c.name}" was made shorter`);
  }

  if (after.setup.length < before.setup.length) removed.push("a setup step was taken out");
  if (before.seed && !after.seed) removed.push("the starting data step was taken out");

  /* reach */
  const beforeHosts = new Set(before.egress.map((h) => h.toLowerCase()));
  for (const host of after.egress) if (!beforeHosts.has(host.toLowerCase())) widened.push(`the machine may now reach ${host}`);

  const beforeSecrets = new Set(before.env.map((e) => e.secret).filter((x): x is string => Boolean(x)));
  for (const e of after.env) {
    if (e.secret && !beforeSecrets.has(e.secret)) widened.push(`the machine now reads the secret "${e.secret}" (as ${e.name})`);
  }
  // A plain value that used to be a secret is not a widening, but a secret swapped for another name is caught above.

  if (!sameSet(Array.isArray(before.runs_on) ? before.runs_on : [before.runs_on], Array.isArray(after.runs_on) ? after.runs_on : [after.runs_on])) {
    widened.push("the kind of computer the machine runs on was changed");
  }

  return { removed, weakened, widened, needsPerson: removed.length + weakened.length + widened.length > 0 };
}
