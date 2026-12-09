import { describe, it, expect } from "vitest";
import {
  mergeContribution,
  contributionBranch,
  contributionBody,
  submitContribution,
  type Contribution,
} from "../src/commands/contribute.js";
import { classKey } from "../src/commands/mine.js";
import { renderGuardrailsYaml, type Guardrail, type GuardrailList } from "../src/lib/guardrails.js";

const GUARDRAILS = ".factory/guardrails/guardrails.yaml";

function idea(over: Partial<Guardrail> & { id: string; rule: string }): Guardrail {
  return {
    kind: "prose",
    title: over.rule,
    why: "People corrected an agent about this 2 times.",
    origin: "setup",
    status: "proposed",
    ...over,
  };
}

const empty: GuardrailList = { schema: "guardrails/1", guardrails: [] };
const listOf = (...g: Guardrail[]): GuardrailList => ({ schema: "guardrails/1", guardrails: g });

describe("classKey", () => {
  it("matches the same complaint written two ways", () => {
    expect(classKey("Network calls must go through apiClient, not raw fetch")).toBe(
      classKey("not raw fetch — network calls must go through apiClient!"),
    );
  });

  it("does not match two different complaints", () => {
    expect(classKey("network calls go through apiClient")).not.toBe(classKey("invoice totals computed in cents"));
  });

  it("ignores the filler words that make two phrasings look different", () => {
    expect(classKey("must use apiClient for network calls")).toBe(classKey("network calls must use the apiClient"));
  });
});

describe("mergeContribution", () => {
  it("adds an idea nobody has raised", () => {
    const r = mergeContribution(empty, [idea({ id: "raw-fetch-aaaaaa", rule: "raw fetch" })]);
    expect(r.added).toHaveLength(1);
    expect(r.merged.guardrails).toHaveLength(1);
    expect(r.merged.guardrails[0]?.status).toBe("proposed");
  });

  it("does not list a proposal twice when it is worded another way", () => {
    const existing = listOf(idea({ id: "aa-aaaaaa", rule: "network calls must use apiClient" }));
    const r = mergeContribution(existing, [idea({ id: "bb-bbbbbb", rule: "must use apiClient for network calls" })]);
    expect(r.merged.guardrails).toHaveLength(1);
    expect(r.added).toEqual([]);
    expect(r.folded).toEqual([{ into: "aa-aaaaaa" }]);
  });

  it("does not offer again an idea people turned down", () => {
    const r = mergeContribution(empty, [idea({ id: "raw-fetch-aaaaaa", rule: "raw fetch" })], new Set(["raw-fetch-aaaaaa"]));
    expect(r.added).toEqual([]);
    expect(r.skipped).toEqual([{ title: "raw fetch", why: "rejected" }]);
    expect(r.merged.guardrails).toEqual([]);
  });

  it("does not raise one that is already a guardrail", () => {
    const existing = listOf(idea({ id: "aa-aaaaaa", rule: "apiClient only", status: "active", scope: ["src/**"], bad: "x", good: "y" }));
    const r = mergeContribution(existing, [idea({ id: "bb-bbbbbb", rule: "apiClient only" })]);
    expect(r.skipped[0]?.why).toBe("active");
    expect(r.added).toEqual([]);
  });

  it("never drops or edits an entry that was already there", () => {
    const existing = listOf(idea({ id: "one-aaaaaa", rule: "one thing" }), idea({ id: "two-bbbbbb", rule: "two things" }));
    const r = mergeContribution(existing, [idea({ id: "four-dddddd", rule: "four things entirely" })]);
    expect(r.merged.guardrails.slice(0, 2)).toEqual(existing.guardrails);
  });

  it("produces a list that can be written down", () => {
    const r = mergeContribution(empty, [idea({ id: "raw-fetch-aaaaaa", rule: "raw fetch" }), idea({ id: "cents-bbbbbb", rule: "totals in cents", kind: "runtime" })]);
    expect(renderGuardrailsYaml(r.merged)).toContain("raw-fetch-aaaaaa");
  });

  it("two of the same idea in one batch become one proposal", () => {
    const r = mergeContribution(empty, [idea({ id: "a-aaaaaa", rule: "raw fetch is wrong" }), idea({ id: "b-bbbbbb", rule: "wrong: raw fetch" })]);
    expect(r.merged.guardrails).toHaveLength(1);
  });
});

describe("contributionBranch", () => {
  it("carries who and when, and cannot collide with a second run", () => {
    const at = new Date("2026-11-20T10:00:00Z");
    const a = contributionBranch("ChampPhil", at);
    const b = contributionBranch("ChampPhil", at);
    expect(a).toMatch(/^factory\/corrections-champphil-2026-11-20-[0-9a-f]{6}$/);
    expect(a).not.toBe(b);
  });

  it("makes a branch name out of a login git would refuse", () => {
    const name = contributionBranch("Some.One/Weird~Name", new Date("2026-11-20T10:00:00Z"));
    expect(name).toMatch(/^factory\/corrections-[a-z0-9-]+-2026-11-20-[0-9a-f]{6}$/);
  });

  it("works with no login at all", () => {
    expect(contributionBranch(null, new Date("2026-11-20T10:00:00Z"))).toContain("-anon-");
  });
});

