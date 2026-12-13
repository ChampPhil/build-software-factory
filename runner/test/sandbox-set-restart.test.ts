import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { SandboxManifest } from "../src/commands/sandbox.js";
import { checkSettings, controlHandler, restartApp, serveControl, type RestartReport } from "../src/commands/sandbox-settings.js";

const manifest = {
  tier: 2,
  services: [],
  env: [
    { name: "PLAIN", value: "1" },
    { name: "DB_PASSWORD", secret: "DB_PASS" },
    { name: "STRIPE_KEY", kind: "test_mode", value: "x" },
  ],
  commands: { install: null, build: "npm run build", run: "npm start", test: null },
  app_url: "http://127.0.0.1:3000/",
} as unknown as SandboxManifest;

describe("checkSettings", () => {
  it("rejects production key formats without echoing the proposed value", () => {
    const proposed = "sk_live_example-format-only";
    const checked = checkSettings(manifest, [`PAYMENT_KEY=${proposed}`]);
    expect(checked.ok).toBe(false);
    expect(JSON.stringify(checked)).toContain("PAYMENT_KEY");
    expect(JSON.stringify(checked)).not.toContain(proposed);
  });

  it("accepts plain KEY=VALUE pairs, values with = kept whole", () => {
    expect(checkSettings(manifest, ["CAP=1", "URL=a=b"])).toEqual({ ok: true, settings: { CAP: "1", URL: "a=b" } });
  });
  it("refuses a secret by its name in the manifest, in the blob, and a test_mode name", () => {
    for (const k of ["DB_PASSWORD", "DB_PASS", "STRIPE_KEY", "FROM_BLOB"]) {
      const r = checkSettings(manifest, [`${k}=hunter2hunter2`], "FROM_BLOB=zzzzzzzz");
      expect(r.ok).toBe(false);
    }
  });
  it("refuses the factory's and the runner's names and loader switches", () => {
    for (const k of ["FACTORY_SANDBOX_ENV", "GITHUB_TOKEN", "GH_TOKEN", "RUNNER_TEMP", "PATH", "NODE_OPTIONS", "LD_PRELOAD"]) {
      expect(checkSettings(manifest, [`${k}=x`]).ok).toBe(false);
    }
  });
  it("never repeats a value in a message", () => {
    const r = checkSettings(manifest, ["DB_PASSWORD=very-secret-value", "BAD KEY=very-secret-value", "NOEQUALS"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).not.toContain("very-secret-value");
  });
  it("refuses a malformed pair, a duplicate, a line break and too many", () => {
    expect(checkSettings(manifest, ["1BAD=x"]).ok).toBe(false);
    expect(checkSettings(manifest, ["A=1", "A=2"]).ok).toBe(false);
    expect(checkSettings(manifest, ["A=1\nB=2"]).ok).toBe(false);
    expect(checkSettings(manifest, Array.from({ length: 21 }, (_, i) => `K${i}=1`)).ok).toBe(false);
    expect(checkSettings(manifest, [5]).ok).toBe(false);
  });
});

describe("restartApp", () => {
  it("stops the app, starts it with the extra settings over the environment, and reports names only", async () => {
    const stop = vi.fn();
    const launch = vi.fn().mockResolvedValue({ status: 200, lastProbe: null, supervisorExit: null, pid: 1 });
    const r = await restartApp({
      manifest, workspace: process.cwd(), env: { PLAIN: "1", CAP: "10" }, settings: { CAP: "1" }, launch, stop,
    });
    expect(stop).toHaveBeenCalledOnce();
    expect(launch.mock.calls[0]?.[0].env).toEqual({ PLAIN: "1", CAP: "1" });
    expect(launch.mock.calls[0]?.[0].first).toBeNull();
    expect(r.ok).toBe(true);
    expect(r.names).toEqual(["CAP"]);
    expect(r.message).toContain("CAP");
    expect(JSON.stringify(r)).not.toMatch(/CAP[=:]\s*"?1/);
  });
  it("says so when the app does not answer", async () => {
    const launch = vi.fn().mockResolvedValue({ status: null, lastProbe: null, supervisorExit: 3, pid: 1 });
    const r = await restartApp({ manifest, workspace: process.cwd(), env: {}, settings: { CAP: "1" }, launch, stop: () => undefined });
    expect(r.ok).toBe(false);
  });
  it("has nothing to restart when the sandbox runs no app", async () => {
    const none = { ...manifest, commands: { ...manifest.commands, run: null } } as SandboxManifest;
    const launch = vi.fn();
    const r = await restartApp({ manifest: none, workspace: process.cwd(), env: {}, settings: {}, launch, stop: () => undefined });
    expect(r.ok).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  });
  it("refuses a secret's name even when called directly", async () => {
    const launch = vi.fn();
    const r = await restartApp({ manifest, workspace: process.cwd(), env: {}, settings: { DB_PASSWORD: "x" }, launch, stop: () => undefined });
    expect(r.ok).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  });
});

describe("controlHandler", () => {
  const ctx = { manifest, workspace: process.cwd(), env: { PLAIN: "1" }, infoFile: "/nonexistent/app.json" };
  it("refuses a request that is not {set: []}", async () => {
    expect((await controlHandler(ctx)(null)).status).toBe(400);
    expect((await controlHandler(ctx)({ set: "A=1" })).status).toBe(400);
  });
  it("refuses a secret's name with 400 and does not restart", async () => {
    const restart = vi.fn();
    const r = await controlHandler({ ...ctx, restart })({ set: ["DB_PASSWORD=x"] });
    expect(r.status).toBe(400);
    expect(restart).not.toHaveBeenCalled();
  });
  it("restarts with the checked settings and refuses a second restart at the same time", async () => {
    let release: (v: { ok: boolean; message: string; names: string[] }) => void = () => undefined;
    const restart = vi.fn().mockReturnValue(new Promise((res) => { release = res; }));
    const handle = controlHandler({ ...ctx, restart });
    const first = handle({ set: ["CAP=1"] });
    const second = await handle({ set: ["CAP=2"] });
    expect(second.status).toBe(409);
    release({ ok: true, message: "ok", names: ["CAP"] });
    expect((await first).status).toBe(200);
    expect(restart.mock.calls[0]?.[0].settings).toEqual({ CAP: "1" });
  });
});

describe("sandbox control server", () => {
  it("waits for a recipe edit before running a verification command", async () => {
    let finishEdit!: (response: { status: number; body: RestartReport }) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const editReply = new Promise<{ status: number; body: RestartReport }>((resolve) => { finishEdit = resolve; });
    const ok = { status: 200, body: { ok: true, message: "Started", names: [] } };
    const token = "bf".repeat(32);
    const server = serveControl(0, token, async () => ok, async () => ({
      status: 200, body: { ok: true, exitCode: 0, message: "Checked", output: "" },
    }), undefined, async () => {
      markStarted();
      return await editReply;
    });
    await once(server, "listening");
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("The sandbox control server did not open a TCP port.");
      const post = (path: string, key = token) => fetch(`http://127.0.0.1:${address.port}/${path}`, {
        method: "POST", body: "{}", headers: { authorization: `Bearer ${key}` },
      });
      for (const endpoint of ["edit", "restart", "run", "app-log"]) {
        const denied = await post(endpoint, "00".repeat(32));
        expect(denied.status).toBe(401);
        await denied.json();
      }
      const editing = post("edit");
      await started;
      const rejected = await post("run");
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ ok: false, exitCode: null, output: "" });
      finishEdit(ok);
      expect((await editing).status).toBe(200);
      expect((await post("run")).status).toBe(200);
    } finally {
      finishEdit(ok);
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error === undefined ? resolve() : reject(error)));
    }
  });
});
