import { describe, expect, it } from "vitest";
import { MINING_SOURCES, NOT_VERIFIED_NOTE } from "../../adapters/adapters.js";
import { describeMiningSource } from "../src/commands/mine-stores.js";

const ALL = [
  "claude", "codex", "cursor", "opencode", "pi", "omp", "openclaw", "copilot", "grok",
  "hermes", "jcode", "muse", "antigravity", "bob", "zcode", "kilocode", "kimi", "goose",
];
const VERIFIED = ["claude", "pi", "cursor", "kilocode", "hermes"];

describe("memex mining sources", () => {
  it("registers exactly the 18 memex sources and not kiro", () => {
    expect(Object.keys(MINING_SOURCES).sort()).toEqual([...ALL].sort());
    expect(MINING_SOURCES["kiro"]).toBeUndefined();
  });

  it("marks only the five already registered as verified", () => {
    for (const s of ALL) expect(MINING_SOURCES[s]!.verified, s).toBe(VERIFIED.includes(s));
  });

  it("does not invent a store path for a new source", () => {
    for (const s of ALL.filter((x) => !VERIFIED.includes(x))) expect(MINING_SOURCES[s]!.store, s).toBeNull();
  });

  it("labels an unverified source in output and leaves a verified one plain", () => {
    expect(describeMiningSource("goose")).toContain(NOT_VERIFIED_NOTE);
    expect(describeMiningSource("unknown-thing")).toContain(NOT_VERIFIED_NOTE);
    expect(describeMiningSource("claude")).toBe("claude");
  });
});
