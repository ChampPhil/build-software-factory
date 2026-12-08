import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { absolutePathsIn, agentVisibleRoots, assertAgentCanSee, stringValues } from "../src/lib/agent-visible.js";
import { serveOnHost, stopServing, type SandboxManifest } from "../src/commands/sandbox.js";
import { appLogHandler } from "../src/commands/sandbox-settings.js";

const runner = {
  GITHUB_WORKSPACE: "/home/runner/work/repo/repo",
  RUNNER_TEMP: "/home/runner/work/_temp",
  HOME: "/home/runner",
};
const none = (): boolean => false;

describe("the folders the agent's container can see", () => {
  it("are resolved from the environment when asked", () => {
    expect(agentVisibleRoots(runner)).toEqual(["/home/runner/work/repo/repo", "/workspace", "/tmp/gh-aw", "/home/runner/work/_temp/gh-aw"]);
    expect(agentVisibleRoots({})).toEqual(["/workspace", "/tmp/gh-aw"]);
  });

  it("refuse a value that points at the runner's own certificate file", () => {
    expect(() => assertAgentCanSee("The agent's environment file", { NODE_EXTRA_CA_CERTS: "/home/runner/work/_temp/bsf-stubs/ca.crt" }, [], runner, none)).toThrow(
      /NODE_EXTRA_CA_CERTS points at \/home\/runner\/work\/_temp\/bsf-stubs\/ca\.crt/,
    );
  });

  it("accept /tmp/gh-aw, the workspace, /workspace and the read-only runner folder", () => {
    const ok = {
      A: "/tmp/gh-aw/agent/bsf/app.json",
      B: "/home/runner/work/repo/repo/.factory/sandbox/manifest.json",
      C: "/workspace/src/index.ts",
      D: "/home/runner/work/_temp/gh-aw/tools/x",
    };
    expect(() => assertAgentCanSee("x", ok, [], runner, none)).not.toThrow();
  });

  it("do not mistake web addresses or plain words for paths", () => {
    const values = { URL: "http://host.docker.internal:8788/app/v1", MODE: "sandbox", ODD: "a/b/c", PATHISH: "/health" };
    expect(() => assertAgentCanSee("x", values, [], runner, none)).not.toThrow();
    expect(absolutePathsIn("--cert=/opt/x/ca.pem", runner, none)).toEqual([]);
    expect(absolutePathsIn("--cert=/opt/x/ca.pem", runner, (p) => p === "/opt")).toEqual(["/opt/x/ca.pem"]);
    expect(absolutePathsIn("C:\\Users\\runner\\ca.crt", runner, none)).toEqual(["C:\\Users\\runner\\ca.crt"]);
  });

  it("find a path inside a longer value", () => {
    expect(absolutePathsIn("a=1 --ca /home/runner/work/_temp/bsf-stubs/ca.crt", runner, none)).toEqual(["/home/runner/work/_temp/bsf-stubs/ca.crt"]);
  });

  it("accept a folder the caller itself writes in", () => {
    expect(() => assertAgentCanSee("x", { F: "/home/runner/work/_temp/out/a.json" }, ["/home/runner/work/_temp/out"], runner, none)).not.toThrow();
  });

  it("leave out free-form output when looking over an info file", () => {
    const v = stringValues({ url: "u", log_tail: "/home/runner/x", nested: { p: "/tmp/gh-aw/a" } }, new Set(["log_tail"]));
    expect(v).toEqual({ url: "u", "nested.p": "/tmp/gh-aw/a" });
  });
});

describe("the info file handed to the agent", () => {
  const base: SandboxManifest = {
    schema: "sandbox/1", tier: "renders",
    commands: { install: null, build: null, run: null, test: null },
    env: [], services: [],
  };
  const saved = process.env["RUNNER_TEMP"];
  afterAll(() => {
    stopServing();
    if (saved === undefined) delete process.env["RUNNER_TEMP"];
    else process.env["RUNNER_TEMP"] = saved;
  });

  it("names no file under the runner's own temp folder, and the agent's env file leaves out what the runner added", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-info-"));
    const runnerTemp = mkdtempSync(join(tmpdir(), "bsf-runner-temp-"));
    process.env["RUNNER_TEMP"] = runnerTemp;
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const info = join(dir, "agent", "app.json");
    await serveOnHost({
      manifest: { ...base, env: [{ name: "APP_MODE", kind: "self", value: "sandbox", why: "w" }] },
      workspace: dir,
      env: { APP_MODE: "sandbox", NODE_EXTRA_CA_CERTS: join(runnerTemp, "bsf-stubs", "ca.crt") },
      infoFile: info,
      log: () => {},
    });
    const text = readFileSync(info, "utf8");
    expect(text).not.toContain(runnerTemp);
    expect(text).not.toContain("bsf-app");
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed["app_log_command"]).toContain("bsf sandbox app-log");
    const envFile = readFileSync(join(dir, ".factory/sandbox/.agent.env"), "utf8");
    expect(envFile).toContain("APP_MODE");
    expect(envFile).not.toContain("NODE_EXTRA_CA_CERTS");
    expect(envFile).not.toContain(runnerTemp);
  }, 60_000);

  it("fails in plain words when a declared setting names a file only the runner has", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-info-bad-"));
    const runnerTemp = mkdtempSync(join(tmpdir(), "bsf-runner-temp-"));
    process.env["RUNNER_TEMP"] = runnerTemp;
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const leak = join(runnerTemp, "bsf-stubs", "ca.crt");
    await expect(
      serveOnHost({
        manifest: { ...base, env: [{ name: "CA_FILE", kind: "self", value: leak, why: "w" }] },
        workspace: dir,
        env: { CA_FILE: leak },
        infoFile: join(dir, "agent", "app.json"),
        log: () => {},
      }),
    ).rejects.toThrow(/CA_FILE points at .*ca\.crt/);
  }, 60_000);
});

describe("the app's log, asked for from inside the container", () => {
  it("is read on the runner with secrets replaced", () => {
    const d = mkdtempSync(join(tmpdir(), "bsf-log-"));
    mkdirSync(d, { recursive: true });
    const file = join(d, "app.log");
    writeFileSync(file, "boot\nkey sk_live_abcdefghij used\n");
    const r = appLogHandler({ secretBlob: "KEY=sk_live_abcdefghij", logFile: file })({ lines: 10 });
    expect(r.status).toBe(200);
    expect(r.text).toContain("[redacted]");
    expect(r.text).not.toContain("sk_live_abcdefghij");
    expect(appLogHandler({ logFile: join(d, "none.log") })({}).status).toBe(404);
  });
});
