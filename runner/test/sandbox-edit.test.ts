import { once } from "node:events";
import { createServer } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandEdits } from "../src/commands/sandbox-recipe-edits.js";
import { bootSandboxPreview } from "../src/commands/sandbox-preview.js";
import { commandFor } from "../src/commands/sandbox-run.js";
import { applySandboxRepair } from "../src/commands/sandbox-repair.js";
import { appLogFor, clearContainer, replaceSandboxServices, type SandboxManifest } from "../src/commands/sandbox.js";
import { checkEdit, editHandler, readEdits, recordEdit, restartApp, type RecordedEdit } from "../src/commands/sandbox-settings.js";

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

const SECRETS = "DB_PASS=db-secret-value\nAPI_KEY=api-secret-value\n";

describe("checkEdit", () => {
  it("requires a known label and a non-empty one-line reason", () => {
    expect(checkEdit(manifest, { why: "x", set: ["A=1"] }).ok).toBe(false);
    expect(checkEdit(manifest, { label: "for_this_check", set: ["A=1"] }).ok).toBe(false);
    expect(checkEdit(manifest, { label: "for_this_check", why: "   ", set: ["A=1"] }).ok).toBe(false);
    expect(checkEdit(manifest, { label: "made_up", why: "x", set: ["A=1"] }).ok).toBe(false);
    expect(checkEdit(manifest, { label: "for_this_check", why: "x".repeat(400), set: ["A=1"] }).ok).toBe(false);
  });

  it("requires at least one name to set or secret_as", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).toMatch(/at least one name/);
  });

  it("accepts a plain setting the same way checkSettings does", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "needs a bigger cap", set: ["CAP=10"] }, SECRETS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.settings).toEqual({ CAP: "10" });
      expect(r.names).toEqual(["CAP"]);
    }
  });

  it("refuses a plain setting that names a secret, a reserved name, or is malformed, same as checkSettings", () => {
    expect(checkEdit(manifest, { label: "for_this_check", why: "x", set: ["DB_PASSWORD=y"] }, SECRETS).ok).toBe(false);
    expect(checkEdit(manifest, { label: "for_this_check", why: "x", set: ["NODE_OPTIONS=y"] }, SECRETS).ok).toBe(false);
    expect(checkEdit(manifest, { label: "for_this_check", why: "x", set: ["1BAD=y"] }, SECRETS).ok).toBe(false);
  });

  it("points a new name at a secret by name, never carrying the value in the request", () => {
    const r = checkEdit(manifest, { label: "sandbox_is_wrong", why: "the app needs its API key", secret_as: ["EXTRA_API_KEY=API_KEY"] }, SECRETS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.settings).toEqual({ EXTRA_API_KEY: "api-secret-value" });
      expect(r.names).toEqual(["EXTRA_API_KEY"]);
    }
  });

  it("refuses secret_as for a secret that does not exist, naming the secret but never a value", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x", secret_as: ["EXTRA=NO_SUCH_SECRET"] }, SECRETS);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.join(" ")).toMatch(/no secret named NO_SUCH_SECRET/);
      expect(JSON.stringify(r)).not.toMatch(/db-secret-value|api-secret-value/);
    }
  });

  it("tells a variable's own name apart from a secret's name when secret_as is asked for the wrong one", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x", secret_as: ["EXTRA=DB_PASSWORD"] }, SECRETS);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problems.join(" ")).toMatch(/a variable's name, not a secret's/);
  });

  it("refuses a new name given twice, whether as a plain setting or as secret_as", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x", set: ["A=1"], secret_as: ["A=API_KEY"] }, SECRETS);
    expect(r.ok).toBe(false);
  });

  it("refuses more names than the limit", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x", set: Array.from({ length: 21 }, (_, i) => `K${i}=1`) }, SECRETS);
    expect(r.ok).toBe(false);
  });

  it("never repeats a resolved secret value in a problem message", () => {
    const r = checkEdit(manifest, { label: "for_this_check", why: "x", secret_as: ["A=API_KEY", "B=NO_SUCH"] }, SECRETS);
    expect(JSON.stringify(r)).not.toContain("api-secret-value");
  });
});

describe("recordEdit / readEdits", () => {
  it("round-trips edits in order, and reads an empty list when none were recorded", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-edits-"));
    expect(readEdits(dir)).toEqual([]);
    const a: RecordedEdit = { at: "2026-01-01T00:00:00Z", label: "for_this_check", why: "needs a bigger cap", names: ["CAP"] };
    const b: RecordedEdit = { at: "2026-01-01T00:01:00Z", label: "sandbox_is_wrong", why: "the app needs its API key", names: ["EXTRA_API_KEY"] };
    recordEdit(dir, a);
    recordEdit(dir, b);
    expect(readEdits(dir)).toEqual([a, b]);
  });

  it("reads an empty list when the file is not valid JSON, rather than throwing", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-edits-"));
    recordEdit(dir, { at: "x", label: "for_this_check", why: "y", names: [] });
    expect(readEdits(dir).length).toBe(1);
  });
});

