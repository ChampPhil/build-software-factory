import type { StateChatSummary } from "@bsf/shared";

export type RecentChatSummary = StateChatSummary;

const TTL_MS = 15 * 60_000;

function storageKey(repo: string | null): string {
  return `bsf:opt-chats:${repo ?? "default"}`;
}

export function loadOptimisticChats(repo: string | null): readonly RecentChatSummary[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = sessionStorage.getItem(storageKey(repo));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentChatSummary[];
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - TTL_MS;
    return parsed.filter((c) => typeof c?.id === "string" && Date.parse(c.updated_at) >= cutoff);
  } catch {
    return [];
  }
}

export function saveOptimisticChats(repo: string | null, chats: readonly RecentChatSummary[]): void {
  if (typeof window === "undefined") return;
  try {
    const cutoff = Date.now() - TTL_MS;
    const fresh = chats.filter((c) => Date.parse(c.updated_at) >= cutoff).slice(0, 20);
    sessionStorage.setItem(storageKey(repo), JSON.stringify(fresh));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Merges optimistic local chats with persisted `state.recent_chats`.
 * Persisted entries win on matching `id`; remaining optimistic entries appear
 * immediately at the top in 0ms until GitHub Actions updates `state.json`.
 */
export function mergeOptimisticChats(
  persisted: readonly RecentChatSummary[],
  optimistic: readonly RecentChatSummary[],
): readonly RecentChatSummary[] {
  const seen = new Set(persisted.map((c) => c.id));
  const merged = [...persisted, ...optimistic.filter((c) => !seen.has(c.id))];
  return merged.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}
