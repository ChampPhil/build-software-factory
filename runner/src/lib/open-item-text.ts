import { ifBroken } from "./factory-fault.js";
import { workItemPath, type FactoryStore } from "./store.js";

/**
 * What an open request says, as text.
 *
 * A request filed with a title alone is stored with no description (`null`),
 * which is a sound record and reads here as "". Every caller compares this
 * text with something else, so each one gets a string and none has to know
 * that a description can be missing. `null` means the record itself could not
 * be read; `whenBroken` says what that costs the caller.
 */
export async function openItemText(store: FactoryStore, workItem: string, whenBroken: string): Promise<string | null> {
  const doc = await store.get<{ body?: string | null }>(workItemPath(workItem), "work-item").catch(ifBroken("an open request's record", null, whenBroken));
  if (doc === null || doc === undefined) return null;
  return typeof doc.body === "string" ? doc.body : "";
}
