import { describe, expect, it } from "vitest";
import { mergeOptimisticChats, type RecentChatSummary } from "../lib/optimistic-chats";

describe("0ms optimistic chat sidebar", () => {
  it("prepends newly sent chats immediately before state.json catches up", () => {
    const persisted: RecentChatSummary[] = [
      { id: "chat_old", title: "Older chat", updated_at: "2026-12-16T05:00:00.000Z", spent_usd: 0.1 },
    ];
    const optimistic: RecentChatSummary[] = [
      { id: "chat_new", title: "Brand new chat", updated_at: "2026-12-16T06:00:00.000Z", spent_usd: 0 },
    ];
    const merged = mergeOptimisticChats(persisted, optimistic);
    expect(merged.map((c) => c.id)).toEqual(["chat_new", "chat_old"]);
  });

  it("deduplicates automatically once state.recent_chats includes the chat id", () => {
    const persisted: RecentChatSummary[] = [
      { id: "chat_new", title: "Persisted title", updated_at: "2026-12-16T06:00:05.000Z", spent_usd: 0.05 },
    ];
    const optimistic: RecentChatSummary[] = [
      { id: "chat_new", title: "Optimistic title", updated_at: "2026-12-16T06:00:00.000Z", spent_usd: 0 },
    ];
    const merged = mergeOptimisticChats(persisted, optimistic);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("Persisted title");
  });
});
