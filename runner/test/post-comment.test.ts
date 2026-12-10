import { describe, expect, it } from "vitest";
import { numberOf, postComment, repoFromRemote, resolveRepo, retryBody } from "../src/commands/post-comment.js";

describe("comments go through the API, exactly as typed", () => {
  it("posts /retry as the first line, with the reason after it", async () => {
    expect(retryBody(undefined)).toBe("/retry");
    expect(retryBody("  the sandbox is fixed  ")).toBe("/retry\n\nthe sandbox is fixed");
    const sent: unknown[] = [];
    const gh = { repo: "o/r", send: async (...a: unknown[]) => (sent.push(a), { html_url: "https://github.com/o/r/issues/19#c1" }) };
    expect(await postComment(gh as never, 19, retryBody(undefined))).toBe("https://github.com/o/r/issues/19#c1");
    expect(sent).toEqual([["POST", "repos/o/r/issues/19/comments", { body: "/retry" }]]);
    await expect(postComment(gh as never, 19, "  ")).rejects.toThrow(/empty/);
  });

  it("reads the number in any of the forms a person pastes", () => {
    expect(numberOf("19")).toBe(19);
    expect(numberOf("#19")).toBe(19);
    expect(numberOf("https://github.com/o/r/pull/20")).toBe(20);
    expect(numberOf("https://github.com/o/r/issues/7/")).toBe(7);
    expect(numberOf("C:/Program Files/Git/retry")).toBeNull();
    expect(numberOf(undefined)).toBeNull();
  });

  it("finds the repository from the flag, the environment, then the origin remote", () => {
    expect(repoFromRemote("git@github.com:o/r.git")).toBe("o/r");
    expect(repoFromRemote("https://github.com/o/r-x.y\n")).toBe("o/r-x.y");
    expect(repoFromRemote("https://gitlab.com/o/r")).toBeNull();
    expect(resolveRepo("a/b", { GITHUB_REPOSITORY: "c/d" })).toBe("a/b");
    expect(resolveRepo(undefined, { GITHUB_REPOSITORY: "c/d" })).toBe("c/d");
    expect(resolveRepo(undefined, {}, () => "https://github.com/e/f.git")).toBe("e/f");
    expect(resolveRepo(undefined, {}, () => { throw new Error("no git"); })).toBeNull();
  });
});

describe("what a retry or a dispatch will do", () => {
  const ledger = {
    open: [
      { work_item: "wi_a", status: "escalated", source_ref: "#4", pr: 9 },
      { work_item: "wi_b", status: "queued", source_ref: "#5" },
    ],
  };

  it("says it before posting, from the ledger", async () => {
    const { retryForecast } = await import("../src/commands/post-comment.js");
    expect(retryForecast(ledger, 9, { state: "open", isPull: true })).toContain("wi_a, stopped with pull request #9 open: the factory checks that change again");
    expect(retryForecast(ledger, 5, { state: "open", isPull: false })).toContain("has not stopped");
    expect(retryForecast(ledger, 6, { state: "open", isPull: false })).toContain("starts again as a new request");
    expect(retryForecast(ledger, 6, { state: "closed", isPull: false })).toContain("Reopen it");
    expect(retryForecast(ledger, 7, { state: "open", isPull: true })).toContain("refuse");
  });

  it("dispatches only a queued item", async () => {
    const { dispatchTarget } = await import("../src/commands/post-comment.js");
    expect(dispatchTarget(ledger, 5)).toEqual({ workItem: "wi_b" });
    expect(dispatchTarget(ledger, 4)).toMatchObject({ why: expect.stringContaining("bsf retry 4") });
    expect(dispatchTarget(ledger, 6)).toMatchObject({ why: expect.stringContaining("no open work item") });
  });
});