describe("contributionBody", () => {
  const merge = mergeContribution(
    listOf(idea({ id: "aa-aaaaaa", rule: "apiClient only" })),
    [idea({ id: "bb-bbbbbb", rule: "apiClient only" }), idea({ id: "cc-cccccc", rule: "totals in cents", kind: "runtime" })],
  );
  const body = contributionBody(merge, "dana", "owner/repo");

  it("lists what is new and what was already proposed", () => {
    expect(body).toContain("1 new proposal");
    expect(body).toContain("totals in cents");
    expect(body).toContain("1 already proposed");
    expect(body).toContain("aa-aaaaaa");
  });

  it("says nothing is enforced until a person accepts", () => {
    expect(body).toContain("nothing is enforced yet");
  });

  it("names the person to ask, because the ideas are theirs", () => {
    expect(body).toContain("@dana");
    expect(body).toContain("private agent sessions");
  });

  it("escapes a pipe so one idea cannot break the table", () => {
    const m = mergeContribution(empty, [idea({ id: "p-aaaaaa", rule: "use a || b, never a | b" })]);
    const row = contributionBody(m, "dana", "owner/repo").split("\n").find((l) => l.includes("never"));
    // Three unescaped pipes, like every other row of a two-column table.
    expect(row?.match(/(?<!\\)\|/g)).toHaveLength(3);
    expect(row).toContain("a \\| b");
  });
});

describe("submitContribution", () => {
  const contribution: Contribution = {
    schema: "contribution/1",
    repo: "owner/repo",
    mined_at: "2026-11-20T10:00:00Z",
    proposals: [idea({ id: "raw-fetch-aaaaaa", rule: "raw fetch" })],
  };

  function fakeGh() {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    return {
      calls,
      gh: {
        defaultBranch: async () => "main",
        viewer: async () => "dana",
        openPull: async (opts: unknown) => {
          calls.push({ method: "POST", path: "pulls", body: opts });
          return { number: 12, html_url: "https://example.invalid/12" };
        },
      },
    };
  }

  it("submits nothing when every idea was already decided", async () => {
    const { gh, calls } = fakeGh();
    const gitCalls: string[][] = [];
    const res = await submitContribution({
      gh: gh as never,
      contribution,
      repoPath: "/nowhere",
      git: async (args) => {
        gitCalls.push([...args]);
        if (args[0] === "show" && String(args[1]).endsWith("rejected.txt")) return "raw-fetch-aaaaaa\t2026-11-01\n";
        return "";
      },
    });
    expect(res).toEqual({ nothing: "every idea here is already in the list or was decided (1); nothing to submit" });
    expect(gitCalls.some((c) => c[0] === "push")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("reads the list from the fetched base, not from the working tree", async () => {
    const { gh } = fakeGh();
    const gitCalls: string[][] = [];
    await submitContribution({
      gh: gh as never,
      contribution,
      repoPath: "/nowhere",
      git: async (args) => {
        gitCalls.push([...args]);
        return "";
      },
    });
    expect(gitCalls[0]).toEqual(["fetch", "--quiet", "origin", "main"]);
    expect(gitCalls[1]).toEqual(["show", `origin/main:${GUARDRAILS}`]);
  });

  it("pushes a branch and opens one PR", async () => {
    const { gh, calls } = fakeGh();
    const gitCalls: string[][] = [];
    const res = await submitContribution({
      gh: gh as never,
      contribution,
      repoPath: "/nowhere",
      git: async (args) => {
        gitCalls.push([...args]);
        return "";
      },
    });
    expect("pull" in res && res.pull).toBe(12);
    expect(gitCalls.filter((c) => c[0] === "push")).toHaveLength(1);
    expect(calls).toHaveLength(1);
    const body = calls[0]?.body as { head: string; base: string };
    expect(body.base).toBe("main");
    expect(body.head).toMatch(/^factory\/corrections-dana-/);
  });

  it("removes the worktree even when the push fails", async () => {
    const { gh } = fakeGh();
    const gitCalls: string[][] = [];
    await expect(
      submitContribution({
        gh: gh as never,
        contribution,
        repoPath: "/nowhere",
        git: async (args) => {
          gitCalls.push([...args]);
          if (args[0] === "push") throw new Error("no write access");
          return "";
        },
      }),
    ).rejects.toThrow(/no write access/);
    expect(gitCalls.some((c) => c[0] === "worktree" && c[1] === "remove")).toBe(true);
  });

  it("says the branch is already pushed when opening the PR fails", async () => {
    const gh = {
      defaultBranch: async () => "main",
      viewer: async () => "dana",
      openPull: async () => {
        throw new Error("403");
      },
    };
    await expect(
      submitContribution({ gh: gh as never, contribution, repoPath: "/nowhere", git: async () => "" }),
    ).rejects.toThrow(/was pushed, but opening the pull request failed/);
  });
});
