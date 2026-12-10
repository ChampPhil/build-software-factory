import { describe, it, expect } from "vitest";
import { openItemText } from "../src/lib/open-item-text.js";
import type { FactoryStore } from "../src/lib/store.js";

const storeWith = (doc: unknown): FactoryStore => ({ get: () => Promise.resolve(doc) }) as unknown as FactoryStore;

describe("openItemText", () => {
  // Seen live: one request filed with a title and no description stopped the
  // factory from taking in anything, because its missing text was read as text.
  it("reads a request with no description as empty text, not as nothing", async () => {
    expect(await openItemText(storeWith({ body: null }), "wi_1", "x")).toBe("");
    expect(await openItemText(storeWith({}), "wi_1", "x")).toBe("");
  });

  it("gives the description when there is one, and null when there is no record", async () => {
    expect(await openItemText(storeWith({ body: "Files:\na.ts" }), "wi_1", "x")).toBe("Files:\na.ts");
    expect(await openItemText(storeWith(null), "wi_1", "x")).toBeNull();
  });
});
