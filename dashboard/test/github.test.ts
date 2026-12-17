import { describe, it, expect } from "vitest";
import { GitHubClient, GitHubHttpError, decodeBase64 } from "../lib/github.js";
import { explainFailure } from "../lib/apply-settings.js";

/** A fetch stand-in, so the client is tested without the network. */
/**
 * The request body as the JSON string the client always sends. Asserting on
 * `String(body)` instead would quietly pass for any object, since that is
 * "[object Object]" and `toContain` would simply fail — or worse, match.
 */
function bodyOf(call: { init?: RequestInit } | undefined): string {
  const body = call?.init?.body;
  if (typeof body !== "string") throw new Error(`expected a JSON string body, got ${typeof body}`);
  return body;
}

function stubFetch(
  routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>,
): { fetch: typeof fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, ...(init === undefined ? {} : { init }) });
    const key = Object.keys(routes).find((k) => url.includes(k));
    const route = key === undefined ? { status: 404, body: { message: "Not Found" } } : routes[key]!;
    const status = route.status ?? 200;
    return new Response(route.body === undefined ? "" : JSON.stringify(route.body), {
      status,
      headers: { "content-type": "application/json", ...(route.headers ?? {}) },
    });
  };
  return { fetch: impl, calls };
}

const auth = { token: "github_pat_test", repo: "owner/name" };

