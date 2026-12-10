import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waysOf, serverOf } from "../src/lib/ways.js";
import { trialSandbox, loadManifestAt } from "../src/commands/sandbox.js";
import { sandboxText } from "../src/commands/talk-limits.js";
import { validateWalkthroughReport, type WalkthroughReport } from "../src/commands/walkthrough.js";
import { startedPorts } from "../src/commands/boot-checks.js";
import { addToManifestFile } from "../src/commands/evidence-command.js";

const OWN = "test -f candidate.json";

function manifest(over: Record<string, unknown>): Record<string, unknown> {
  return {
    schema: "sandbox/1", tier: "renders", tier_reason: null,
    commands: { install: "true", build: OWN, run: null, test: OWN },
    app_url: null, env: [], services: [], egress: [], stubs: [], dropped: [],
    capabilities: { exercised: ["x"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
    frozen_at: "2026-11-20T00:00:00Z",
    ...over,
  };
}

function setup(m: Record<string, unknown>): { dir: string; path: string; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "bsf-ways-"));
  const path = join(dir, "candidate.json");
  writeFileSync(path, JSON.stringify(m));
  return { dir, path, out: join(dir, "trial.json") };
}

const cli = { name: "the command line", start: null, ready_when: "true", reach: "the tool command", tools: ["bash"], proof: "a log of one run, saved to run.log" };

describe("waysOf", () => {
  it("reads an address with no use as one web way", () => {
    const ways = waysOf({ app_url: "http://127.0.0.1:3000/", commands: { run: "npm start" } });
    expect(ways).toHaveLength(1);
    expect(ways[0]).toMatchObject({ start: "npm start", ready_when: null, reach: "http://127.0.0.1:3000/", tools: ["a browser"], proof: "a screenshot", address: "http://127.0.0.1:3000/", needsScreenshot: true });
  });
  it("reads no address and no use as no ways", () => {
    expect(waysOf({ app_url: null, commands: { run: null } })).toEqual([]);
  });
  it("uses the ways a record with use lists", () => {
    const ways = waysOf({ app_url: null, commands: { run: null }, use: { how_users_reach_it: "x", ways: [cli, { ...cli, name: "page", reach: "http://localhost:1/", proof: "a screenshot" }] } });
    expect(ways.map((w) => [w.address, w.needsScreenshot])).toEqual([[null, false], ["http://localhost:1/", true]]);
  });
  it("serverOf finds a way with an address and a start, and nothing for a product with no server", () => {
    expect(serverOf({ app_url: "http://a:1/", commands: { run: "go" } })).toEqual({ address: "http://a:1/", command: "go" });
    expect(serverOf({ app_url: null, commands: { run: null }, use: { how_users_reach_it: "x", ways: [cli] } })).toBeNull();
  });
});

describe("a record with use is valid", () => {
  it("accepts the new fields and rejects unknown ones inside a way", () => {
    const ok = setup(manifest({ use: { how_users_reach_it: "a command", ways: [cli] }, from_research: [{ finding: "f", status: "followed", why: "w" }], download_caches: [".cache/x"], coverage_report: { path: "c.info", format: "lcov", convert: "true" }, static_checks: [{ name: "lint", command: "true", sarif: "o.sarif", reader: "sarif", config: ["l.cfg"], ignores: { file: ".ignore" } }] }));
    expect(loadManifestAt(ok.path).kind).toBe("ok");
    const bad = setup(manifest({ use: { how_users_reach_it: "a command", ways: [{ ...cli, extra: 1 }] } }));
    expect(loadManifestAt(bad.path).kind).toBe("invalid");
  });
});

