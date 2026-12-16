import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { GitHubClient, decodeBase64 } from "../lib/github.js";
import { CLEAR_CHECK, POLICY_CHECK } from "@bsf/shared";
import { applySettingsChange } from "../lib/apply-settings.js";
import { SETTINGS, schemaRule } from "../lib/settings.js";

const template = readFileSync(new URL("../../templates/definition/factory.yaml", import.meta.url), "utf8");
const garden = readFileSync(new URL("../../templates/workflows/factory-schedule.yml", import.meta.url), "utf8");
const ok = (name: string, at = "2026-11-22T20:00:30Z") => ({ name, status: "completed", conclusion: "success", completed_at: at });
const both = [ok(POLICY_CHECK), ok(CLEAR_CHECK)];
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

interface Call { method: string; path: string; body: unknown }

/** A small stand-in for the GitHub API, answering only what the flow asks. */
function fakeGitHub(opts: {
  checks?: (n: number) => { name: string; status: string; conclusion: string | null; completed_at: string | null }[];
  mergeStatus?: number;
  fail?: { match: RegExp; status: number };
  noWorkflow?: boolean;
  workflowText?: string;
} = {}) {
  const calls: Call[] = [];
  let polls = 0;
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const fetch = ((url: string, init?: RequestInit) => {
    const path = url.replace("https://api.github.com/", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (opts.fail?.match.test(`${method} ${path}`)) return json({ message: "no" }, opts.fail.status);
    if (method === "GET" && path === "repos/o/r") return json({ default_branch: "main" });
    if (method === "GET" && path.endsWith("git/ref/heads/main")) return json({ object: { sha: "tipsha" } });
    if (method === "GET" && path.includes("contents/.factory/definition/factory.yaml")) return json({ content: b64(template), sha: "fsha" });
    if (method === "GET" && (path.includes("contents/.github/workflows/factory-garden.yml") || path.includes("contents/.github/workflows/factory-schedule.yml"))) {
      return opts.noWorkflow === true ? json({}, 404) : json({ content: b64(opts.workflowText ?? garden), sha: "wsha" });
    }
    if (method === "POST" && path.endsWith("git/refs")) return json({});
    if (method === "PUT" && path.includes("/contents/")) return json({});
    if (method === "POST" && path.endsWith("/pulls")) return json({ number: 12, html_url: "https://github.com/o/r/pull/12", head: { sha: "headsha" } }, 201);
    if (method === "POST" && path.endsWith("/labels")) return json([]);
    if (method === "GET" && path.endsWith("/pulls/12")) return json({ updated_at: "2026-11-22T20:00:10Z" });
    if (method === "GET" && path.includes("/check-runs")) {
      polls += 1;
      const rows = opts.checks?.(polls) ?? both;
      return json({ check_runs: rows });
    }
    if (method === "PUT" && path.endsWith("/merge")) return json({ merged: true }, opts.mergeStatus ?? 200);
    if (method === "DELETE") return json({}, 204);
    return json({ message: `unexpected ${method} ${path}` }, 500);
  }) as unknown as typeof globalThis.fetch;
  return { client: new GitHubClient({ token: "t", repo: "o/r" }, fetch), calls };
}

const fast = { sleep: async () => undefined, pollMs: 0, waitMs: 5_000 };
const put = (calls: Call[], file: string) => calls.find((c) => c.method === "PUT" && c.path.includes(file))?.body as { content: string; branch: string; sha: string } | undefined;

describe("changing a setting from the dashboard", () => {
  it("opens a settings PR, waits for the factory's check, merges, and tidies the branch", async () => {
    const { client, calls } = fakeGitHub();
    const stages: string[] = [];
    const r = await applySettingsChange(client, { monthly_budget: 50 }, { ...fast, onStage: (s) => stages.push(s) });
    expect(r).toMatchObject({ status: "applied", pr: 12, summary: ["Monthly budget: $70 -> $50"] });
    expect(stages).toEqual(["reading", "opening", "checking", "merging"]);

    const written = put(calls, "factory.yaml")!;
    expect(written.sha).toBe("fsha");
    expect(written.branch).toMatch(/^factory-settings\//);
    const text = decodeBase64(written.content);
    expect((parseYaml(text) as { budget: { monthly_usd: number } }).budget.monthly_usd).toBe(50);

    const label = calls.find((c) => c.path.endsWith("/labels"))!;
    expect(label.body).toEqual({ labels: ["factory:settings"] });
    expect(calls.find((c) => c.method === "POST" && c.path.endsWith("/pulls"))!.body).toMatchObject({ base: "main" });
    expect(calls.find((c) => c.path.endsWith("/merge"))!.body).toEqual({ merge_method: "squash" });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
    // Nothing was written to the default branch directly.
    expect(calls.filter((c) => c.method === "PUT" && c.path.includes("/contents/")).every((c) => (c.body as { branch: string }).branch.startsWith("factory-settings/"))).toBe(true);
  });

  it("changes the cleanup workflow's cron in the same PR, and nothing else in it", async () => {
    const { client, calls } = fakeGitHub();
    const r = await applySettingsChange(client, { gardening_hour: 3 }, fast);
    expect(r.status).toBe("applied");
    const wf = decodeBase64(put(calls, "factory-schedule.yml")!.content);
    expect(wf).toContain('- cron: "0 3 * * *"');
    expect(wf.replace('"0 3 * * *"', '"0 6 * * *"')).toBe(garden);
  });

  it("updates factory/3 pipeline auto_merge and role models without retired keys", async () => {
    const { client, calls } = fakeGitHub();
    const r = await applySettingsChange(
      client,
      {
        auto_merge_definition_change: true,
        auto_merge_conflict_fix: true,
        model_builder: "gpt-5.3-codex",
      },
      fast,
    );
    expect(r.status).toBe("applied");
    const parsed = parseYaml(decodeBase64(put(calls, "factory.yaml")!.content)) as Record<string, unknown>;
    const pipelines = parsed["pipelines"] as Record<string, { auto_merge?: boolean }>;
    const sandbox = (parsed["sandbox"] ?? {}) as Record<string, unknown>;
    const models = parsed["models"] as Record<string, string>;
    expect(pipelines["definition"]?.auto_merge).toBe(true);
    expect(pipelines["conflict"]?.auto_merge).toBe(true);
    expect("definition_change" in pipelines).toBe(false);
    expect("conflict_fix" in pipelines).toBe(false);
    expect("open_network" in sandbox).toBe(false);
    expect("secrets_guard" in sandbox).toBe(false);
    expect(models["builder"]).toBe("gpt-5.3-codex");
  });

  it("ignores a check that finished before the label, and merges on the ones after", async () => {
    const stale = { name: POLICY_CHECK, status: "completed", conclusion: "failure", completed_at: "2026-11-22T20:00:05Z" };
    const real = ok(POLICY_CHECK, "2026-11-22T20:00:40Z");
    const { client } = fakeGitHub({
      checks: (n) => (n === 1 ? [stale] : n === 2 ? [stale, { name: POLICY_CHECK, status: "in_progress", conclusion: null, completed_at: null }] : [stale, real, ok(CLEAR_CHECK)]),
    });
    expect((await applySettingsChange(client, { monthly_budget: 50 }, fast)).status).toBe("applied");
  });

  it("waits for the checks that really exist: the policy job and Factory-Clear, never a check nothing posts", async () => {
    // The old name this code waited for; no workflow or runner has ever posted it.
    const phantom = ok("factory/policy");
    const only = fakeGitHub({ checks: () => [phantom] });
    expect(await applySettingsChange(only.client, { monthly_budget: 50 }, { ...fast, waitMs: 0 })).toMatchObject({ status: "open" });
    expect(only.calls.some((c) => c.path.endsWith("/merge"))).toBe(false);

    // Policy alone is not enough: Factory-Clear must pass too.
    const policyOnly = fakeGitHub({ checks: () => [ok(POLICY_CHECK)] });
    expect(await applySettingsChange(policyOnly.client, { monthly_budget: 50 }, { ...fast, waitMs: 0 })).toMatchObject({ status: "open" });
    expect(policyOnly.calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
  });

  it("names the check that failed, and does not merge", async () => {
    const { client, calls } = fakeGitHub({ checks: () => [ok(POLICY_CHECK), { name: CLEAR_CHECK, status: "completed", conclusion: "failure", completed_at: "2026-11-22T20:00:31Z" }] });
    const r = await applySettingsChange(client, { monthly_budget: 50 }, fast);
    expect(r).toMatchObject({ status: "open", pr: 12, reason: expect.stringContaining(CLEAR_CHECK) });
    expect(calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
  });

  it("leaves the PR open and says why when the policy check fails", async () => {
    const { client, calls } = fakeGitHub({ checks: () => [{ name: POLICY_CHECK, status: "completed", conclusion: "failure", completed_at: "2026-11-22T20:00:30Z" }] });
    const r = await applySettingsChange(client, { monthly_budget: 50 }, fast);
    expect(r).toMatchObject({ status: "open", pr: 12 });
    expect(calls.some((c) => c.path.endsWith("/merge"))).toBe(false);
  });

  it("leaves it open when the check has not finished in time, and when GitHub wants a review or the queue", async () => {
    const waiting = fakeGitHub();
    const w = await applySettingsChange(waiting.client, { monthly_budget: 50 }, { ...fast, waitMs: 0 });
    expect(w).toMatchObject({ status: "open" });
    expect(waiting.calls.some((c) => c.path.endsWith("/merge"))).toBe(false);

    const blocked = fakeGitHub({ mergeStatus: 405 });
    expect(await applySettingsChange(blocked.client, { monthly_budget: 50 }, fast)).toMatchObject({ status: "open", reason: expect.stringMatching(/review or the merge queue/) });
  });

  it("takes every range from the factory's own schema, so a value the schema refuses is never saved", async () => {
    const grace = SETTINGS.find((x) => x.id === "product_work_hard_stop_pct")!;
    expect([grace.min, grace.max]).toEqual([100, 200]);
    const a = fakeGitHub();
    const r = await applySettingsChange(a.client, { product_work_hard_stop_pct: 201 }, fast);
    expect(r).toMatchObject({ status: "refused", problems: [{ id: "product_work_hard_stop_pct", message: expect.stringMatching(/at most 200/) }] });
    expect(a.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("never offers a range wider than the schema allows, for any setting", () => {
    for (const s of SETTINGS) {
      const rule = schemaRule(s.path);
      if (s.kind === "cron_hour" || rule === null) continue;
      if (rule.minimum !== undefined && s.min !== undefined) expect(s.min, s.id).toBeGreaterThanOrEqual(rule.minimum);
      if (rule.maximum !== undefined) expect(s.max, s.id).toBeLessThanOrEqual(rule.maximum);
    }
  });

  it("opens nothing when a value is refused, or nothing would change", async () => {
    const a = fakeGitHub();
    const refused = await applySettingsChange(a.client, { product_work_hard_stop_pct: 50 }, fast);
    expect(refused).toMatchObject({ status: "refused", problems: [{ message: expect.stringMatching(/at least 100/) }] });
    expect(a.calls.every((c) => c.method === "GET")).toBe(true);

    const b = fakeGitHub();
    expect(await applySettingsChange(b.client, { monthly_budget: 70 }, fast)).toEqual({ status: "unchanged" });
    expect(b.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("opens nothing when the schedule cannot be changed safely", async () => {
    const a = fakeGitHub({ noWorkflow: true });
    expect((await applySettingsChange(a.client, { gardening_hour: 3 }, fast)).status).toBe("refused");
    const b = fakeGitHub({ workflowText: "on:\n  workflow_dispatch:\n" });
    expect((await applySettingsChange(b.client, { gardening_hour: 3 }, fast)).status).toBe("refused");
    expect(b.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("says what to fix, in words, when the token cannot write", async () => {
    const { client } = fakeGitHub({ fail: { match: /POST .*git\/refs/, status: 403 } });
    const r = await applySettingsChange(client, { monthly_budget: 50 }, fast);
    expect(r).toMatchObject({ status: "failed", message: expect.stringMatching(/token cannot make this change/) });
  });
});