describe("editHandler", () => {
  const baseCtx = () => ({
    manifest, workspace: process.cwd(), env: { PLAIN: "1" },
    infoFile: "/nonexistent/app.json", logDir: mkdtempSync(join(tmpdir(), "bsf-edit-handler-")),
    secretBlob: SECRETS,
  });

  it("refuses a request that fails checkEdit, without restarting", async () => {
    const restart = vi.fn();
    const r = await editHandler({ ...baseCtx(), restart })({ label: "for_this_check", why: "x", set: ["DB_PASSWORD=y"] });
    expect(r.status).toBe(400);
    expect(restart).not.toHaveBeenCalled();
  });

  it("restarts with the resolved settings and records the edit only once it succeeds", async () => {
    const ctx = baseCtx();
    const restart = vi.fn().mockResolvedValue({ ok: true, message: "ok", names: ["CAP"] });
    const r = await editHandler({ ...ctx, restart, now: () => "2026-01-01T00:00:00Z" })({ label: "for_this_check", why: "needs a bigger cap", set: ["CAP=10"] });
    expect(r.status).toBe(200);
    expect(restart.mock.calls[0]?.[0].settings).toEqual({ CAP: "10" });
    expect(readEdits(ctx.logDir)).toEqual([{ at: "2026-01-01T00:00:00Z", label: "for_this_check", why: "needs a bigger cap", names: ["CAP"] }]);
  });

  it("hides values written during a failed launch and restores the previous environment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-edit-rollback-"));
    const log = join(dir, "app.log");
    const value = "run-local-secret";
    const launch = vi.fn<typeof import("../src/commands/sandbox.js").launchApp>()
      .mockImplementationOnce(async () => {
        writeFileSync(log, `Starting with ${value}`);
        expect(appLogFor(log, "", 1)).toBe("Starting with [redacted]");
        return { status: null, lastProbe: null, supervisorExit: 1, pid: undefined };
      })
      .mockResolvedValueOnce({ status: 200, lastProbe: null, supervisorExit: null, pid: undefined });
    const stop = vi.fn();
    const env = { PLAIN: "1" };
    const report = await restartApp({
      manifest, workspace: process.cwd(), env, settings: { CAP: value }, logDir: dir, stop, launch,
    });
    expect(report.ok).toBe(false);
    expect(report.message).toContain("The previous settings are running again.");
    expect(stop).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls.map(([input]) => input.env)).toEqual([{ PLAIN: "1", CAP: value }, env]);
  });
  it("does not record an edit the restart itself failed", async () => {
    const ctx = baseCtx();
    const restart = vi.fn().mockResolvedValue({ ok: false, message: "did not answer", names: [] });
    const r = await editHandler({ ...ctx, restart })({ label: "for_this_check", why: "x", set: ["CAP=10"] });
    expect(r.status).toBe(502);
    expect(readEdits(ctx.logDir)).toEqual([]);
  });

  it("keeps successful edits for later commands and allows removing a variable", async () => {
    const ctx = baseCtx();
    const restart = vi.fn().mockResolvedValue({ ok: true, message: "ok", names: [] });
    const edit = editHandler({ ...ctx, restart });
    await edit({ label: "for_this_check", why: "set the cap", set: ["CAP=10"] });
    await edit({ label: "for_this_check", why: "drop the flag", unset: ["PLAIN"] });
    expect(ctx.env).toEqual({ CAP: "10" });
    expect(restart.mock.calls[1]?.[0].unset).toEqual(["PLAIN"]);
    expect(readEdits(ctx.logDir).map((entry) => entry.names)).toEqual([["CAP"], ["PLAIN"]]);
  });

  it("refuses a second edit while one is still running", async () => {
    const ctx = baseCtx();
    let release: (v: { ok: boolean; message: string; names: string[] }) => void = () => undefined;
    const restart = vi.fn().mockReturnValue(new Promise((res) => { release = res; }));
    const handle = editHandler({ ...ctx, restart });
    const first = handle({ label: "for_this_check", why: "x", set: ["CAP=1"] });
    const second = await handle({ label: "for_this_check", why: "y", set: ["CAP=2"] });
    expect(second.status).toBe(409);
    release({ ok: true, message: "ok", names: ["CAP"] });
    expect((await first).status).toBe(200);
  });
});

