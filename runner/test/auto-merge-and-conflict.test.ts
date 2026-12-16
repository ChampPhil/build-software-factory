import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { StateDoc, WorkItemDoc } from "@bsf/shared";
import { handleMainlinePush } from "../src/commands/check-pr.js";
import type { GitHub } from "../src/lib/github.js";

function makeWorkItem(overrides: Partial<WorkItemDoc>): WorkItemDoc {
  const now = "2026-12-15T12:00:00.000Z";
  return {
    schema: "work-item/2",
    id: "wi_01AAAAAAAAAAAAAAAAAAAAAA01",
    pipeline: "product_work",
    status: "pr_open",
    title: "Add feature X",
    issue: null,
    pr: 42,
    branch: "factory/product_work/01testitem",
    spec_markdown: "Add feature X.",
    spec_version: 1,
    agreed_at: now,
    attempts: 1,
    spent_usd: 0.5,
    blocked_reason: null,
    waiting: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

describe("handleMainlinePush (merged PR sync + automatic conflict resolution)", () => {
  it("marks merged PRs as merged and dispatches conflict pipeline for dirty PRs", async () => {
    const mergedItem = makeWorkItem({ id: "wi_01AAAAAAAAAAAAAAAAAAAAAA01", pr: 10, title: "Merged feature" });
    const dirtyItem = makeWorkItem({ id: "wi_01AAAAAAAAAAAAAAAAAAAAAA02", pr: 11, title: "Conflicting feature", branch: "factory/product_work/dirty" });
    const cleanItem = makeWorkItem({ id: "wi_01AAAAAAAAAAAAAAAAAAAAAA03", pr: 12, title: "Clean feature" });

    const stateDoc: StateDoc = {
      schema: "state/1",
      updated_at: "2026-12-15T12:00:00.000Z",
      recent_chats: [],
      open_items: [mergedItem, dirtyItem, cleanItem],
      recent_runs: [],
      merge_queue: [],
      warm_chat: null,
      metrics: { runs_30d: 0, merged_30d: 0, merged_without_edits_30d: 0, total_cost_usd_30d: 0, avg_duration_sec_30d: 0 },
    };

    const dispatches: Array<Record<string, unknown>> = [];
    const blobs = new Map<string, string>();
    blobs.set("state.json", JSON.stringify(stateDoc));

    const fakeGh = {
      repo: "owner/repo",
      get: async (path: string) => {
        if (path.endsWith("/pulls/10")) return { state: "closed", merged: true, mergeable: null, head: { ref: "factory/product_work/merged" } };
        if (path.endsWith("/pulls/11")) return { state: "open", merged: false, mergeable: false, mergeable_state: "dirty", head: { ref: "factory/product_work/dirty" } };
        if (path.endsWith("/pulls/12")) return { state: "open", merged: false, mergeable: true, mergeable_state: "clean", head: { ref: "factory/product_work/clean" } };
        if (path.includes("/git/ref/heads/")) return { object: { sha: "a".repeat(40) } };
        if (path.includes("/git/ref/factory/data")) return { object: { sha: "a".repeat(40) } };
        if (path.includes("/git/commits/")) return { tree: { sha: "b".repeat(40) } };
        if (path.includes("/git/trees/")) return { tree: [{ path: "state.json", sha: "f".repeat(40), type: "blob" }] };
        if (path.includes("/git/blobs/")) return { content: Buffer.from(blobs.get("state.json")!, "utf8").toString("base64"), encoding: "base64" };
        if (path.includes("/contents/state.json")) return { content: Buffer.from(blobs.get("state.json")!, "utf8").toString("base64"), encoding: "base64" };
        throw new Error(`Unexpected GET ${path}`);
      },
      send: async (_method: string, path: string, body?: unknown) => {
        if (path === "graphql") {
          return { data: { repository: { id: "R_test" }, createCommitOnBranch: { commit: { oid: "e".repeat(40) } } } };
        }
        if (path.includes("/dispatches")) {
          dispatches.push(body as Record<string, unknown>);
          return {};
        }
        if (path.includes("/git/blobs")) return { sha: "c".repeat(40) };
        if (path.includes("/git/trees")) return { sha: "d".repeat(40) };
        if (path.includes("/git/commits")) return { sha: "e".repeat(40) };
        if (path.includes("/git/refs/")) return {};
        return {};
      },
      raw: async (path: string) => {
        if (path.includes("state.json")) {
          return new Response(blobs.get("state.json") ?? "", { status: 200 });
        }
        return new Response("", { status: 404 });
      },
    } as unknown as GitHub;

    // The factory's own settings say how many runs may go at once.
    const repoDir = mkdtempSync(join(tmpdir(), "bsf-push-"));
    mkdirSync(join(repoDir, ".factory", "definition"), { recursive: true });
    writeFileSync(join(repoDir, ".factory", "definition", "factory.yaml"), readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "definition", "factory.yaml"), "utf8"));
    const res = await handleMainlinePush({ gh: fakeGh, repoDir, defaultBranch: "main" });
    expect(res.syncedMerged).toEqual([10]);
    expect(res.conflictDispatched).toEqual([11]);
    expect(dispatches.length).toBe(1);
    expect((dispatches[0]?.["inputs"] as Record<string, unknown>)?.["pipeline"]).toBe("conflict");
  });
});
