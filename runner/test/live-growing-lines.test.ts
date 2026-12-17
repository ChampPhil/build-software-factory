import { describe, expect, it } from "vitest";
import { LivePublisher } from "../src/live/live-publisher.js";

const at = "2026-01-01T00:00:00.000Z";

describe("a sentence being written is one line in the live feed", () => {
  it("replaces the earlier, shorter piece instead of adding a line for each", () => {
    const live = new LivePublisher({ gh: { repo: "o/r", send: async () => ({}) } as never, id: "run_1", kind: "work", budgetUsd: 5 });
    for (const text of ["Back", "Backend", "Backend complete", "Backend complete, now the page."]) {
      live.pushLine({ at, kind: "text", text }, 0.1);
    }
    const lines = live.snapshot().lines.filter((l) => l.kind === "text");
    expect(lines.map((l) => l.text)).toEqual(["Backend complete, now the page."]);
  });

  it("keeps separate sentences, and a sentence after a tool call, as separate lines", () => {
    const live = new LivePublisher({ gh: { repo: "o/r", send: async () => ({}) } as never, id: "run_2", kind: "work", budgetUsd: 5 });
    live.pushLine({ at, kind: "text", text: "Reading" }, 0);
    live.pushLine({ at, kind: "text", text: "Reading the file." }, 0);
    live.pushLine({ at, kind: "tool", tool: "Read", text: "Read: a.txt" }, 0);
    live.pushLine({ at, kind: "text", text: "Now editing" }, 0);
    live.pushLine({ at, kind: "text", text: "Now editing it." }, 0);
    expect(live.snapshot().lines.map((l) => l.text)).toEqual(["Reading the file.", "Read: a.txt", "Now editing it."]);
  });
});
