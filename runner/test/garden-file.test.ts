import { describe, it, expect } from "vitest";
import { gardenFile } from "../src/commands/role-steps.js";

describe("bsf garden-file", () => {
  it("a night with nothing to clean (no picks written) files nothing and is not a failure", async () => {
    const gh = { repo: "o/r", get: async () => { throw new Error("not called"); } } as never;
    const r = await gardenFile({ gh, now: "2026-12-04T00:00:00Z", root: ".", from: "/no/such/picks.json", maxPrs: 5 });
    expect(r).toEqual({ filed: [], dispatched: [], handedOff: [], rejected: [] });
  });
});
