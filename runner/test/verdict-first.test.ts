import { describe, it, expect } from "vitest";
import { postVerdict, verdictBody, verdictMarker } from "../src/commands/verdict-comment.js";
import { reportStall, stallBody, transient, withRetries, errorLine } from "../src/commands/stall.js";
import type { VerifierOutcome } from "../src/commands/verdict.js";

/** A GitHub holding one PR's comments. */
function prComments(fail = false) {
  const comments: { body: string }[] = [];
  const gh = {
    repo: "o/r",
    get: async <T>(path: string): Promise<T> => {
      if (fail) throw new Error("HTTP 500");
      expect(path).toBe("repos/o/r/issues/7/comments?per_page=100");
      return comments as T;
    },
    send: async <T>(method: string, path: string, body: { body: string }): Promise<T> => {
      expect(`${method} ${path}`).toBe("POST repos/o/r/issues/7/comments");
      comments.push(body);
      return {} as T;
    },
  };
  return { gh, comments };
}

const rejected: VerifierOutcome = {
  verdict: "fail",
  findings: [{ check: "the icon parses", expected: "a well-formed SVG.", observed: "a parse error page.", evidence: ["media/icon.png"] }],
  stored: null,
};

describe("the verifier's rejection reaches the PR before any bookkeeping", () => {
  it("posts each finding with what was expected and seen", async () => {
    const { gh, comments } = prComments();
    expect(await postVerdict(gh, 7, "abcdef1234", rejected)).toMatch(/posted/);
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain(verdictMarker("abcdef1234"));
    expect(comments[0]!.body).toContain("expected a well-formed SVG; saw a parse error page.");
    expect(comments[0]!.body).toContain("media/icon.png");
  });

  it("posts once per commit, however often the step is re-run", async () => {
    const { gh, comments } = prComments();
    await postVerdict(gh, 7, "abcdef1234", rejected);
    await postVerdict(gh, 7, "abcdef1234", rejected);
    expect(comments).toHaveLength(1);
    await postVerdict(gh, 7, "0123456789", rejected);
    expect(comments).toHaveLength(2);
  });

  it("says nothing about a pass or a missing verdict", async () => {
    const { gh, comments } = prComments();
    await postVerdict(gh, 7, "abc", { verdict: "pass", findings: [], stored: null });
    await postVerdict(gh, 7, "abc", { verdict: null, findings: [], stored: null });
    expect(comments).toHaveLength(0);
  });

  it("never throws, so a failed comment cannot change the gate's verdict", async () => {
    const { gh } = prComments(true);
    expect(await postVerdict(gh, 7, "abc", rejected)).toMatch(/could not post/);
  });

  it("tells a could-not-verify apart from a rejection", () => {
    expect(verdictBody("abcdef1", { verdict: "could_not_verify", findings: [], stored: null })).toMatch(/could not check/);
  });

  it("when the verifier checked but could not check some promises, it says which, not that nothing ran", async () => {
    const outcome = { verdict: "could_not_verify" as const, findings: [], stored: null, needs: ['"A void-only customer counts": no such customer and no way to add one'] };
    const body = verdictBody("abcdef1", outcome);
    expect(body).toContain("checked `abcdef1` but could not check one thing");
    expect(body).toContain("void-only customer");
    expect(body).not.toContain("nothing is known");
    const { agentGate } = await import("../src/commands/verdict.js");
    const note = agentGate("success", outcome).note ?? "";
    expect(note).toContain("could not check one thing");
    expect(note).not.toContain("could not run its checks");
  });
});

describe("a crashed step is a named stop, not a silent one", () => {
  it("names the step and the error, once per error", async () => {
    const { gh, comments } = prComments();
    await reportStall(gh, 7, "decide", "gh: GitRPC::BadObjectState (HTTP 422)", "the sweep tries again.");
    await reportStall(gh, 7, "decide", "gh: GitRPC::BadObjectState (HTTP 422)", "the sweep tries again.");
    expect(comments).toHaveLength(1);
    expect(comments[0]!.body).toContain("`decide` step crashed");
    expect(comments[0]!.body).toContain("BadObjectState");
    expect(comments[0]!.body).not.toMatch(/does not show its proof/);
    await reportStall(gh, 7, "decide", "another error", "x");
    expect(comments).toHaveLength(2);
  });

  it("retries what may pass and stops at once on what will not", async () => {
    let n = 0;
    const flaky = async () => {
      n++;
      if (n < 3) throw new Error("HTTP 502 bad gateway");
      return "ok";
    };
    expect(await withRetries(flaky, { sleep: async () => undefined })).toBe("ok");
    expect(n).toBe(3);

    let m = 0;
    const broken = async () => {
      m++;
      throw new Error("HTTP 422 BadObjectState");
    };
    await expect(withRetries(broken, { sleep: async () => undefined })).rejects.toThrow(/422/);
    expect(m).toBe(1);
    expect(transient(new Error("ref moved: RefMoved"))).toBe(true);
    expect(errorLine(new Error("\nfirst\nsecond"))).toBe("first");
    expect(stallBody("decide", "k", "a `b`", "next")).toContain("a 'b'");
  });
});
