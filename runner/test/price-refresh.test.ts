import { priceListNotice } from "@bsf/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalogTable, checkRefresh, parseStoredPrices, PRICE_STALE_DAYS, priceFreshness, setPriceOverlay, type CatalogTable, type StoredPrices } from "../src/lib/price-catalog.js";
import { loadStoredPrices, refreshPrices, stalePriceNotice } from "../src/lib/price-refresh.js";
import { priceCatalogRequest, priceRequest, priceRequestAtHighestClaudeRate } from "../src/lib/prices.js";
import { MODEL_CATALOG, PRICES_BUILT_AT } from "../src/lib/model-prices.generated.js";
import type { FactoryStore } from "../src/state/store.js";

afterEach(() => setPriceOverlay(null));

const api = (models: Record<string, { cost: Record<string, unknown> }>, provider = "openai") => ({ [provider]: { models } });
const table = (models: Record<string, [number, number]>, provider = "openai"): CatalogTable =>
  ({ [provider]: Object.fromEntries(Object.entries(models).map(([id, [input, output]]) => [id, { input, output }])) });

/** The part of the store the refresh uses: one JSON file. */
function fakeStore(initial: unknown = null): { store: FactoryStore; read: () => unknown } {
  let doc: unknown = initial;
  const store = {
    data: {
      readJson: async () => doc,
      updateJson: async (_p: string, fn: (cur: unknown) => { next: unknown; result: unknown }) => { const r = fn(doc); doc = r.next; return r.result; },
    },
  } as unknown as FactoryStore;
  return { store, read: () => doc };
}

describe("reading the catalog", () => {
  it("turns the catalog's shape into per-million prices, with a long-prompt row", () => {
    const t = buildCatalogTable(api({
      a: { cost: { input: 2, output: 8, cache_read: 0.5 } },
      b: { cost: { input: 1, output: 4, context_over_200k: { input: 2, output: 8 } } },
      broken: { cost: { input: "free", output: 1 } },
    }));
    expect(t["openai"]?.["a"]).toEqual({ input: 2, output: 8, cacheRead: 0.5 });
    expect(t["openai"]?.["b"]).toMatchObject({ over: 200000, long: { input: 2, output: 8 } });
    expect(t["openai"]).not.toHaveProperty("broken");
  });
  it("ignores providers the factory cannot run", () => {
    expect(buildCatalogTable(api({ a: { cost: { input: 1, output: 1 } } }, "some-new-vendor"))).toEqual({});
  });
});

describe("a refresh never makes a limit looser", () => {
  const prev = table({ a: [2, 8], b: [1, 4] });
  it("takes a real change, such as a price rise", () => {
    const r = checkRefresh(prev, table({ a: [3, 10], b: [1, 4] }));
    expect(r.table["openai"]?.["a"]).toEqual({ input: 3, output: 10 });
    expect(r.held).toEqual([]);
  });
  it("keeps the old price when a price falls by half or more, and says which model", () => {
    const r = checkRefresh(prev, table({ a: [0.5, 8], b: [1, 4] }));
    expect(r.table["openai"]?.["a"]).toEqual({ input: 2, output: 8 });
    expect(r.held).toEqual(["openai/a"]);
  });
  it("keeps the old price when a price falls to zero", () => {
    expect(checkRefresh(prev, table({ a: [0, 0], b: [1, 4] })).held).toEqual(["openai/a"]);
  });
  it("keeps a model the new catalog no longer lists, so nothing that was priced becomes unpriced", () => {
    const r = checkRefresh(prev, table({ a: [2, 8], c: [1, 1] }));
    expect(Object.keys(r.table["openai"]!).sort()).toEqual(["a", "b", "c"]);
  });
  it("throws away a catalog that lost most of its models", () => {
    const big = table(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`m${i}`, [1, 1] as [number, number]])));
    const r = checkRefresh(big, table({ m0: [1, 1], m1: [1, 1] }));
    expect(r.problems.length).toBeGreaterThan(0);
    expect(r.table).toBe(big);
  });
  it("throws away an empty catalog", () => {
    expect(checkRefresh(prev, {}).problems.length).toBeGreaterThan(0);
  });
});

describe("the stored list", () => {
  const good: StoredPrices = { schema: "prices/1", fetched_at: "2026-12-10T00:00:00.000Z", source: "models.dev", providers: table({ a: [1, 2] }), held: [] };
  it("reads a well-formed list", () => expect(parseStoredPrices(good)).toEqual(good));
  it("ignores a malformed one, so a bad file can never loosen a limit", () => {
    expect(parseStoredPrices({ ...good, schema: "prices/2" })).toBeNull();
    expect(parseStoredPrices({ ...good, fetched_at: "yesterday" })).toBeNull();
    expect(parseStoredPrices({ ...good, providers: { openai: { a: { input: -1, output: 1 } } } })).toBeNull();
    expect(parseStoredPrices(null)).toBeNull();
  });
});

