import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandFor, runManifestCommand } from "../src/commands/sandbox-run.js";
import { runHandler } from "../src/commands/sandbox-settings.js";
import type { SandboxManifest } from "../src/commands/sandbox.js";

const manifest = (over: Partial<SandboxManifest["commands"]> = {}): SandboxManifest =>
  ({
    schema: "sandbox/1",
    tier: "build_and_test",
    commands: { install: null, build: null, run: null, test: 'echo "token is $API_TOKEN"; echo ok', coverage: null, ...over },
    static_checks: [{ name: "lint", command: "echo linted", sarif: "out.sarif" }],
    app_url: null,
    env: [{ name: "API_TOKEN", kind: "test_mode", secret: "API_TOKEN_SECRET", why: "test" }],
    services: [],
    egress: [],
  }) as unknown as SandboxManifest;

describe("running the manifest's commands on the runner", () => {
  it("looks up declared commands and isolates free commands", () => {
    const m = manifest();
    expect(commandFor(m, { name: "test" })).toMatchObject({ label: "test" });
    expect(commandFor(m, { name: "check", check: "lint" })).toMatchObject({ command: "echo linted" });
    expect(commandFor(m, { name: "coverage" })).toHaveProperty("problem");
    expect(commandFor(m, { name: "check", check: "nope" })).toHaveProperty("problem");
    expect(commandFor(m, { name: "unknown", command: "echo never" })).toHaveProperty("problem");
    expect(commandFor(m, { name: "command", command: "" })).toHaveProperty("problem");
    expect(commandFor(m, { name: "command", command: "echo ready" })).toMatchObject({ command: "echo ready", isolated: true });
    expect(commandFor(m, "test")).toHaveProperty("problem");
  });

  it("runs it with the sandbox's settings and hides the secret values in what comes back", async () => {
    const secret = "sk-test-0123456789abcdef";
    const r = await runManifestCommand({
      manifest: manifest(),
      workspace: mkdtempSync(join(tmpdir(), "bsf-run-")),
      env: { API_TOKEN: secret },
      request: { name: "test" },
    });
    expect(r.ok).toBe(true);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain("token is [redacted]");
    expect(r.output).not.toContain(secret);
  });

  it("hides values from the sandbox's one secret as well", async () => {
    const r = await runManifestCommand({
      manifest: manifest({ test: "echo value=hunter2hunter2" }),
      workspace: mkdtempSync(join(tmpdir(), "bsf-run-")),
      env: {},
      request: { name: "test" },
      secretBlob: "OTHER=hunter2hunter2\n",
    });
    expect(r.output).not.toContain("hunter2hunter2");
  });

  it("reports a failing command with its exit code", async () => {
    const r = await runManifestCommand({
      manifest: manifest({ test: "echo bad; exit 3" }),
      workspace: mkdtempSync(join(tmpdir(), "bsf-run-")),
      env: {},
      request: { name: "test" },
    });
    expect(r.ok).toBe(false);
    expect(r.exitCode).toBe(3);
    expect(r.message).toContain("exit code 3");
  });

  it("stops a command that never ends", async () => {
    const r = await runManifestCommand({
      manifest: manifest({ test: "sleep 30" }),
      workspace: mkdtempSync(join(tmpdir(), "bsf-run-")),
      env: {},
      request: { name: "test" },
      timeoutMs: 300,
    });
    expect(r.ok).toBe(false);
    expect(r.exitCode).toBeNull();
    expect(r.message).toContain("was stopped");
  });

  it("answers a request for something the manifest does not name with a 400 and runs nothing", async () => {
    const handle = runHandler({ manifest: manifest(), workspace: ".", env: {} });
    const r = await handle({ name: "deploy" });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain("nothing was run");
  });

  it("runs one command at a time", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((res) => (release = res));
    const handle = runHandler({
      manifest: manifest(),
      workspace: ".",
      env: {},
      run: async () => {
        await gate;
        return { ok: true, exitCode: 0, message: "done", output: "" };
      },
    });
    const first = handle({ name: "test" });
    const second = await handle({ name: "test" });
    expect(second.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});

it.runIf(process.env["BSF_SANDBOX_CORPUS"] === "1")("isolates a free command on the real Docker runner", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "bsf-isolation-"));
  mkdirSync(join(workspace, ".git"));
  mkdirSync(join(workspace, ".factory", "sandbox"), { recursive: true });
  writeFileSync(join(workspace, ".git", "private"), "Synthetic Git metadata");
  writeFileSync(join(workspace, ".factory", "sandbox", ".runtime.env"), "Synthetic local setup credentials");
  writeFileSync(join(workspace, "code.txt"), "Application code");
  const report = await runManifestCommand({
    manifest: manifest(), workspace,
    env: { API_TOKEN: "synthetic-secret-value", PUBLIC_FLAG: "ready" },
    request: {
      name: "command",
      command: [
        'test "$PUBLIC_FLAG" = ready',
        'test -z "${API_TOKEN-}"',
        "test ! -e /var/run/docker.sock",
        'test "$(wc -l < /proc/net/route)" -eq 1',
        "test ! -e .git/private",
        "test ! -s .factory/sandbox/.runtime.env",
        'test "$(cat code.txt)" = "Application code"',
        "echo sandbox-ready",
      ].join(" && "),
    },
    timeoutMs: 120_000,
  });
  expect(report.output).toContain("sandbox-ready");
  expect(report.exitCode).toBe(0);
  expect(report.output).not.toContain("synthetic-secret-value");
}, 130_000);
