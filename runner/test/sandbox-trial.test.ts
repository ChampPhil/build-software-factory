import { describe, it, expect } from "vitest";
import { existsSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trialSandbox, reachedTier, trialMet } from "../src/commands/sandbox.js";

/** A command that passes only where the repo is: the trial's control runs it in an empty directory. */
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
  const dir = mkdtempSync(join(tmpdir(), "bsf-trial-"));
  const path = join(dir, "candidate.json");
  writeFileSync(path, JSON.stringify(m));
  return { dir, path, out: join(dir, "trial.json") };
}

const SERVER = `node -e "require('http').createServer((q,r)=>r.end(process.env.GREETING||'none')).listen(43117)"`;

describe("a trial measures the tier; it does not take the manifest's word", () => {
  it("does not count commands that pass with no code under them: a guarded no-op is static", async () => {
    const guarded = "if [ -f go.mod ]; then go test ./...; else echo 'no go.mod yet'; fi";
    const { dir, path, out } = setup(manifest({ tier: "build_and_test", commands: { install: null, build: guarded, run: null, test: guarded } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    expect(r.reached).toBe("static");
    expect(r.steps.find((s) => s.step === "control")?.tail).toContain("also pass in an empty directory");
  });

  it("reaches renders when the app answers and a screenshot is taken", async () => {
    const { dir, path, out } = setup(
      manifest({
        commands: { install: "true", build: OWN, run: SERVER, test: OWN },
        app_url: "http://127.0.0.1:43117/",
        env: [{ name: "GREETING", kind: "self", value: "hello", why: "w" }],
      }),
    );
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, screenshot: () => true, log: () => {} });
    expect(r.reached).toBe("renders");
    expect(r.app_status).toBe(200);
    expect(JSON.parse(readFileSync(out, "utf8")).reached).toBe("renders");
  });

  it("does not start the app when the recipe is not ready, so a skipped install is not a run miss", async () => {
    const port = 44903;
    const ran = "ran-without-install.txt";
    const server = `node -e "require('fs').writeFileSync('${ran}','yes');require('http').createServer((q,r)=>{r.writeHead(200);r.end('ok')}).listen(${port},'127.0.0.1')"`;
    const { dir, path, out } = setup(
      manifest({
        commands: { install: "true", build: OWN, run: server, test: "echo skip" },
        app_url: `http://127.0.0.1:${port}/`,
      }),
    );
    writeFileSync(join(dir, "app.ts"), 'process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY_FOR_ISSUING_MARKETING_CARDS;\n');
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 3000, screenshot: () => true, log: () => {} });
    expect(r.steps.find((s) => s.step === "install")?.ok).toBe(false);
    expect(r.steps.find((s) => s.step === "install")?.tail).toMatch(/does not set them at build/);
    expect(r.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(r.summary).not.toMatch(/the app did not answer|not proven:/);
  });

  it("does not start the app when install failed, so a docker miss is not a next-start miss", async () => {
    const port = 44904;
    const ran = "ran-after-failed-install.txt";
    const server = `node -e "require('fs').writeFileSync('${ran}','yes');require('http').createServer((q,r)=>{r.writeHead(200);r.end('ok')}).listen(${port},'127.0.0.1')"`;
    const { dir, path, out } = setup(
      manifest({
        commands: { install: "echo install-miss; exit 1", build: OWN, run: server, test: OWN },
        app_url: `http://127.0.0.1:${port}/`,
      }),
    );
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 3000, screenshot: () => true, log: () => {} });
    expect(r.steps.find((s) => s.step === "install")?.ok).toBe(false);
    expect(r.steps.find((s) => s.step === "run")).toBeUndefined();
    expect(existsSync(join(dir, ran))).toBe(false);
    expect(r.summary).toContain("install failed");
    expect(r.summary).not.toMatch(/the app did not answer|not proven:/);
  });

  it("starts the app when a test already failed, and names both", async () => {
    const port = 44901;
    const server = `node -e "require('http').createServer((q,r)=>{r.writeHead(200);r.end('ok')}).listen(${port},'127.0.0.1')"`;
    const { dir, path, out } = setup(
      manifest({
        commands: { install: "true", build: OWN, run: server, test: "echo boom; exit 1" },
        app_url: `http://127.0.0.1:${port}/`,
      }),
    );
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 8000, screenshot: () => true, log: () => {} });
    expect(r.steps.find((s) => s.step === "test")?.ok).toBe(false);
    expect(r.steps.find((s) => s.step === "run")?.ok).toBe(true);
    expect(r.steps.findIndex((s) => s.step === "run")).toBeLessThan(r.steps.findIndex((s) => s.step === "test"));
    expect(r.app_status).toBe(200);
    expect(r.reached).toBe("renders");
    expect(trialMet(r)).toBe(false);
    expect(r.summary).toContain("test failed");
    expect(r.summary).toContain("answered 200");
  });

  it("counts an HTTP 500 as the process answering, and does not call that renders", async () => {
    const port = 44902;
    const server = `node -e "require('http').createServer((q,r)=>{r.writeHead(500);r.end('x')}).listen(${port},'127.0.0.1')"`;
    const { dir, path, out } = setup(
      manifest({
        commands: { install: "true", build: OWN, run: server, test: OWN },
        app_url: `http://localhost:${port}/`,
      }),
    );
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 8000, screenshot: () => true, log: () => {} });
    expect(r.steps.find((s) => s.step === "run")?.ok).toBe(true);
    expect(r.app_status).toBe(500);
    expect(r.reached).toBe("build_and_test");
    expect(r.summary).toContain("answered 500");
  });

  it("falls to static when the tests fail, and says which step", async () => {
    const { dir, path, out } = setup(manifest({ commands: { install: "true", build: "true", run: null, test: "echo boom; exit 1" } }));
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    expect(r.reached).toBe("static");
    expect(r.summary).toContain("test failed");
    expect(r.steps.find((s) => s.step === "test")?.tail).toContain("boom");
  });

  it("is build_and_test when the app never answers, and says the claim was not met", async () => {
    const { dir, path, out } = setup(
      manifest({ commands: { install: "true", build: OWN, run: "sleep 30", test: OWN }, app_url: "http://127.0.0.1:43118/" }),
    );
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, appWaitMs: 3000, screenshot: () => true, log: () => {} });
    expect(r.reached).toBe("build_and_test");
    expect(r.summary).toContain("run failed");
  });

  it("only gives the app the manifest's variables", async () => {
    process.env["HOST_ONLY"] = "leak";
    const { dir, path, out } = setup(manifest({ commands: { install: "env > seen.txt", build: null, run: null, test: null } }));
    await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    delete process.env["HOST_ONLY"];
    expect(readFileSync(join(dir, "seen.txt"), "utf8")).not.toContain("HOST_ONLY");
  });

  it("reports an invalid candidate rather than throwing, so the agent can read why", async () => {
    const { dir, path, out } = setup({ schema: "sandbox/1" });
    const r = await trialSandbox({ manifestPath: path, workspace: dir, out, log: () => {} });
    expect(r.reached).toBe("static");
    expect(r.summary).toContain("invalid");
  });
});

