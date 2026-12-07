import { describe, it, expect, vi, beforeEach } from "vitest";

const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = {
      readJson: async (p: string) => (files.has(p) ? (JSON.parse(files.get(p)!) as unknown) : null),
      list: async (prefix: string) => [...files.keys()].filter((k) => k.startsWith(prefix)),
    };
    async put(changes: { path: string; content: string | null }[]) {
      for (const c of changes) {
        if (c.content !== null) {
          const schema = real.schemaFor(c.path);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, JSON.parse(c.content));
          files.set(c.path, c.content);
        }
      }
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});

const { migrateFoundIn, migrateFoundInRef } = await import("../src/commands/migrate-found-in.js");

const PRODUCT = "wi_01M964GW00000000000000PROD";
const HARDEN = "wi_01M964GW00000000000000HARD";
const R = (n: number) => `run_01M9609Y0000000000000000${String(n).padStart(2, "0")}`;
const owners: Record<string, string> = { [R(1)]: PRODUCT, [R(2)]: PRODUCT, [R(3)]: PRODUCT, [R(4)]: PRODUCT, [R(5)]: HARDEN };

const hardening: { found_in?: string[]; [k: string]: unknown; id: string; runs: string[] } = {
  schema: "work-item/1", id: HARDEN, created_at: "2026-12-06T16:55:53Z",
  source: { kind: "review", ref: null, actor: "review" }, trigger_class: "self", pipeline: "hardening",
  title: "Harden", body: "", priority: "normal", fingerprint: `sha256:${"b".repeat(64)}`, status: "in_review",
  runs: [R(1), R(2), R(3), R(4), R(5)], pr: 126,
};

describe("migrateFoundIn", () => {
  it("moves runs another item started into found_in and keeps its own", () => {
    const next = migrateFoundIn(hardening, (r) => owners[r]);
    expect(next?.runs).toEqual([R(5)]);
    expect(next?.found_in).toEqual([R(1), R(2), R(3), R(4)]);
  });

  it("is idempotent: the migrated item has nothing left to move", () => {
    const once = migrateFoundIn(hardening, (r) => owners[r])!;
    expect(migrateFoundIn(once, (r) => owners[r])).toBeNull();
  });

  it("keeps a run with no record, and an item with only its own runs", () => {
    expect(migrateFoundIn({ ...hardening, runs: [R(5), R(9)] }, (r) => owners[r])).toBeNull();
  });

  it("does not repeat a run already in found_in", () => {
    const next = migrateFoundIn({ ...hardening, found_in: [R(1)] }, (r) => owners[r]);
    expect(next?.found_in).toEqual([R(1), R(2), R(3), R(4)]);
  });
});

describe("migrateFoundInRef", () => {
  beforeEach(() => {
    files.clear();
    files.set(`work-items/${HARDEN}.json`, JSON.stringify(hardening));
    files.set(`work-items/${PRODUCT}.json`, JSON.stringify({ ...hardening, id: PRODUCT, pipeline: "product_work", runs: [R(1), R(2), R(3), R(4)], pr: 125 }));
    for (const [run, wi] of Object.entries(owners)) files.set(`runs/${run}.json`, JSON.stringify({ work_item: wi }));
  });

  it("migrates the data ref once, and a second pass changes nothing", async () => {
    const first = await migrateFoundInRef({} as never, "2026-12-07T00:00:00Z");
    expect(first.migrated).toEqual([{ work_item: HARDEN, moved: [R(1), R(2), R(3), R(4)] }]);
    expect(JSON.parse(files.get(`work-items/${HARDEN}.json`)!)).toMatchObject({ runs: [R(5)], found_in: [R(1), R(2), R(3), R(4)] });
    expect(JSON.parse(files.get(`work-items/${PRODUCT}.json`)!).runs).toHaveLength(4);
    const snapshot = [...files.entries()].join("|");
    expect((await migrateFoundInRef({} as never, "2026-12-07T00:01:00Z")).migrated).toEqual([]);
    expect([...files.entries()].join("|")).toBe(snapshot);
  });
});
