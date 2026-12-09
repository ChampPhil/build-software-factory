import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { modelFor, STAND_INS } from "../src/lib/models.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const template = parse(readFileSync(join(REPO, "templates/definition/factory.yaml"), "utf8")) as { models: Record<string, string> };

// The models block of the oldest factory.yaml an upgrade starts from (v0.9.0's template).
// An upgrade never edits factory.yaml, so every role the runner asks for must resolve from this.
const V0_9_0 = {
  chief_of_staff: "claude-haiku-5-5",
  brainstorm: "claude-haiku-5-5",
  triage: "claude-haiku-5-5",
  spec: "claude-opus-5-5",
  builder: "claude-sonnet-5-5",
  verifier: "claude-haiku-5-5",
  briefer: "claude-sonnet-5-5",
  garden_flag: "claude-haiku-5-5",
  garden_confirm: "claude-sonnet-5-5",
  hardener: "claude-sonnet-5-5",
  scorer: "claude-haiku-5-5",
};

describe("an upgraded factory.yaml still names a model for every role", () => {
  it.each(Object.keys(template.models))("%s resolves from a v0.9.0 factory.yaml", (role) => {
    expect(() => modelFor({ models: V0_9_0 }, role)).not.toThrow();
  });
  it("every role a release added has a stand-in", () => {
    const added = Object.keys(template.models).filter((r) => !(r in V0_9_0));
    for (const r of added) expect(STAND_INS[r], `${r} was added after v0.9.0 and needs a stand-in`).toBeDefined();
  });
  it("a role's own model wins over its stand-in", () => {
    expect(modelFor({ models: { triage: "a", judge: "b" } }, "judge")).toBe("b");
    expect(modelFor({ models: { triage: "a" } }, "judge")).toBe("a");
  });
  it("with neither named it stops and says where to set it", () => {
    expect(() => modelFor({ models: {} }, "judge")).toThrow(/models\.judge/);
  });
});
