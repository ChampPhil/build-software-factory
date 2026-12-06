import { claudeAdapter } from "./claude.js";
import { cursorAdapter, unwrapUserQuery } from "./cursor.js";
import { roleOf, type HarnessAdapter, type Attribution } from "./types.js";

export * from "./types.js";
export { claudeAdapter, cursorAdapter, unwrapUserQuery };

const registry = new Map<string, HarnessAdapter>([
  ["claude", claudeAdapter],
  ["cursor", cursorAdapter],
]);

/** Register a reader for a new harness. This is the whole cost of supporting one. */
export function registerAdapter(adapter: HarnessAdapter): void {
  registry.set(adapter.id, adapter);
}

/**
 * Used when the caller does not say which harness wrote the file. A record
 * with a `type: "user"` envelope is read as Claude Code, a bare `role` one as
 * Cursor.
 */
export const defaultAdapter: HarnessAdapter = {
  id: "default",
  attribute(rec): Attribution | null {
    if (roleOf(rec) !== "user") return null;
    return (rec["type"] === "user" ? claudeAdapter : cursorAdapter).attribute(rec);
  },
};

/** The adapter for a session source, or the shape-sniffing default when the source is unknown. */
export function adapterFor(source: string | undefined): HarnessAdapter {
  return (source !== undefined ? registry.get(source) : undefined) ?? defaultAdapter;
}
