import { describe, expect, it } from "vitest";
import { fileRequest, requestInputs, requestTitle } from "../src/commands/request.js";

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

describe("filing it", () => {
  const gh = (sent: unknown[]) => ({
    repo: "o/r",
    send: async <T>(...a: unknown[]): Promise<T> => {
      sent.push(a);
      return { number: 7, html_url: "https://github.com/o/r/issues/7" } as T;
    },
  });

  // Seen live: a request filed from the terminal had no issue, so when the
  // factory asked a question there was nowhere to answer it.
  it("opens an issue with the title and body, so the request has a page to ask and answer on", async () => {
    const sent: unknown[] = [];
    const said = await fileRequest({ title: "[Bug] Login fails", body: "It says no." }, { gh: gh(sent) });
    expect(sent).toEqual([["POST", "repos/o/r/issues", { title: "[Bug] Login fails", body: "It says no." }]]);
    expect(said).toContain("#7");
    expect(said).toContain("https://github.com/o/r/issues/7");
    expect(said).toContain("you answer there");
    expect(said).toContain("bsf watch 7");
    expect(said).toContain("pull request");
  });

  it("sends no body when there is none", async () => {
    const sent: unknown[] = [];
    await fileRequest({ title: "Export" }, { gh: gh(sent) });
    expect(sent).toEqual([["POST", "repos/o/r/issues", { title: "Export" }]]);
  });

  it("lets a refusal from GitHub reach the person", async () => {
    const failing = { repo: "o/r", send: async () => { throw new Error("GitHub said 403"); } };
    await expect(fileRequest({ title: "x" }, { gh: failing })).rejects.toThrow("403");
  });
});
