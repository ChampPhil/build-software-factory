import { describe, expect, it } from "vitest";
import { fileRequest, intakePage, newItem, openItems, requestInputs, requestTitle, sentMessage } from "../src/commands/request.js";

describe("what a request is made of", () => {
  it("needs a title, in words a person can fix", () => {
    for (const bad of [undefined, true, "", "   "]) {
      const r = requestInputs(bad, "body", undefined);
      expect("why" in r && r.why).toContain("needs a title");
    }
  });

  it("keeps the title and body as given, trimmed", () => {
    expect(requestInputs("  Export to CSV ", " from settings ", undefined)).toEqual({ ok: { title: "Export to CSV", body: "from settings" } });
    expect(requestInputs("Export", undefined, undefined)).toEqual({ ok: { title: "Export" } });
    expect(requestInputs("Export", true, undefined)).toEqual({ ok: { title: "Export" } });
  });

  it("writes the kind where the factory reads it: the start of the title", () => {
    expect(requestTitle("Export to CSV", "feature")).toBe("[Feature] Export to CSV");
    expect(requestTitle("Login fails", "bug")).toBe("[Bug] Login fails");
    expect(requestTitle("Rename helpers", "tidy")).toBe("[Tidy] Rename helpers");
    expect(requestTitle("Stop null dates", "harden")).toBe("[Harden] Stop null dates");
    expect(requestTitle("[bug] Login fails", "bug")).toBe("[bug] Login fails");
    expect(requestTitle("Export", undefined)).toBe("Export");
  });

  it("refuses a kind it does not know and lists the ones it does", () => {
    const r = requestInputs("Export", "", "chore");
    expect("why" in r && r.why).toContain("feature, bug, tidy, harden");
    expect("why" in requestInputs("Export", "", true)).toBe(true);
  });
});

describe("telling which request it became", () => {
  it("names the one new item, and none when it cannot be sure", () => {
    const before = openItems({ open: [{ work_item: "wi_a" }] });
    expect(newItem(before, openItems({ open: [{ work_item: "wi_a" }, { work_item: "wi_b" }] }))).toBe("wi_b");
    expect(newItem(before, before)).toBeNull();
    expect(newItem(before, openItems({ open: [{ work_item: "wi_b" }, { work_item: "wi_c" }] }))).toBeNull();
  });

  it("says how to follow it, with a link when the item is not known yet", () => {
    expect(sentMessage("o/r", "wi_b")).toContain("bsf watch wi_b");
    const unknown = sentMessage("o/r", null);
    expect(unknown).toContain(intakePage("o/r"));
    expect(unknown).toContain("pull request");
    expect(intakePage("o/r")).toBe("https://github.com/o/r/actions/workflows/factory-intake.yml");
  });
});

describe("filing it", () => {
  const gh = (sent: unknown[]) => ({
    repo: "o/r",
    dispatchWorkflow: async (...a: unknown[]) => void sent.push(a),
  });

  it("starts the intake workflow with the title and body, on the default branch", async () => {
    const sent: unknown[] = [];
    const said = await fileRequest({ title: "[Bug] Login fails", body: "It says no." }, { gh: gh(sent) });
    expect(sent).toEqual([["factory-intake.yml", undefined, { title: "[Bug] Login fails", body: "It says no." }]]);
    expect(said).toContain("filed");
  });

  it("sends no body input when there is none", async () => {
    const sent: unknown[] = [];
    await fileRequest({ title: "Export" }, { gh: gh(sent) });
    expect(sent).toEqual([["factory-intake.yml", undefined, { title: "Export" }]]);
  });

  it("waits for the factory to pick it up and names the new item", async () => {
    const lists = [new Set(["wi_a"]), new Set(["wi_a"]), new Set(["wi_a", "wi_b"])];
    const slept: number[] = [];
    const said = await fileRequest(
      { title: "Export" },
      { gh: gh([]), open: async () => lists.shift() ?? new Set(["wi_a", "wi_b"]), sleep: async (ms) => void slept.push(ms), waitSeconds: 40 },
    );
    expect(said).toContain("bsf watch wi_b");
    expect(slept).toEqual([5_000, 5_000]);
  });

  it("does not wait when told not to, and does not fail when the records cannot be read", async () => {
    const slept: number[] = [];
    const quick = await fileRequest({ title: "x" }, { gh: gh([]), open: async () => new Set(), sleep: async (ms) => void slept.push(ms), waitSeconds: 0 });
    expect(slept).toEqual([]);
    expect(quick).toContain(intakePage("o/r"));
    const broken = await fileRequest({ title: "x" }, { gh: gh([]), open: async () => { throw new Error("no records"); }, waitSeconds: 40 });
    expect(broken).toContain(intakePage("o/r"));
  });

  it("lets a failed dispatch reach the person", async () => {
    const failing = { repo: "o/r", dispatchWorkflow: async () => { throw new Error("GitHub said 403"); } };
    await expect(fileRequest({ title: "x" }, { gh: failing })).rejects.toThrow("403");
  });
});
