import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { GitHubClient, decodeBase64 } from "../lib/github.js";
import { applyWorkflowUpdate } from "../lib/apply-update.js";
import type { StateWorkflowUpdate } from "@bsf/shared";

const shipped = readFileSync(new URL("../../cli/assets/workflows/factory-schedule.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const old = shipped.replace('"0 6 * * *"', '"0 2 * * *"').replace("__RUNNER_REPO__", "up/stream").replaceAll("__DEFAULT_BRANCH__", "main").replace("name: factory-schedule", "name: factory-schedule # old");

const pending: StateWorkflowUpdate = {
  version: "1.2.0", upstream: "up/stream", ref: "v1.2.0", files: [".github/workflows/factory-schedule.yml", "not-a-workflow.txt"], noticed_at: "2026-12-01T00:00:00Z",
};

interface Call { method: string; path: string; body: unknown }
function fakeGitHub(opts: { refuse?: boolean; checks?: { name: string; status: string; conclusion: string | null }[] } = {}) {
  const calls: Call[] = [];
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const fetch = ((url: string, init?: RequestInit) => {
    const path = url.replace("https://api.github.com/", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (method === "GET" && path === "repos/o/r") return json({ default_branch: "main" });
    if (method === "GET" && path.endsWith("git/ref/heads/main")) return json({ object: { sha: "tip" } });
    if (method === "GET" && path.startsWith("repos/up/stream/contents/cli/assets/workflows/factory-schedule.yml")) return json({ content: b64(shipped) });
    if (method === "GET" && path.includes("contents/.github/workflows/factory-schedule.yml")) return path.includes("ref=factory%2Fupdate") ? json({}, 404) : json({ content: b64(old), sha: "oldsha" });
    if (method === "GET" && path.includes("/git/ref/heads/factory/update")) return json({}, 404);
    if (method === "GET" && path.includes("/pulls?state=open")) return json([]);
    if (method === "POST" && path.endsWith("git/refs")) return json({});
    if (method === "PUT" && path.includes("/contents/")) return opts.refuse ? json({ message: "Resource not accessible" }, 403) : json({});
    if (method === "POST" && path.endsWith("/pulls")) return json({ number: 9, html_url: "https://github.com/o/r/pull/9", head: { sha: "h" } }, 201);
    if (method === "GET" && path.endsWith("/pulls/9")) return json({ head: { sha: "h" } });
    if (method === "GET" && path.includes("/check-runs")) return json({ check_runs: opts.checks ?? [{ name: "Factory-Clear", status: "completed", conclusion: "success" }] });
    if (method === "PUT" && path.endsWith("/merge")) return json({ merged: true });
    if (method === "DELETE") return json({}, 204);
    return json({ message: `unexpected ${method} ${path}` }, 500);
  }) as unknown as typeof globalThis.fetch;
  return { client: new GitHubClient({ token: "t", repo: "o/r" }, fetch), calls };
}
const fast = { sleep: async () => undefined, pollMs: 0, waitMs: 2_000 };

describe("the Update button", () => {
  it("writes the release's workflow, keeping the owner's cron time, and merges it", async () => {
    const { client, calls } = fakeGitHub();
    const stages: string[] = [];
    const r = await applyWorkflowUpdate(client, pending, { ...fast, onStage: (s) => stages.push(s) });
    expect(r).toMatchObject({ status: "done", pr: 9 });
    expect(stages).toEqual(["reading", "writing", "checking", "merging"]);
    const put = calls.find((c) => c.method === "PUT" && c.path.includes("/contents/"))!;
    expect((put.body as { branch: string }).branch).toBe("factory/update");
    const text = decodeBase64((put.body as { content: string }).content);
    expect(text).toContain('"0 2 * * *"');
    expect(text).toContain("FACTORY_REPOSITORY: up/stream");
    expect(calls.filter((c) => c.method === "PUT" && c.path.includes("/contents/")).length).toBe(1);
    expect(calls.find((c) => c.path.endsWith("/merge"))!.body).toEqual({ merge_method: "squash" });
  });

  it("says what is missing when the sign-in cannot write workflows", async () => {
    const { client } = fakeGitHub({ refuse: true });
    const r = await applyWorkflowUpdate(client, pending, fast);
    expect(r.status).toBe("failed");
    expect((r as { message: string }).message).toMatch(/Workflows/);
  });

  it("leaves the pull request open when the checks fail", async () => {
    const { client, calls } = fakeGitHub({ checks: [{ name: "Factory-Clear", status: "completed", conclusion: "failure" }] });
    const r = await applyWorkflowUpdate(client, pending, fast);
    expect(r).toMatchObject({ status: "open", pr: 9 });
    expect(calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
  });
});