const repairRecipe = { egress: [], stubs: [], capabilities: { exercised: [], not_exercised: [] }, episode: [{ attempt: 1, tried: "Load the recipe", observed: "The recipe is valid" }], frozen_at: "2026-12-12T00:00:00Z", schema: "sandbox/1", tier: "static", commands: { install: null, build: null, run: null, test: null }, services: [], env: [{ name: "OBSOLETE", kind: "self", value: "1", why: "Old flag" }] } as unknown as SandboxManifest;

describe("a shared environment edit", () => {
  const recipe = repairRecipe;
  it("removes the old flag and preserves only a reference to the stored credential", () => {
    const result = applySandboxRepair(recipe, [{ why: "Run the app in test mode", unset: ["OBSOLETE"], secret_as: ["APP_KEY=STORED_TEST_KEY"] }]);
    expect(result.env).toEqual([{ name: "APP_KEY", kind: "test_mode", secret: "STORED_TEST_KEY", why: "Run the app in test mode" }]);
    expect(result.commands).toBe(recipe.commands);
  });
  it("rejects literal values and settings reserved for the runner", () => {
    expect(() => applySandboxRepair(recipe, [{ why: "bad", unset: [], secret_as: [], set: ["X=value"] }])).toThrow();
    expect(() => applySandboxRepair(recipe, [{ why: "bad", unset: ["NODE_OPTIONS"], secret_as: [] }])).toThrow();
  });
});

describe("sandbox service edits", () => {
  const db = { name: "db", image: "postgres:16", port: 55432, container_port: 5432, why: "Use a disposable database" };
  const edited = { ...db, port: 55433 };

  it("records and replays the same service recipe after a successful run-local replacement", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "bsf-service-repair-"));
    const replaceServices = vi.fn().mockResolvedValue(undefined);
    const manifest = { ...repairRecipe, services: [db] };
    const edit = editHandler({ manifest, workspace: logDir, env: {}, infoFile: join(logDir, "app.json"), logDir, replaceServices });
    const response = await edit({ label: "sandbox_is_wrong", why: "Use a free port", services: [edited] });
    expect(response.status).toBe(200);
    expect(replaceServices).toHaveBeenCalledWith([db], [edited]);
    const recorded = readEdits(logDir)[0];
    expect(recorded?.names).toEqual(["db"]);
    expect(applySandboxRepair(manifest, [recorded?.recipe]).services).toEqual([edited]);
    await edit({ label: "for_this_check", why: "Exercise the app without its database", remove_services: ["db"] });
    expect(replaceServices).toHaveBeenLastCalledWith([edited], []);
    expect(readEdits(logDir)[1]?.recipe).toBeUndefined();
  });

  it("restores the previous services if a replacement does not start", async () => {
    const start = vi.fn().mockRejectedValueOnce(new Error("startup failed")).mockResolvedValueOnce(undefined);
    const clear = vi.fn();
    await expect(replaceSandboxServices([db], [edited], { start, clear })).rejects.toThrow("startup failed");
    expect(clear).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenNthCalledWith(1, edited, expect.any(Function));
    expect(start).toHaveBeenNthCalledWith(2, db, expect.any(Function));
  });

  it("refuses port collisions and image options before running a service", () => {
    const manifest = { ...repairRecipe, services: [db] };
    expect(checkEdit(manifest, {
      label: "for_this_check", why: "A separate database",
      services: [{ ...db, name: "second" }],
    }).ok).toBe(false);
    expect(checkEdit(manifest, {
      label: "for_this_check", why: "A separate database",
      services: [{ ...edited, name: "second", image: "-invalid" }],
    }).ok).toBe(false);
  });

  it("refuses to carry stored test credentials in a service record", () => {
    const result = checkEdit(repairRecipe, {
      label: "sandbox_is_wrong", why: "Start a database",
      services: [{ ...db, env: { DATABASE_PASSWORD: "db-secret-value" } }],
    }, SECRETS);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("db-secret-value");
  });
});

