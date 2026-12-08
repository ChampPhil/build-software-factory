import { describe, it, expect } from "vitest";
import { DataRefStore } from "../src/lib/dataref.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";

describe("the factory's data ref, against the Git Data API's real paths", () => {
  it("can be written more than once", async () => {
    const { gh, calls } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    await store.commit([{ path: "a.json", content: "1" }], "first");
    await store.commit([{ path: "b.json", content: "2" }], "second");
    await store.commit([{ path: "a.json", content: "3" }], "third");
    expect(await store.read("a.json")).toBe("3");
    expect(await store.read("b.json")).toBe("2");
    // Every move of the ref is one compare-and-swap through GraphQL: no REST
    // ref update, which cannot say what the ref must still point at.
    expect(calls.filter((c) => c.includes("/git/refs"))).toHaveLength(0);
    expect(calls.filter((c) => c === "POST graphql")).toHaveLength(4);
  });

  it("removing a path the ref does not hold is a no-op, not a crash", async () => {
    // `bsf run decide` removed a live-run record that its own run never wrote,
    // and GitHub's 422 ended the run after the verifier's verdict: the builder
    // never got the findings back.
    const { gh } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    const first = await store.commit([{ path: "a.json", content: "1" }], "first");
    // Only absent deletes: nothing to write, the ref stays where it was.
    expect(await store.commit([{ path: "live/never-written.json", content: null }], "remove")).toBe(first);
    // Mixed with real changes: the absent delete is dropped, the rest land.
    await store.commit(
      [
        { path: "live/never-written.json", content: null },
        { path: "a.json", content: null },
        { path: "b.json", content: "2" },
      ],
      "mixed",
    );
    expect(await store.read("a.json")).toBeNull();
    expect(await store.read("b.json")).toBe("2");
    // Replaying the same removal is idempotent.
    await store.commit([{ path: "a.json", content: null }, { path: "b.json", content: "2" }], "again");
    expect(await store.read("b.json")).toBe("2");
  });

  it("reads a tree and a blob once per command, however many files it reads", async () => {
    // Four calls a read made a rollup over every run and work item spend an
    // App installation's hourly limit.
    const { gh, calls } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    await store.commit([{ path: "a.json", content: "1" }, { path: "b.json", content: "2" }], "first");
    calls.length = 0;
    for (let i = 0; i < 5; i++) {
      await store.read("a.json");
      await store.read("b.json");
    }
    expect(calls.filter((c) => c.includes("/git/trees/"))).toHaveLength(1);
    expect(calls.filter((c) => c.includes("/git/blobs/"))).toHaveLength(2);
    // A new commit is a new tree, read fresh.
    await store.commit([{ path: "a.json", content: "3" }], "second");
    expect(await store.read("a.json")).toBe("3");
  });

  it("merges a ledger write with what another writer committed after it read", async () => {
    const { FactoryStore, LEDGER } = await import("../src/lib/store.js");
    const { gh } = fakeDataGitHub();
    const led = (open: unknown[]) => JSON.stringify({ schema: "ledger/1", updated_at: "2026-11-21T00:00:00Z", open, recent: [], merge_queue: [] });
    const A = "wi_01M7ZGEAFGTTWNPPHGYVCCPVAK";
    const B = "wi_01M7ZGEBERHW6JBHKTMV3MNV3W";
    await new FactoryStore(gh).put([{ path: LEDGER, content: led([{ work_item: A, pipeline: "product_work", status: "running" }]) }], "seed");

    const run = new FactoryStore(gh);
    const read = await run.ledger("2026-11-21T00:00:00Z");
    // Meanwhile intake queues another item.
    const intake = new FactoryStore(gh);
    const l2 = await intake.ledger("2026-11-21T00:00:00Z");
    await intake.put([{ path: LEDGER, content: JSON.stringify({ ...l2, open: [...l2.open, { work_item: B, pipeline: "product_work", status: "queued" }] }) }], "intake");
    // The run writes back what it read, with its own item changed.
    await run.put([{ path: LEDGER, content: JSON.stringify({ ...read, open: read.open.map((o) => ({ ...o, status: "in_review" })) }) }], "run");

    const after = await new FactoryStore(gh).ledger("x");
    expect(after.open.map((o) => `${o.work_item.slice(-4)}:${o.status}`)).toEqual(["PVAK:in_review", "NV3W:queued"]);
  });
});

describe("a ref that cannot be read", () => {
  it("is nothing only when it is not there, and an error otherwise", async () => {
    const failing = (message: string) => new DataRefStore({ repo: "o/r", get: async () => { throw new Error(message); } } as never);
    expect(await failing("gh: Not Found (HTTP 404)").read("a.json")).toBeNull();
    await expect(failing("gh: You have exceeded a secondary rate limit (HTTP 403)").read("a.json")).rejects.toThrow(/rate limit/);
  });
});

