/**
 * `bsf migrate found-in`: put each work item's runs back to the runs it started.
 *
 * `runs` on a work item once held two things: the runs the item started, and,
 * for an item filed by review, the runs its findings came from (so merging the
 * hardening item's PR marked another request's run as merged). The second is
 * now `found_in`. For items written before that, a run in `runs` whose own
 * record names a different work item is evidence, not the item's, and moves.
 *
 * It only moves entries whose record says so: a run with no record yet (still
 * live) stays where it was. Running it again finds nothing to move.
 */
import type { GitHub } from "../lib/github.js";
import { FactoryStore, json, runPath, workItemPath } from "../lib/store.js";
import { ifBroken } from "../lib/factory-fault.js";

export interface FoundInItem {
  readonly id: string;
  readonly runs?: readonly string[];
  readonly found_in?: readonly string[];
  readonly [k: string]: unknown;
}

/**
 * The item with the runs that are not its own moved to `found_in`, or null when
 * there is nothing to move.
 *
 * @param item - the work item
 * @param workItemOfRun - the work item a run's record names; null or undefined when the run has no record
 */
export function migrateFoundIn<T extends FoundInItem>(item: T, workItemOfRun: (runId: string) => string | null | undefined): T | null {
  const own: string[] = [];
  const foreign: string[] = [];
  for (const r of item.runs ?? []) {
    const owner = workItemOfRun(r);
    (owner !== null && owner !== undefined && owner !== item.id ? foreign : own).push(r);
  }
  if (foreign.length === 0) return null;
  const found = [...new Set([...(item.found_in ?? []), ...foreign])];
  return { ...item, runs: own, found_in: found };
}

export interface FoundInReport {
  readonly items: number;
  readonly migrated: readonly { readonly work_item: string; readonly moved: readonly string[] }[];
}

/** Migrate every work item on the data ref, in one commit. Nothing to move writes nothing. */
export async function migrateFoundInRef(gh: GitHub, now: string): Promise<FoundInReport> {
  const store = new FactoryStore(gh);
  const paths = (await store.data.list("work-items/")).filter((p) => p.endsWith(".json"));
  const owners = new Map<string, string | null>();
  const ownerOf = async (runId: string): Promise<string | null> => {
    if (!owners.has(runId)) {
      const run = await store.data.readJson<{ work_item?: string }>(runPath(runId)).catch(ifBroken("a run's record", null, "It is skipped."));
      owners.set(runId, typeof run?.work_item === "string" ? run.work_item : null);
    }
    return owners.get(runId) ?? null;
  };
  const changes: { path: string; content: string }[] = [];
  const migrated: { work_item: string; moved: string[] }[] = [];
  for (const p of paths) {
    const item = await store.data.readJson<FoundInItem>(p).catch(ifBroken("a request's record", null, "It is skipped."));
    if (item === null || (item.runs ?? []).length === 0) continue;
    for (const r of item.runs ?? []) await ownerOf(r);
    const next = migrateFoundIn(item, (r) => owners.get(r));
    if (next === null) continue;
    changes.push({ path: workItemPath(item.id), content: json(next) });
    migrated.push({ work_item: item.id, moved: (item.runs ?? []).filter((r) => !(next.runs ?? []).includes(r)) });
  }
  if (changes.length > 0) await store.put(changes, `migrate: ${migrated.length} work item(s) keep only their own runs in runs, the rest in found_in (${now})`);
  return { items: paths.length, migrated };
}
