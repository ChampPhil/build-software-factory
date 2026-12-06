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
    // Created once, then updated at git/refs/<ref>.
    expect(calls.filter((c) => c.startsWith("POST") && c.endsWith("/git/refs"))).toHaveLength(1);
    expect(calls.filter((c) => c === "PATCH repos/o/r/git/refs/factory/data")).toHaveLength(2);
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

describe("a command someone is waiting on checks its writes afterwards", () => {
  it("returns at once, and makes a dropped write and the ones after it again, in order", async () => {
    const { checkWrites, checkWritesLater } = await import("../src/lib/dataref.js");
    const { gh } = fakeDataGitHub();
    const dropped = new Set<string>();
    const realGet = gh.get.bind(gh);
    gh.get = (async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: dropped.has(cmp[1]!) ? "diverged" : "ahead" } : realGet(url);
    }) as typeof gh.get;
    const store = new DataRefStore(gh);
    store.verifyDelaysMs = [1];
    const made: string[] = [];
    const add = (v: string) =>
      store.updateJson<{ v: string[] }, void>("t.json", (c) => {
        made.push(v);
        return { next: c?.v.includes(v) === true ? null : { v: [...(c?.v ?? []), v] }, result: undefined };
      }, v);
    checkWritesLater();
    try {
      await add("a");
      dropped.add((await store.head())!);
      await add("b");
      expect(made).toEqual(["a", "b"]);
      await checkWrites();
      expect(made).toEqual(["a", "b", "a", "b"]);
      await checkWrites();
      expect(made).toHaveLength(4);
    } finally {
      checkWritesLater(false);
    }
  });
});

describe("a write nobody asked to have checked", () => {
  it("is checked when the command ends and made again if dropped, once", async () => {
    const { checkWrites } = await import("../src/lib/dataref.js");
    const { FactoryStore } = await import("../src/lib/store.js");
    const { gh } = fakeDataGitHub();
    const dropped = new Set<string>();
    const realGet = gh.get.bind(gh);
    gh.get = (async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: dropped.has(cmp[1]!) ? "diverged" : "ahead" } : realGet(url);
    }) as typeof gh.get;
    const store = new FactoryStore(gh);
    store.data.verifyDelaysMs = [1];
    let commits = 0;
    const real = store.data.commit.bind(store.data);
    store.data.commit = async (...a: Parameters<typeof real>) => { commits++; return real(...a); };
    await store.put([{ path: "audit.json", content: "{}\n" }], "audit");
    dropped.add((await store.data.head())!);
    await store.data.commit([{ path: "other.txt", content: "x" }], "another writer");
    commits = 0;
    await checkWrites();
    expect(commits).toBe(1);
    await store.put([{ path: "live/run_x.txt", content: "now\n" }], "live progress");
    dropped.add((await store.data.head())!);
    commits = 0;
    await checkWrites();
    expect(commits).toBe(0);
  });
});

describe("a write found missing while someone waits", () => {
  it("is made again at once, without sitting out the later check", async () => {
    const { checkWrites, checkWritesLater, redoDroppedNow } = await import("../src/lib/dataref.js");
    const { gh } = fakeDataGitHub();
    const dropped = new Set<string>();
    const realGet = gh.get.bind(gh);
    gh.get = (async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: dropped.has(cmp[1]!) ? "diverged" : "ahead" } : realGet(url);
    }) as typeof gh.get;
    const store = new DataRefStore(gh);
    // A check that would take a minute: nothing here may wait for it.
    store.verifyDelaysMs = [60_000];
    const made: string[] = [];
    const add = (v: string) =>
      store.updateJson<{ v: string[] }, void>("t.json", (c) => {
        made.push(v);
        return { next: c?.v.includes(v) === true ? null : { v: [...(c?.v ?? []), v] }, result: undefined };
      }, v);
    checkWritesLater();
    try {
      await add("a");
      dropped.add((await store.head())!);
      // Something else is written after it, over what the dropped write left.
      await store.commit([{ path: "other.json", content: "1" }], "other");
      await redoDroppedNow();
      expect(made).toEqual(["a", "a"]);
      dropped.clear();
      store.verifyDelaysMs = [1];
      await checkWrites();
      expect(made).toEqual(["a", "a"]);
    } finally {
      checkWritesLater(false);
    }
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

describe("a dropped write found while a loop is waiting for a reply", () => {
  it("is made again with the writes after it, without waiting to check any of them", async () => {
    const { checkWrites, checkWritesLater } = await import("../src/lib/dataref.js");
    const { gh } = fakeDataGitHub();
    const dropped = new Set<string>();
    const realGet = gh.get.bind(gh);
    gh.get = (async (url: string) => {
      const cmp = /\/compare\/(\w+)\.\.\./.exec(url);
      return cmp !== null ? { status: dropped.has(cmp[1]!) ? "diverged" : "ahead" } : realGet(url);
    }) as typeof gh.get;
    const store = new DataRefStore(gh);
    store.verifyDelaysMs = [400];
    let n = 0;
    const add = (v: string) => store.updateJson<{ v: string[] }, void>("t.json", (c) => ({ next: { v: [...(c?.v ?? []), `${v}${n++}`] }, result: undefined }), v);
    checkWritesLater();
    try {
      await add("a");
      dropped.add((await store.head())!);
      await add("b");
      await add("c");
      await new Promise((r) => setTimeout(r, 450));
      const from = Date.now();
      await checkWrites({ dueOnly: true });
      // Three writes made again; waiting to check each would take over a second.
      expect(Date.now() - from).toBeLessThan(350);
      expect(n).toBe(6);
      dropped.clear();
      await checkWrites();
      expect(n).toBe(6);
    } finally {
      checkWritesLater(false);
    }
  });
});