describe("the GitHub client in a browser", () => {
  it("calls the global fetch as a plain function, not as a method of the client", async () => {
    // Browsers throw "Illegal invocation" when fetch runs with any `this` but the window.
    const real = globalThis.fetch;
    const strict = function (this: unknown): Promise<Response> {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    globalThis.fetch = strict;
    try {
      await new GitHubClient(auth).get("repos/owner/name");
    } finally {
      globalThis.fetch = real;
    }
  });
});

describe("the GitHub client", () => {
  it("sends the token and the API version on every request", async () => {
    const { fetch, calls } = stubFetch({ "repos/owner/name": { body: { full_name: "owner/name" } } });
    const c = new GitHubClient(auth, fetch);
    await c.get("repos/owner/name");
    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers["authorization"]).toBe("Bearer github_pat_test");
    expect(headers["x-github-api-version"]).toBe("2022-11-28");
  });

  it("turns an HTTP error into a message worth showing a person", async () => {
    for (const [status, expected] of [
      [401, "expired"],
      [403, "permission"],
      [404, "Not found"],
      [500, "having trouble"],
    ] as const) {
      const { fetch } = stubFetch({ "repos/": { status, body: { message: "x" } } });
      const c = new GitHubClient(auth, fetch);
      try {
        await c.get("repos/owner/name");
        throw new Error("should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(GitHubHttpError);
        expect((err as GitHubHttpError).human).toContain(expected);
      }
    }
  });

  it("treats a missing file as absent rather than as an error", async () => {
    // A factory that has not run yet has no index.json, which is a normal
    // state the dashboard must render, not a failure.
    const { fetch } = stubFetch({});
    const c = new GitHubClient(auth, fetch);
    expect(await c.fileFromRef("index.json")).toBeNull();
  });

  it("decodes a file from the contents API", async () => {
    const content = Buffer.from(JSON.stringify({ schema: "index/1" })).toString("base64");
    const { fetch } = stubFetch({ "contents/index.json": { body: { content, encoding: "base64" } } });
    const c = new GitHubClient(auth, fetch);
    expect(await c.fileFromRef<{ schema: string }>("index.json")).toEqual({ schema: "index/1" });
  });

  it("reads the factory's data from its own ref, not from a branch", async () => {
    const { fetch, calls } = stubFetch({ "contents/": { body: { content: "e30=", encoding: "base64" } } });
    const c = new GitHubClient(auth, fetch);
    await c.fileFromRef("index.json");
    expect(calls[0]?.url).toContain("ref=refs%2Ffactory%2Fdata");
  });

  it("returns null rather than throwing when a data file is not valid JSON", async () => {
    const content = Buffer.from("not json").toString("base64");
    const { fetch } = stubFetch({ "contents/": { body: { content, encoding: "base64" } } });
    const c = new GitHubClient(auth, fetch);
    expect(await c.fileFromRef("index.json")).toBeNull();
  });

  it("lists no live refs rather than failing when there are none", async () => {
    const { fetch } = stubFetch({});
    const c = new GitHubClient(auth, fetch);
    expect(await c.liveRefs()).toEqual([]);
  });

  it("tracks the rate limit from the response headers", async () => {
    const { fetch } = stubFetch({
      "repos/": {
        body: {},
        headers: { "x-ratelimit-remaining": "4321", "x-ratelimit-limit": "5000", "x-ratelimit-reset": "1800000000" },
      },
    });
    const c = new GitHubClient(auth, fetch);
    await c.get("repos/owner/name");
    expect(c.rateLimit?.remaining).toBe(4321);
    expect(c.rateLimit?.resetAt).toBeInstanceOf(Date);
  });

  it("reports a read-only token rather than letting an approval fail later", async () => {
    const { fetch } = stubFetch({
      "repos/owner/name": { body: { permissions: { push: false, pull: true }, private: true } },
    });
    const c = new GitHubClient(auth, fetch);
    const access = await c.checkAccess();
    expect(access.ok).toBe(true);
    if (access.ok) {
      expect(access.readOnly).toBe(true);
      expect(access.reason).toContain("approving");
    }
  });

  it("reports a token that cannot see the repo at all", async () => {
    const { fetch } = stubFetch({});
    const c = new GitHubClient(auth, fetch);
    const access = await c.checkAccess();
    expect(access.ok).toBe(false);
  });

  it("accepts a token with push access", async () => {
    const { fetch } = stubFetch({
      "repos/owner/name": { body: { permissions: { push: true }, private: false } },
    });
    const c = new GitHubClient(auth, fetch);
    const access = await c.checkAccess();
    expect(access).toEqual({ ok: true, readOnly: false });
  });

  it("creates an issue, which is how a new request enters the factory", async () => {
    const { fetch, calls } = stubFetch({
      "issues": { status: 201, body: { number: 7, html_url: "https://github.com/owner/name/issues/7" } },
    });
    const c = new GitHubClient(auth, fetch);
    const issue = await c.createIssue("Export is empty", "steps…");
    expect(issue.number).toBe(7);
    expect(calls[0]?.init?.method).toBe("POST");
    expect(bodyOf(calls[0])).toContain("Export is empty");
  });

  it("approves a pull request with the APPROVE event", async () => {
    const { fetch, calls } = stubFetch({ "pulls/311/reviews": { body: {} } });
    const c = new GitHubClient(auth, fetch);
    await c.approvePull(311);
    expect(bodyOf(calls[0])).toContain("APPROVE");
  });
});

describe("decodeBase64", () => {
  it("handles the newlines GitHub puts in base64 content", () => {
    const raw = Buffer.from("hello world").toString("base64");
    const wrapped = `${raw.slice(0, 4)}\n${raw.slice(4)}\n`;
    expect(decodeBase64(wrapped)).toBe("hello world");
  });

  it("round-trips non-ascii", () => {
    const text = '{"note":"café — 100%"}';
    expect(decodeBase64(Buffer.from(text, "utf8").toString("base64"))).toBe(text);
  });
});

describe("the client's pull request and Actions additions", () => {
  it("closes a pull request without merging it", async () => {
    const { fetch, calls } = stubFetch({ "pulls/7": { body: {} } });
    await new GitHubClient(auth, fetch).closePull(7);
    expect(calls[0]?.url).toContain("repos/owner/name/pulls/7");
    expect(calls[0]?.init?.method).toBe("PATCH");
    expect(JSON.parse(bodyOf(calls[0]))).toEqual({ state: "closed" });
  });

  it("comments on one line of the diff, anchored to the commit it was written about", async () => {
    const { fetch, calls } = stubFetch({ "pulls/7/comments": { status: 201, body: {} } });
    await new GitHubClient(auth, fetch).createReviewComment(7, { body: "Use the formatter.", commit: "abc123", path: "src/a.ts", line: 19, side: "RIGHT" });
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(bodyOf(calls[0]))).toEqual({ body: "Use the formatter.", commit_id: "abc123", path: "src/a.ts", line: 19, side: "RIGHT" });
  });

  it("cancels a workflow run", async () => {
    const { fetch, calls } = stubFetch({ "actions/runs/99/cancel": { status: 202, body: {} } });
    await new GitHubClient(auth, fetch).cancelWorkflowRun(99);
    expect(calls[0]?.url).toContain("repos/owner/name/actions/runs/99/cancel");
    expect(calls[0]?.init?.method).toBe("POST");
  });

  it("reads check runs, workflows and workflow runs out of GitHub's wrappers", async () => {
    const { fetch } = stubFetch({
      "check-runs": { body: { total_count: 1, check_runs: [{ id: 1, name: "ci", status: "completed", conclusion: "success" }] } },
      "actions/workflows": { body: { total_count: 1, workflows: [{ id: 2, name: "Gates", path: ".github/workflows/factory-gates.yml", state: "active" }] } },
      "actions/runs": { body: { total_count: 1, workflow_runs: [{ id: 3, name: "Gates", workflow_id: 2, status: "completed", conclusion: "failure", created_at: "", updated_at: "", html_url: "", event: "push" }] } },
    });
    const c = new GitHubClient(auth, fetch);
    expect((await c.checkRuns("abc"))[0]?.conclusion).toBe("success");
    expect((await c.workflows())[0]?.path).toBe(".github/workflows/factory-gates.yml");
    expect((await c.workflowRuns())[0]?.conclusion).toBe("failure");
  });

  it("reads a pull request in full", async () => {
    const { fetch } = stubFetch({ "pulls/7": { body: { number: 7, body: "Adds export.", mergeable_state: "clean" } } });
    const pr = await new GitHubClient(auth, fetch).pull(7);
    expect(pr.body).toBe("Adds export.");
    expect(pr.mergeable_state).toBe("clean");
  });

  it("drops requests by writing a drop to the factory's inbox and starting the Chief of Staff on it", async () => {
    const { fetch, calls } = stubFetch({
      "repos/owner/name": { body: { default_branch: "trunk" } },
      "git/blobs": { body: { sha: "b1" } },
      "git/trees": { body: { sha: "t1" } },
      "git/commits": { body: { sha: "c1" } },
      "git/refs": { body: {} },
      "factory-chat.yml/dispatches": { status: 204 },
    });
    await new GitHubClient(auth, fetch).dropRequests(["wi-1", "wi-2"], "Not needed any more");
    const blob = JSON.parse(bodyOf(calls.find((c) => c.url.endsWith("git/blobs"))));
    expect(JSON.parse(blob.content)).toMatchObject({ kind: "drop", work_items: ["wi-1", "wi-2"], why: "Not needed any more" });
    const ref = JSON.parse(bodyOf(calls.find((c) => c.url.endsWith("git/refs"))));
    expect(ref.ref).toMatch(/^refs\/factory\/inbox\/drop_/);
    const dispatch = JSON.parse(bodyOf(calls.find((c) => c.url.includes("factory-chat.yml/dispatches"))));
    expect(dispatch).toMatchObject({ ref: "trunk", inputs: { mode: "drop" } });
    expect(dispatch.inputs.inbox_id).toBe(ref.ref.replace("refs/factory/inbox/", ""));
    // The old workflows are gone: nothing is sent to them, and a 404 is not turned into a chat message.
    expect(calls.some((c) => /factory-(drop|intake|run)\.yml/.test(c.url))).toBe(false);
  });

  it("starts a request again through the work workflow only", async () => {
    const { fetch, calls } = stubFetch({
      "factory-work.yml/dispatches": { status: 404, body: { message: "Not Found" } },
      "repos/owner/name": { body: { default_branch: "main" } },
    });
    await expect(new GitHubClient(auth, fetch).retryRequest("wi-1")).rejects.toBeInstanceOf(GitHubHttpError);
    expect(calls.some((c) => c.url.includes("factory-run.yml"))).toBe(false);
  });

  it("continues a paused request through the work workflow in resume mode, with its work item and pipeline", async () => {
    const { fetch, calls } = stubFetch({
      "factory-work.yml/dispatches": { status: 202 },
      "repos/owner/name": { body: { default_branch: "trunk" } },
    });
    const sent = await new GitHubClient(auth, fetch).resumeRequest("wi-9", "gardening");
    const dispatch = JSON.parse(bodyOf(calls.find((c) => c.url.includes("factory-work.yml/dispatches"))));
    expect(dispatch).toEqual({ ref: "trunk", inputs: { work_item: "wi-9", pipeline: "gardening", mode: "resume" } });
    expect(sent.workflow).toBe("factory-work.yml");
  });

  it("says plainly what to do when GitHub refuses to continue a paused request", async () => {
    const { fetch } = stubFetch({
      "factory-work.yml/dispatches": { status: 403, body: { message: "Resource not accessible by personal access token" } },
      "repos/owner/name": { body: { default_branch: "trunk" } },
    });
    const error = await new GitHubClient(auth, fetch).resumeRequest("wi-9", "product_work").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubHttpError);
    expect((error as GitHubHttpError).human).toMatch(/not allowed to do that.*Actions.*Add that permission, then sign in again/);
  });

  it("runs the review now with force, and other workflows with no inputs", async () => {
    const { fetch, calls } = stubFetch({
      "repos/owner/name": { body: { default_branch: "main" } },
      "dispatches": { status: 204 },
    });
    const c = new GitHubClient(auth, fetch);
    await c.runWorkflowNow("factory-review.yml");
    await c.runWorkflowNow("factory-garden.yml");
    const bodies = calls.filter((x) => x.url.includes("dispatches")).map((x) => JSON.parse(bodyOf(x)) as unknown);
    expect(bodies).toEqual([{ ref: "main", inputs: { force: "true" } }, { ref: "main", inputs: {} }]);
  });
});