describe("how old the list is", () => {
  const now = new Date("2026-12-20T00:00:00.000Z");
  it("uses the checked-in date when no refreshed copy exists", () => {
    const f = priceFreshness(now, "2026-12-18T00:00:00.000Z");
    expect(f).toMatchObject({ from: "bundled", age_days: 2, stale: false });
  });
  it("uses the refreshed copy once it is newer", () => {
    setPriceOverlay({ schema: "prices/1", fetched_at: "2026-12-19T12:00:00.000Z", source: "x", providers: {}, held: [] });
    expect(priceFreshness(now, "2026-12-01T00:00:00.000Z")).toMatchObject({ from: "refresh", age_days: 0, stale: false });
  });
  it("flags a list older than the limit, in plain words", () => {
    const f = priceFreshness(new Date(Date.parse("2026-12-01T00:00:00.000Z") + (PRICE_STALE_DAYS + 1) * 86_400_000), "2026-12-01T00:00:00.000Z");
    expect(f.stale).toBe(true);
    expect(stalePriceNotice(f)).toMatch(/days old/);
    expect(stalePriceNotice({ ...f, stale: false })).toBeNull();
  });
});

describe("the daily refresh", () => {
  // A whole catalog: everything the factory already prices, plus one new model.
  const catalog = (price: number) => {
    const everything: Record<string, { models: Record<string, { cost: Record<string, number> }> }> = {};
    for (const [p, models] of Object.entries(MODEL_CATALOG)) {
      everything[p] = { models: Object.fromEntries(Object.entries(models).map(([id, m]) => [id, { cost: { input: m.input, output: m.output } }])) };
    }
    everything["openai"]!.models["gpt-test-model"] = { cost: { input: price, output: price * 4 } };
    return everything;
  };
  it("saves what it read and prices requests from it", async () => {
    const { store, read } = fakeStore();
    const r = await refreshPrices({ store, fetchApi: async () => catalog(7), now: new Date() });
    expect(r.status).toMatch(/refreshed/);
    expect((read() as StoredPrices).providers["openai"]?.["gpt-test-model"]).toEqual({ input: 7, output: 28 });
    await loadStoredPrices(store);
    expect(priceCatalogRequest("openai", "gpt-test-model", { tokensIn: 1_000_000, tokensOut: 0, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(7);
  });
  it("keeps what it had, and says so, when the catalog cannot be reached", async () => {
    const { store, read } = fakeStore();
    const r = await refreshPrices({ store, fetchApi: async () => { throw new Error("offline"); } });
    expect(r.status).toMatch(/could not read the price catalog/);
    expect(read()).toBeNull();
  });
  it("does not save a catalog that looks broken", async () => {
    const { store, read } = fakeStore();
    const r = await refreshPrices({ store, fetchApi: async () => ({}) });
    expect(r.status).toMatch(/looked wrong/);
    expect(read()).toBeNull();
  });
  it("ignores a stored list older than the checked-in one", async () => {
    const old: StoredPrices = { schema: "prices/1", fetched_at: new Date(Date.parse(PRICES_BUILT_AT) - 86_400_000).toISOString(), source: "x", providers: table({ "gpt-test-model": [99, 99] }), held: [] };
    const { store } = fakeStore(old);
    const f = await loadStoredPrices(store);
    expect(f.from).toBe("bundled");
  });
});

describe("the price list that ships with the factory", () => {
  it("prices Claude from the catalog like every other provider, including the long-prompt tier and the one-hour cache write", () => {
    const u = { tokensIn: 1_000_000, tokensOut: 1_000_000, cacheRead: 0, cacheWrite: 0 };
    expect(priceRequest("claude-opus-5", u)).toBeCloseTo(30, 6);
    expect(priceRequest("claude-haiku-5-5", u)).toBeCloseTo(3, 6);
    expect(priceRequest("claude-opus-5", { ...u, tokensIn: 0, tokensOut: 0, cacheWrite1h: 1_000_000 })).toBeCloseTo(10, 6);
    expect(priceRequest("claude-not-a-model", u)).toBeNull();
  });
  it("charges an unknown Claude model at the dearest Claude rate on the list", () => {
    const u = { tokensIn: 1_000_000, tokensOut: 0, cacheRead: 0, cacheWrite: 0 };
    expect(priceRequestAtHighestClaudeRate(u)).toBeGreaterThanOrEqual(priceRequest("claude-opus-5", u) ?? 0);
  });
  it("prices every model the factory's own presets name", () => {
    // A model the list does not know is refused at the start of a run; this catches it in review instead.
    expect(priceCatalogRequest("openai", "gpt-4o", { tokensIn: 1, tokensOut: 1, cacheRead: 0, cacheWrite: 0 })).not.toBeNull();
  });
});

describe("the dashboard's line about the price list", () => {
  it("says nothing before the first refresh", () => expect(priceListNotice(null)).toBeNull());
  it("is quiet when current and warns, in plain words, when old", () => {
    const now = new Date("2026-12-20T00:00:00.000Z");
    expect(priceListNotice("2026-12-19T00:00:00.000Z", now)).toEqual({ stale: false, text: "Model prices were checked 1 day ago." });
    const old = priceListNotice("2026-11-01T00:00:00.000Z", now);
    expect(old?.stale).toBe(true);
    expect(old?.text).toMatch(/days old/);
  });
});