describe("a write that another writer overtook", () => {
  it("is refused on the spot and made again on the new head, losing nothing", async () => {
    const { gh, refs } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    await store.commit([{ path: "a.json", content: "1" }], "seed");
    const read = await store.head();
    // Another writer lands between this read and this write.
    await new DataRefStore(gh).commit([{ path: "b.json", content: "2" }], "other");
    await expect(store.commit([{ path: "c.json", content: "3" }], "late", read)).rejects.toMatchObject({ name: "RefMoved" });
    // The refused write changed nothing.
    expect(await new DataRefStore(gh).read("b.json")).toBe("2");
    expect(await new DataRefStore(gh).read("c.json")).toBeNull();
    // The retrying form builds on the new head and lands.
    await store.commitWithRetry(async () => [{ path: "c.json", content: "3" }], "late, again");
    const fresh = new DataRefStore(gh);
    expect([await fresh.read("a.json"), await fresh.read("b.json"), await fresh.read("c.json")]).toEqual(["1", "2", "3"]);
    expect(refs.size).toBe(1);
  });

  it("is told apart from a real failure by reading the ref again, not by the error's words", async () => {
    const { gh } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    await store.commit([{ path: "a.json", content: "1" }], "seed");
    const realSend = gh.send.bind(gh);
    // GitHub is down for ref updates: the ref did not move, so this is a real failure.
    gh.send = (async (method: string, path: string, body: { query?: string }) => {
      if (path === "graphql" && body.query?.includes("updateRefs(")) throw new Error("gh: Something went wrong while executing your query.");
      return realSend(method as "POST", path, body);
    });
    await expect(store.commit([{ path: "a.json", content: "2" }], "update")).rejects.not.toMatchObject({ name: "RefMoved" });
    gh.send = realSend;
    expect(await new DataRefStore(gh).read("a.json")).toBe("1");
  });

  it("is never lost when many writers write at once", async () => {
    const { gh } = fakeDataGitHub();
    const add = (k: string) =>
      new DataRefStore(gh).updateJson<Record<string, true>, void>("keys.json", (c) => ({ next: c?.[k] === true ? null : { ...(c ?? {}), [k]: true }, result: undefined }), k, 60);
    await Promise.all(Array.from({ length: 20 }, (_, i) => add(`k${i}`)));
    const keys = JSON.parse((await new DataRefStore(gh).read("keys.json"))!) as Record<string, true>;
    expect(Object.keys(keys).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `k${i}`).sort());
  });

  it("reads from the commit it writes on, even in a store pinned earlier", async () => {
    const { gh } = fakeDataGitHub();
    await new DataRefStore(gh).commit([{ path: "log.txt", content: "a\n" }], "seed");
    const store = new DataRefStore(gh);
    await store.pin();
    // Another run appends after this one pinned, and before it writes.
    await new DataRefStore(gh).commit([{ path: "log.txt", content: "a\nb\n" }], "other");
    await store.commitWithRetry(async () => [{ path: "log.txt", content: `${(await store.read("log.txt")) ?? ""}c\n` }], "append");
    expect(await new DataRefStore(gh).read("log.txt")).toBe("a\nb\nc\n");
  });

  it("lands every append when many pinned runs record at once", async () => {
    const { gh } = fakeDataGitHub();
    await new DataRefStore(gh).commit([{ path: "log.txt", content: "" }], "seed");
    const append = async (k: string) => {
      const store = new DataRefStore(gh);
      await store.pin();
      await store.commitWithRetry(async () => [{ path: "log.txt", content: `${(await store.read("log.txt")) ?? ""}${k}\n` }], k);
    };
    await Promise.all(Array.from({ length: 12 }, (_, i) => append(`e${i}`)));
    const lines = ((await new DataRefStore(gh).read("log.txt")) ?? "").split("\n").filter(Boolean);
    expect(lines.sort()).toEqual(Array.from({ length: 12 }, (_, i) => `e${i}`).sort());
  });

  it("is written with no wait after it lands", async () => {
    const { gh } = fakeDataGitHub();
    const store = new DataRefStore(gh);
    const from = Date.now();
    for (let i = 0; i < 5; i++) await store.updateJson<{ n: number }, void>("n.json", (c) => ({ next: { n: (c?.n ?? 0) + 1 }, result: undefined }), "count");
    expect(Date.now() - from).toBeLessThan(1000);
  });
});

describe("cutting the media ref's history", () => {
  it("keeps only what is listed", async () => {
    const { MEDIA_REF } = await import("../src/lib/dataref.js");
    const { gh } = fakeDataGitHub();
    const media = new DataRefStore(gh, MEDIA_REF);
    await media.commit([{ path: "keep.png", content: "k" }, { path: "drop.png", content: "d" }], "seed");
    await media.replaceWith(["keep.png"], "cut");
    expect(await new DataRefStore(gh, MEDIA_REF).list()).toEqual(["keep.png"]);
  });
});

describe("reading many records", () => {
  it("fetches them a hundred to a request, and reads none of them again", async () => {
    const { gh, calls } = fakeDataGitHub();
    const writer = new DataRefStore(gh);
    await writer.commit(Array.from({ length: 150 }, (_, i) => ({ path: `steps/${i}.json`, content: String(i) })), "seed");
    const held = new Map<string, string>();
    const realGet = gh.get.bind(gh);
    const realSend = gh.send.bind(gh);
    // A second client, with nothing cached, as the next command would be.
    const next = {
      repo: gh.repo,
      get: async (url: string) => realGet(url),
      send: async (method: string, url: string, body: { query?: string }) => {
        if (url !== "graphql") return realSend(method as "POST", url, body);
        calls.push("POST graphql");
        const shas = [...body.query!.matchAll(/(b\d+):object\(oid:"([^"]+)"\)/g)];
        const repository: Record<string, unknown> = {};
        for (const [, alias, sha] of shas) {
          const blob = await realGet<{ content: string }>(`repos/${gh.repo}/git/blobs/${sha}`);
          held.set(sha!, blob.content);
          repository[alias!] = { text: Buffer.from(blob.content, "base64").toString("utf8"), isTruncated: false, isBinary: false };
        }
        return { data: { repository } };
      },
    } as unknown as typeof gh;
    const store = new DataRefStore(next);
    await store.preload(["steps/"]);
    calls.length = 0;
    for (let i = 0; i < 150; i++) expect(await new DataRefStore(next).read(`steps/${i}.json`)).toBe(String(i));
    expect(calls.filter((c) => c.includes("/git/blobs/"))).toHaveLength(0);
    expect(held.size).toBe(150);
  });
});