describe("the trial reads ways", () => {
  it("reaches the top level for a product with no server when one way is ready", async () => {
    const { dir, path, out } = setup(manifest({ use: { how_users_reach_it: "a command", ways: [cli] } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    expect(r.reached).toBe("renders");
    expect(r.ways).toEqual([expect.objectContaining({ name: "the command line", ready: true })]);
  });
  it("does not reach it when no way is ready", async () => {
    const down = { ...cli, ready_when: "exit 1" };
    const { dir, path, out } = setup(manifest({ use: { how_users_reach_it: "a command", ways: [down] } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 300, log: () => {} });
    expect(r.reached).toBe("build_and_test");
    expect(r.ways?.[0]?.ready).toBe(false);
  });
  it("reaches it when one of two ways is ready, and says which", async () => {
    const down = { ...cli, name: "the job", ready_when: "exit 1" };
    const { dir, path, out } = setup(manifest({ use: { how_users_reach_it: "two ways", ways: [down, cli] } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 300, log: () => {} });
    expect(r.reached).toBe("renders");
    expect(r.ways?.map((w) => w.ready)).toEqual([false, true]);
  });
  it("starts a way and waits for its ready command", async () => {
    const way = { ...cli, name: "the worker", start: "echo up > up.txt; sleep 30", ready_when: "test -f up.txt" };
    const { dir, path, out } = setup(manifest({ use: { how_users_reach_it: "a job", ways: [way] } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 5000, log: () => {} });
    expect(r.ways?.[0]?.ready).toBe(true);
    expect(r.reached).toBe("renders");
  });
  it("does not add ways to a record that has no use and no address", async () => {
    const { dir, path, out } = setup(manifest({}));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    expect(r.ways).toBeUndefined();
  });
});

describe("what a person is told about the sandbox", () => {
  it("does not say a browser, and does not say tests only, for a product used through its ways", () => {
    const text = sandboxText({ tier: "renders", use: { how_users_reach_it: "x", ways: [cli] } });
    expect(text).not.toMatch(/browser/);
    expect(text).toContain("the command line");
    const lower = sandboxText({ tier: "build_and_test", use: { how_users_reach_it: "x", ways: [cli] } });
    expect(lower).not.toMatch(/tests only/);
  });
  it("says an agent can use a web app the way its users do", () => {
    const text = sandboxText({ tier: "renders", app_url: "http://a:1/", commands: { run: "go" } });
    expect(text).toContain("an agent can use it the way its users do");
    expect(text).not.toMatch(/browser/);
  });
});

describe("the walkthrough with a product that has no screenshot", () => {
  function report(proof: unknown): WalkthroughReport {
    return {
      schema: "setup-walkthrough/1", verdict: "pass", summary: "ran it", console_errors: [], failed_requests: [],
      journeys: [{ name: "run the tool", signed_in: false, ok: true, steps_taken: ["ran it"], observed: "it printed the answer", screenshot: null, ...(proof === undefined ? {} : { proof }), error: null } as never],
    };
  }
  it("passes with one log file as proof when no way needs a screenshot", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
    writeFileSync(join(dir, "run.log"), "ok\n");
    const res = validateWalkthroughReport(report({ kind: "log", file: "run.log" }), dir, { screenshotRequired: false, hasAddress: false });
    expect(res.ok, res.errors.join("\n")).toBe(true);
  });
  it("still wants a screenshot for a web way", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
    writeFileSync(join(dir, "run.log"), "ok\n");
    const res = validateWalkthroughReport(report({ kind: "log", file: "run.log" }), dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join("\n")).toContain("screenshot");
  });
  it("fails with a plain sentence when no proof file exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
    const res = validateWalkthroughReport(report(undefined), dir, { screenshotRequired: false });
    expect(res.ok).toBe(false);
    expect(res.errors.join("\n")).toContain("no proof file");
  });
  it("refuses a proof kind the evidence record does not know", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
    const res = validateWalkthroughReport(report({ kind: "poem", file: "x" }), dir, { screenshotRequired: false });
    expect(res.errors.join("\n")).toContain("proof must be");
  });
  it("ignores the request log for a product with no address", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
    writeFileSync(join(dir, "run.log"), "ok\n");
    const bad = [{ method: "GET", path: "/x", status: 500, dest: null }];
    const res = validateWalkthroughReport(report({ kind: "log", file: "run.log" }), dir, { screenshotRequired: false, hasAddress: false, requests: bad });
    expect(res.ok, res.errors.join("\n")).toBe(true);
  });
});

describe("ports and evidence without a web address", () => {
  it("counts only services when there is no address", () => {
    expect([...startedPorts({ app_url: null, services: [{ name: "d", image: "i", port: 5432, why: "w" }], use: { how_users_reach_it: "x", ways: [cli] } })]).toEqual([5432]);
  });
  it("counts the address of a way", () => {
    expect([...startedPorts({ app_url: null, services: [], use: { how_users_reach_it: "x", ways: [{ ...cli, reach: "http://127.0.0.1:4100/" }] } })]).toEqual([4100]);
  });
  it("records evidence with no route and no viewport", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-ev-"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.log"), "ok\n");
    const r = addToManifestFile(dir, { role: "verifier", kind: "log", file: "run.log", observed: "holds", line: "The tool printed the answer." });
    expect(r.ok).toBe(true);
  });
});

describe("a way with an address and no start", () => {
  it("is refused, because the trial starts a way only from its own start", async () => {
    const { waysWithoutStart } = await import("../src/commands/boot-checks.js");
    const base = { services: [], commands: { run: "npm start" }, app_url: "http://127.0.0.1:3000" };
    const way = (start: string | null) => ({ name: "the web page", start, ready_when: null, reach: "http://127.0.0.1:3000", tools: ["a browser"], proof: "a screenshot" });
    const m = (start: string | null) => ({ ...base, use: { how_users_reach_it: "a browser", ways: [way(start)] } }) as never;
    expect(waysWithoutStart(m(""))).toHaveLength(1);
    expect(waysWithoutStart(m(null))[0]).toContain("use.ways[].start");
    expect(waysWithoutStart(m("npm start"))).toEqual([]);
    expect(waysWithoutStart({ ...base, services: [{ port: 3000 }], use: { how_users_reach_it: "x", ways: [way(null)] } } as never)).toEqual([]);
  });
});
