import { describe, it, expect } from "vitest";
import { FactoryStore, HOOK_SAID, HOOK_SAID_CAP, readHookSaid, recordHookSaid, type HookSaidRecord } from "../src/lib/store.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";

const rec = (at: string, text: string): HookSaidRecord => ({ at, agent: "claude-code", who: "p", text });

describe("what the correction hook has durably recorded", () => {
  it("reads nothing when the file was never written", async () => {
    const { gh } = fakeDataGitHub();
    expect(await readHookSaid(new FactoryStore(gh))).toEqual([]);
  });

  it("adds a record, keeping what was already there", async () => {
    const { gh } = fakeDataGitHub();
    const store = new FactoryStore(gh);
    await recordHookSaid(store, rec("2026-12-01T00:00:00Z", "no, don't mock the database"));
    await recordHookSaid(new FactoryStore(gh), rec("2026-12-02T00:00:00Z", "use the real client"));
    const got = await readHookSaid(new FactoryStore(gh));
    expect(got.map((r) => r.text)).toEqual(["no, don't mock the database", "use the real client"]);
  });

  it("does not clobber a write another machine made in between", async () => {
    const { gh } = fakeDataGitHub();
    const a = new FactoryStore(gh);
    const b = new FactoryStore(gh);
    // Both machines start from the same (empty) state, then write concurrently.
    await Promise.all([recordHookSaid(a, rec("2026-12-01T00:00:00Z", "from machine a")), recordHookSaid(b, rec("2026-12-01T00:00:01Z", "from machine b"))]);
    const got = await readHookSaid(new FactoryStore(gh));
    expect(got.map((r) => r.text).sort()).toEqual(["from machine a", "from machine b"]);
  });

  it("records the same correction only once when two deliveries race", async () => {
    const { gh } = fakeDataGitHub();
    const first = { ...rec("2026-12-01T00:00:00Z", "use the real client"), correction_id: "same-delivery" };
    await Promise.all([
      recordHookSaid(new FactoryStore(gh), first),
      recordHookSaid(new FactoryStore(gh), { ...first, at: "2026-12-01T00:00:01Z" }),
    ]);
    expect(await readHookSaid(new FactoryStore(gh))).toEqual([expect.objectContaining({ correction_id: first.correction_id })]);
  });

  it("drops the oldest once there are more than the cap", async () => {
    const { gh } = fakeDataGitHub();
    const content = `${JSON.stringify(Array.from({ length: HOOK_SAID_CAP }, (_, i) => rec(`2026-01-01T00:00:00Z`, `old ${i}`)))}\n`;
    const store = new FactoryStore(gh);
    // Seed the file directly at the cap, bypassing recordHookSaid, then add one more.
    await store.data.commit([{ path: HOOK_SAID, content }], "seed");
    await recordHookSaid(new FactoryStore(gh), rec("2026-02-01T00:00:00Z", "newest"));
    const got = await readHookSaid(new FactoryStore(gh));
    expect(got).toHaveLength(HOOK_SAID_CAP);
    expect(got[got.length - 1]!.text).toBe("newest");
    expect(got[0]!.text).toBe("old 1");
  });

  it("carries the agent's prior turn when there is one, and leaves it out when there is none", async () => {
    const { gh } = fakeDataGitHub();
    const store = new FactoryStore(gh);
    await recordHookSaid(store, { ...rec("2026-12-01T00:00:00Z", "no, use the real client"), priorTurn: "I'll mock the database client." });
    await recordHookSaid(new FactoryStore(gh), rec("2026-12-02T00:00:00Z", "and don't swallow the error either"));
    const got = await readHookSaid(new FactoryStore(gh));
    expect(got[0]!.priorTurn).toBe("I'll mock the database client.");
    expect(got[1]!.priorTurn).toBeUndefined();
  });
});