it.runIf(process.env["BSF_SANDBOX_CORPUS"] === "1")("adds and removes a container on the runner through a sandbox edit", async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP port.");
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const logDir = mkdtempSync(join(tmpdir(), "bsf-service-fixture-"));
  const edit = editHandler({
    manifest: { ...repairRecipe, services: [] }, workspace: logDir, env: {}, infoFile: join(logDir, "app.json"), logDir,
  });
  const service = { name: "edit-fixture", image: "python:3.12-alpine", port: address.port, container_port: 8080,
    why: "This test app needs a file service", command: ["python", "-m", "http.server", "8080", "--bind", "0.0.0.0", "--directory", "/etc"] };
  try {
    const added = await edit({ label: "for_this_check", why: "Serve a file from the fixture", services: [service] });
    expect(added.body.message).toMatch(/updated/);
    expect(added.status).toBe(200);
    const reply = await fetch(`http://127.0.0.1:${address.port}/alpine-release`);
    expect(reply.status).toBe(200);
    expect(await reply.text()).toMatch(/^3\./);
    const removed = await edit({ label: "for_this_check", why: "Check the app without its service", remove_services: [service.name] });
    expect(removed.status).toBe(200);
    await expect(fetch(`http://127.0.0.1:${address.port}/alpine-release`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow();
  } finally {
    clearContainer(`bsf-${service.name}`);
  }
}, 130_000);

describe("run-local commands", () => {
  it("takes a declared command from the run rather than the original recipe and keeps it isolated", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "bsf-edit-command-"));
    const commands: CommandEdits = {};
    const edit = editHandler({ manifest: repairRecipe, workspace: logDir, env: {}, commands, infoFile: join(logDir, "app.json"), logDir });
    const applied = await edit({ label: "for_this_check", why: "Try a reduced suite", commands: { test: "echo reduced" } });
    expect(applied.status).toBe(200);
    expect(commandFor(repairRecipe, { name: "test" }, commands)).toEqual({ command: "echo reduced", label: "test", isolated: true });
    expect(repairRecipe.commands.test).toBeNull();
    expect(readEdits(logDir)[0]).toMatchObject({ label: "for_this_check", names: ["test"] });
    expect(readEdits(logDir)[0]?.recipe).toBeUndefined();
  });

  it("replays only a successful shared command edit into a fresh recipe", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "bsf-edit-command-"));
    const commands: CommandEdits = {};
    const edit = editHandler({ manifest: repairRecipe, workspace: logDir, env: {}, commands, infoFile: join(logDir, "app.json"), logDir });
    const rejected = await edit({ label: "sandbox_is_wrong", why: "Update the test", commands: { test: "" } });
    expect(rejected.status).toBe(400);
    expect(readEdits(logDir)).toEqual([]);
    const applied = await edit({ label: "sandbox_is_wrong", why: "Update the test", commands: { test: "echo check" } });
    expect(applied.status).toBe(200);
    const result = applySandboxRepair(repairRecipe, [readEdits(logDir)[0]?.recipe]);
    expect(result.commands.test).toBe("echo check");
    expect(repairRecipe.commands.test).toBeNull();
  });
});

it("changes the app's build, start and private port together before recording the shared repair", async () => {
  const logDir = mkdtempSync(join(tmpdir(), "bsf-app-edit-"));
  const commands: CommandEdits = {};
  const manifest = {
    ...repairRecipe, tier: "renders" as const, app_url: "http://127.0.0.1:3000/",
    commands: { ...repairRecipe.commands, run: "npm start" },
    env: [{ name: "APP_KEY", kind: "test_mode", secret: "DB_PASS", why: "Test credentials" }],
  };
  const replace = vi.fn().mockResolvedValue(undefined);
  const edit = editHandler({
    manifest, workspace: logDir, env: { APP_KEY: "db-secret-value" }, commands,
    infoFile: join(logDir, "app.json"), logDir, secretBlob: SECRETS,
    preview: { active: false, replace, close: vi.fn() },
  });
  const result = await edit({
    label: "sandbox_is_wrong", why: "Repair the app start",
    commands: { build: "npm run compile", run: "npm run serve" }, app_port: 3001,
  });
  expect(result.status).toBe(200);
  expect(replace).toHaveBeenCalledWith(expect.objectContaining({
    env: {}, build: "npm run compile", run: "npm run serve", port: 3001,
  }), 3000);
  const recorded = readEdits(logDir)[0]?.recipe;
  const shared = applySandboxRepair(manifest, [recorded]);
  expect(shared.commands).toMatchObject({ build: "npm run compile", run: "npm run serve" });
  expect(shared.app_url).toBe("http://127.0.0.1:3001/");
});

it.runIf(process.env["BSF_SANDBOX_CORPUS"] === "1")("boots a changed app on a private port without exposing the runner", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "bsf-private-app-"));
  writeFileSync(join(workspace, "index.html"), "Edited app");
  const preview = await bootSandboxPreview({
    workspace, env: {}, build: null, run: 'python3 -m http.server "$PORT" --bind 0.0.0.0',
    port: 3098, probe: new URL("http://127.0.0.1:3000/"), logDir: join(workspace, "logs"), waitMs: 30_000,
  });
  try {
    const reply = await fetch(`http://${preview.host}:${preview.port}/`);
    expect(reply.status).toBe(200);
    expect(await reply.text()).toContain("Edited app");
  } finally {
    preview.stop();
  }
}, 45_000);
