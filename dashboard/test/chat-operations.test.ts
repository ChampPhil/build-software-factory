import { describe, expect, it, vi } from "vitest";
import type { ChatOperation, StateDoc } from "@bsf/shared";
import { OperationRefused, operationId, operationIsFinal, operationSentence, runOperation, type OperationWorld } from "../lib/chat-operations";

const WI = "wi_01HZX0000000000000000000AB";

function world(over: { comments?: string[]; reviews?: string[]; state?: Partial<StateDoc> } = {}) {
  const calls: string[] = [];
  const client = {
    repo: "o/r",
    issueComments: async () => (over.comments ?? []).map((body) => ({ body })),
    pullReviews: async () => (over.reviews ?? []).map((body) => ({ body })),
    comment: async (n: number, b: string) => { calls.push(`comment ${n} ${b}`); },
    requestChanges: async (n: number, b: string) => { calls.push(`changes ${n} ${b}`); },
    approvePull: async (n: number) => { calls.push(`approve ${n}`); },
    mergePull: async (n: number, m: string) => { calls.push(`merge ${n} ${m}`); },
    cancelWorkflowRun: async (n: number) => { calls.push(`cancel ${n}`); },
    dropRequests: async (ids: string[], why: string) => { calls.push(`drop ${ids.join()} ${why}`); },
    retryRequest: async (id: string) => { calls.push(`retry ${id}`); },
    resumeRequest: async (id: string, p: string) => { calls.push(`resume ${id} ${p}`); },
    rerunFailedJobs: async (n: number) => { calls.push(`rerun ${n}`); },
    writeInboxEnvelope: async (e: { kind: string }) => { calls.push(`envelope ${e.kind}`); },
    fileFromRef: async () => ({ actions_run_id: 777 }),
  };
  const state = { open_items: [{ id: WI, title: "Waitlist cap", pipeline: "product_work", status: "paused" }], recent_runs: [{ id: "run_x", work_item: WI, title: "Waitlist cap", outcome: "running" }], ...over.state } as unknown as StateDoc;
  const w: OperationWorld = { client: client as never, state, live: [] };
  return { w, calls };
}

describe("carrying out what the chief asked", () => {
  it("posts a comment once: a second try finds its marker and does nothing", async () => {
    const id = operationId("t_abc", 0);
    const first = world();
    await runOperation(id, { op: "comment", number: 5, body: "Looks good" }, first.w);
    expect(first.calls[0]).toContain("comment 5 Looks good");
    const marker = first.calls[0]!.match(/<!-- bsf-op:[^>]+-->/)![0];
    const again = world({ comments: [`Looks good\n\n${marker}`] });
    expect(await runOperation(id, { op: "comment", number: 5, body: "Looks good" }, again.w)).toMatch(/Already posted/);
    expect(again.calls).toEqual([]);
  });

  it("asks for changes through a review, and not twice", async () => {
    const id = operationId("t_abc", 1);
    const first = world();
    await runOperation(id, { op: "request_changes", pr: 9, body: "Rename it" }, first.w);
    const marker = first.calls[0]!.match(/<!-- bsf-op:[^>]+-->/)![0];
    const again = world({ reviews: [`Rename it ${marker}`] });
    expect(await runOperation(id, { op: "request_changes", pr: 9, body: "Rename it" }, again.w)).toMatch(/Already asked/);
  });

  it("merges with the squash default, and with the method it was given", async () => {
    const a = world(); await runOperation("i", { op: "merge_pr", pr: 3 }, a.w);
    const b = world(); await runOperation("i", { op: "merge_pr", pr: 3, method: "rebase" }, b.w);
    expect(a.calls).toEqual(["merge 3 squash"]);
    expect(b.calls).toEqual(["merge 3 rebase"]);
  });

  it("stops the Actions run behind a running request", async () => {
    const a = world();
    await runOperation("i", { op: "stop_run", work_item: WI }, a.w);
    expect(a.calls).toEqual(["cancel 777"]);
  });

  it("says plainly when there is nothing to stop or to run again", async () => {
    const none = world({ state: { open_items: [], recent_runs: [] } });
    await expect(runOperation("i", { op: "stop_run", work_item: WI }, none.w)).rejects.toBeInstanceOf(OperationRefused);
    await expect(runOperation("i", { op: "rerun_checks", work_item: WI }, none.w)).rejects.toBeInstanceOf(OperationRefused);
    await expect(runOperation("i", { op: "resume_request", work_item: WI }, none.w)).rejects.toBeInstanceOf(OperationRefused);
  });

  it("resumes with the request's own pipeline, and drops with the reason", async () => {
    const a = world();
    await runOperation("i", { op: "resume_request", work_item: WI }, a.w);
    await runOperation("i", { op: "drop_request", work_item: WI, why: "not needed" }, a.w);
    expect(a.calls).toEqual([`resume ${WI} product_work`, `drop ${WI} not needed`]);
  });

  it("writes a note for the running work as an inbox message", async () => {
    const a = world();
    await runOperation(operationId("t_01ABC", 0), { op: "steer", run_id: "run_01HZX0000000000000000000AB", note: "use v2" }, a.w);
    expect(a.calls).toEqual(["envelope steer"]);
  });

  it("names the request by its title, and warns before what cannot be undone", () => {
    const { w } = world();
    expect(operationSentence({ op: "stop_run", work_item: WI }, w.state)).toBe('Stop "Waitlist cap"');
    const final: ChatOperation[] = [{ op: "merge_pr", pr: 1 }, { op: "drop_request", work_item: WI, why: "x" }, { op: "stop_run", work_item: WI }];
    for (const o of final) expect(operationIsFinal(o)).toBe(true);
    expect(operationIsFinal({ op: "approve_pr", pr: 1 })).toBe(false);
    void vi;
  });
});

describe("why an action failed, in words", () => {
  it("uses GitHub's own sentence for a refusal, never a path or a status code", async () => {
    const { GitHubHttpError } = await import("../lib/github");
    const { failureWords } = await import("../lib/chat-operations");
    const own = new GitHubHttpError(422, "repos/o/r/pulls/1/reviews", JSON.stringify({ message: "Can not request changes on your own pull request" }), "POST");
    expect(failureWords(own)).toBe("GitHub said no: Can not request changes on your own pull request.");
    const notMergeable = new GitHubHttpError(405, "repos/o/r/pulls/1/merge", JSON.stringify({ message: "Pull Request is not mergeable" }), "PUT");
    expect(failureWords(notMergeable)).toContain("not mergeable");
    expect(failureWords(new GitHubHttpError(401, "x", "", "GET"))).toMatch(/token was refused/);
    expect(failureWords(new Error("boom with a path repos/o/r"))).toBe("That did not work. Try again in a moment.");
    expect(failureWords(new OperationRefused("Nothing is running for that request right now."))).toBe("Nothing is running for that request right now.");
  });
});