describe("reachedTier", () => {
  const ok = (step: "install" | "build" | "test", command: string | null = "x") => ({ step, command, ok: true, exit: 0, seconds: 0, tail: "" });
  it("needs something to have run before it claims build_and_test", () => {
    expect(reachedTier([ok("install", null), ok("build", null), ok("test", null)], false, false)).toBe("static");
    expect(reachedTier([ok("build")], false, false)).toBe("build_and_test");
  });
  it("needs both the app answering and a screenshot for renders", () => {
    expect(reachedTier([ok("build")], true, false)).toBe("build_and_test");
    expect(reachedTier([ok("build")], true, true)).toBe("renders");
  });
  it("does not treat a red suite as proof the process never started", () => {
    const failed = { step: "test" as const, command: "x", ok: false, exit: 1, seconds: 0, tail: "" };
    expect(reachedTier([ok("build"), failed], true, true)).toBe("renders");
    expect(reachedTier([ok("build"), failed], false, false)).toBe("static");
  });
});

describe("freezing", () => {
  it("takes the best measured round, at the tier it reached rather than the one claimed", async () => {
    const a = setup(manifest({ commands: { install: "true", build: "true", run: null, test: "exit 1" } }));
    await trialSandbox({ manifestPath: a.path, workspace: a.dir, out: a.out, log: () => {} });
    const b = setup(manifest({ commands: { install: "true", build: OWN, run: null, test: OWN } }));
    await trialSandbox({ manifestPath: b.path, workspace: b.dir, out: b.out, log: () => {} });
    const { freezeManifest } = await import("../src/commands/sandbox.js");
    const { manifest: m, chosen } = freezeManifest(
      [{ candidate: a.path, trial: a.out }, { candidate: b.path, trial: b.out }],
      "2026-11-20T12:00:00Z",
    );
    expect(chosen).toBe(1);
    // Claimed renders, but nothing started, so it lands as build_and_test.
    expect(m["tier"]).toBe("build_and_test");
    expect(String(m["tier_reason"])).toContain("measured");
    // Every trial is on the record, including the one that failed.
    const episode = m["episode"] as { observed: string }[];
    expect(episode.map((e) => e.observed).join(" ")).toContain("test failed");
  });
});
