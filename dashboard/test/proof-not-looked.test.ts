import { describe, it, expect } from "vitest";
import { notLookedIds } from "../components/proof.js";

describe("the Proof view marks pictures nobody looked at", () => {
  it("lists only entries recorded as looked: false", () => {
    const m = { artifacts: [{ id: "a", looked: false }, { id: "b", looked: true }, { id: "c" }] };
    expect([...notLookedIds(m)]).toEqual(["a"]);
  });
  it("shows nothing new for an older record, a missing record or a bad one", () => {
    expect(notLookedIds({ artifacts: [{ id: "a" }, { id: "b" }] }).size).toBe(0);
    expect(notLookedIds(null).size).toBe(0);
    expect(notLookedIds({ artifacts: "x" }).size).toBe(0);
  });
});
