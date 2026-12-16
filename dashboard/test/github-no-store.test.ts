import { describe, expect, it } from "vitest";
import { GitHubClient } from "../lib/github.js";

/**
 * GitHub answers reads with `Cache-Control: private, max-age=60`. A read that
 * leaves the browser's cache on can show a copy up to a minute old, even right
 * after the person acted. Every read must ask for fresh data.
 */

// Methods that change something (or are plumbing), so they are not reads.
const NOT_READS = new Set([
  "constructor", "send", "decideGuardrail", "removeGuardrail", "dispatchIntake", "moveRequest", "addStandingGoal",
  "removeStandingGoal", "createIssue", "approvePull", "requestChanges", "comment", "addLabels", "mergePull",
  "setIssueState", "removeLabel", "rerunFailedJobs", "dropRequests", "retryRequest", "runWorkflowNow", "closePull",
  "createReviewComment", "cancelWorkflowRun", "putActionsSecret", "dispatchWorkflow", "writeInboxEnvelope",
  "uploadMediaFiles", "dispatchFactoryChat", "dispatchFactoryWork", "sendV2Action", "rateLimit", "repo", "request",
]);

// How to call each read. Every other method on the client must be listed above or here.
const READS: Record<string, (c: GitHubClient) => Promise<unknown>> = {
  dataRefChanged: (c) => c.dataRefChanged(null),
  dataRefChangedWithEtag: (c) => c.dataRefChanged('W/"abc"'),
  get: (c) => c.get("repos/o/n"),
  getOrNull: (c) => c.getOrNull("repos/o/n"),
  fileFromRef: (c) => c.fileFromRef("a.json"),
  listFromRef: (c) => c.listFromRef("dir"),
  listDirsFromRef: (c) => c.listDirsFromRef("steps"),
  fileFromRepo: (c) => c.fileFromRepo("a.json"),
  defaultBranch: (c) => c.defaultBranch(),
  mediaFile: (c) => c.mediaFile("a.png"),
  liveRefs: (c) => c.liveRefs(),
  readLiveStream: (c) => c.readLiveStream("run_test"),
  listLiveStreams: (c) => c.listLiveStreams(),
  pulls: (c) => c.pulls(),
  issues: (c) => c.issues(),
  textFromRepo: (c) => c.textFromRepo("a.md"),
  writers: (c) => c.writers(),
  issueComments: (c) => c.issueComments(1),
  issueCommentsSince: (c) => c.issueCommentsSince(1, null),
  issueCommentsSinceWithEtag: (c) => c.issueCommentsSince(1, 'W/"abc"'),
  canWrite: (c) => c.canWrite(),
  issue: (c) => c.issue(1),
  pullFiles: (c) => c.pullFiles(1),
  lastRunOf: (c) => c.lastRunOf(1),
  pull: (c) => c.pull(1),
  checkRuns: (c) => c.checkRuns("abc"),
  checkRun: (c) => c.checkRun(1),
  workflows: (c) => c.workflows(),
  workflowJobs: (c) => c.workflowJobs(1),
  workflowRuns: (c) => c.workflowRuns(),
  actionsPublicKey: (c) => c.actionsPublicKey(),
  installedRepos: (c) => c.installedRepos(),
  checkAccess: (c) => c.checkAccess(),
};

describe("every read of the GitHub client", () => {
  it("accounts for every method on the client, so a new one cannot skip this check", () => {
    const names = Object.getOwnPropertyNames(GitHubClient.prototype);
    const known = new Set([...NOT_READS, ...Object.keys(READS).map((k) => k.replace(/WithEtag$/, ""))]);
    expect(names.filter((n) => !known.has(n))).toEqual([]);
  });

  for (const [name, call] of Object.entries(READS)) {
    it(`${name} asks for fresh data`, async () => {
      const seen: { url: string; init?: RequestInit }[] = [];
      const spy = (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url, ...(init === undefined ? {} : { init }) });
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const client = new GitHubClient({ token: "t", repo: "o/n" }, spy);
      await call(client).catch(() => undefined);
      expect(seen.length).toBeGreaterThan(0);
      for (const s of seen) expect(s.init?.cache, s.url).toBe("no-store");
    });
  }

  it("still sends the ETag, so an unchanged answer costs nothing", async () => {
    let init: RequestInit | undefined;
    const spy = (async (_u: string, i?: RequestInit) => {
      init = i;
      return new Response(null, { status: 304 });
    }) as unknown as typeof fetch;
    const r = await new GitHubClient({ token: "t", repo: "o/n" }, spy).dataRefChanged('W/"abc"');
    expect(r.changed).toBe(false);
    expect((init?.headers as Record<string, string>)["if-none-match"]).toBe('W/"abc"');
    expect(init?.cache).toBe("no-store");
  });

  it("leaves writes alone", async () => {
    let init: RequestInit | undefined;
    const spy = (async (_u: string, i?: RequestInit) => {
      init = i;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await new GitHubClient({ token: "t", repo: "o/n" }, spy).comment(1, "hi");
    expect(init?.cache).toBeUndefined();
  });
});
