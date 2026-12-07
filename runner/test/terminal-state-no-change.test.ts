import { describe, it, expect } from "vitest";
import { announceTerminalState } from "../src/commands/run-lifecycle.js";

describe("the terminal-state safety net", () => {
  it("does not invent a triage question for a run that found nothing to change", async () => {
    const sent: string[] = [];
    const doc = { id: "wi_X", status: "needs_info", pipeline: "gardening", source: { ref: "#167" }, runs: ["r"] };
    const gh = {
      repo: "o/r",
      send: async (_m: string, p: string) => { sent.push(p); return {}; },
      get: async () => { throw new Error("none"); },
      data: { readJson: async (p: string) => (p.includes("work-items/wi_X") ? doc : null), list: async () => [], updateJson: async () => ({ result: null }), put: async () => "c" },
    } as never;
    const said = await announceTerminalState(gh, "wi_X").catch((e: unknown) => String(e));
    expect(sent).toEqual([]);
    expect(said).not.toMatch(/did not record why/);
  });
});