describe("a rate limit", () => {
  const reset = String(Math.floor(Date.now() / 1000) + 600);
  const spent = { status: 403, body: { message: "API rate limit exceeded for user ID 1." }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } };

  it("is named, with when it resets, and not called a missing permission", async () => {
    const c = new GitHubClient(auth, stubFetch({ "contents/x.json": spent }).fetch);
    const e = await c.get("repos/owner/name/contents/x.json").catch((err: unknown) => err as GitHubHttpError);
    const said = (e as GitHubHttpError).human;
    expect(said).toMatch(/rate limit.*resets at .+, in (10|11) minutes/);
    expect(said).not.toMatch(/not allowed|Add that permission/);
    expect(explainFailure(e)).toBe(said);
  });

  it("is recognised as a secondary limit from retry-after", async () => {
    const c = new GitHubClient(auth, stubFetch({ "issues": { status: 403, body: { message: "You have exceeded a secondary rate limit." }, headers: { "retry-after": "60" } } }).fetch);
    await expect(c.createIssue("t", "b").catch((e: unknown) => Promise.reject(new Error((e as GitHubHttpError).human)))).rejects.toThrow(/rate limit.*in 1 minute\./);
  });

  it("does not report missing permissions at sign-in", async () => {
    for (const routes of [{ "repos/owner/name": spent }, { "/contents": spent, "repos/owner/name": { body: {} } }]) {
      const access = await new GitHubClient(auth, stubFetch(routes).fetch).checkAccess();
      expect(access.ok).toBe(false);
      expect(access.reason).toMatch(/rate limit/);
    }
  });

  it("leaves a plain 403 naming the permission", async () => {
    const c = new GitHubClient(auth, stubFetch({ "contents/x.json": { status: 403, body: { message: "Resource not accessible" }, headers: { "x-ratelimit-remaining": "4000" } } }).fetch);
    const e = await c.get("repos/owner/name/contents/x.json").catch((err: unknown) => err as GitHubHttpError);
    expect((e as GitHubHttpError).human).toMatch(/not allowed to do that/);
  });
});
