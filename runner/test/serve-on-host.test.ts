import { describe, it, expect, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { needsHost, serveOnHost, stopServing, agentEnv, hostAppCommand, httpStatus, HOST_APP_PORT, FAILED_BUILD_WAIT_MS, type SandboxManifest } from "../src/commands/sandbox.js";
import { createServer } from "node:http";

const base: SandboxManifest = {
  schema: "sandbox/1", tier: "renders",
  commands: { install: null, build: null, run: null, test: null },
  env: [], services: [],
};

describe("a sandbox that needs the runner", () => {
  it("is one with services, or stubs at a third party's own address", () => {
    expect(needsHost(base)).toBe(false);
    expect(needsHost({ ...base, services: [{ name: "db", image: "postgres", port: 5432, why: "w" }] })).toBe(true);
    expect(needsHost({ ...base, stubs: [{ name: "s", path: "p" }] })).toBe(false);
    expect(needsHost({ ...base, stubs: [{ name: "s", path: "p", hosts: ["a.example.com"], port: 4000, start: "x" }] })).toBe(true);
  });

  it("runs the app on the runner and forwards it on the one port the agent may reach", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-serve-"));
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const port = 43200 + (Date.now() % 500);
    const run = `node -e "const fs=require('fs');const t=fs.existsSync('greeting.txt')?', restarted':'';require('http').createServer((q,r)=>r.end('hello from '+process.env.WHO+t)).listen(${port},'127.0.0.1')"`;
    const info = join(dir, "app.json");
    const r = await serveOnHost({
      manifest: { ...base, commands: { ...base.commands, run }, app_url: `http://127.0.0.1:${port}/` },
      workspace: dir, env: { WHO: "the sandbox", BSF_SUPERVISOR_GRACE_MS: "0" }, infoFile: info, log: () => {},
    });
    // The port is the first free one in the pool, and the info file says which.
    const chosen = JSON.parse(readFileSync(info, "utf8")) as { url: string; ports: { app: number } };
    expect(chosen.ports.app).toBeGreaterThanOrEqual(HOST_APP_PORT);
    expect(r.url).toBe(`http://host.docker.internal:${chosen.ports.app}/`);
    expect(chosen.url).toBe(r.url);
    await new Promise((res) => setTimeout(res, 500));
    const body = await (await fetch(`http://127.0.0.1:${chosen.ports.app}/`)).text();
    expect(body).toBe("hello from the sandbox");

    // The agent edits the workspace; the app on the runner picks it up.
    writeFileSync(join(dir, "greeting.txt"), "changed");
    await new Promise((res) => setTimeout(res, 1000));
    writeFileSync(join(dir, "greeting.txt"), "changed again");
    let after = "";
    for (let i = 0; i < 20 && !after.includes("restarted"); i++) {
      await new Promise((res) => setTimeout(res, 500));
      after = await fetch(`http://127.0.0.1:${chosen.ports.app}/`).then((r) => r.text(), () => "");
    }
    expect(after).toBe("hello from the sandbox, restarted");
  }, 90_000);

  it("does not wait out the build time again when the first build already failed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-serve-"));
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const port = 43700 + (Date.now() % 200);
    const started = Date.now();
    const r = await serveOnHost({
      manifest: { ...base, commands: { ...base.commands, build: "node -e \"process.exit(1)\"", run: "node -e \"0\"" }, app_url: `http://127.0.0.1:${port}/` },
      workspace: dir, env: { BSF_SUPERVISOR_GRACE_MS: "0" }, infoFile: join(dir, "app.json"), log: () => {}, cache: false,
    });
    stopServing();
    expect(r.url).toBeNull();
    expect(r.appExpected).toBe(true);
    expect(Date.now() - started).toBeLessThan(FAILED_BUILD_WAIT_MS + 20_000);
  }, 60_000);

  it("runs the build and the server as two shells that each start at the workspace", () => {
    const command = hostAppCommand("cd frontend && npx tsc --noEmit", "npx next dev -H 127.0.0.1 -p 3000");
    expect(command).toBe("bash -c 'cd frontend && npx tsc --noEmit' && bash -c 'npx next dev -H 127.0.0.1 -p 3000'");
    expect(hostAppCommand(null, "npm start")).toBe("npm start");
  });

  it("treats a 500 on 127.0.0.1 as an answer when the check asked localhost", async () => {
    const server = createServer((_q, s) => {
      s.writeHead(500);
      s.end("no");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    try {
      expect(await httpStatus(`http://localhost:${port}/`)).toBe(500);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("gives the agent's shell the services where its container reaches them", () => {
    const m: SandboxManifest = {
      ...base,
      services: [{ name: "db", image: "postgres", port: 5432, why: "w" }],
      env: [
        { name: "DATABASE_URL", kind: "service", value: "postgresql://u:p@127.0.0.1:5432/d", why: "w" },
        { name: "OTHER", kind: "self", value: "localhost:54321", why: "w" },
      ],
    };
    const env = agentEnv(m, { DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/d", OTHER: "localhost:54321" });
    expect(env["DATABASE_URL"]).toBe("postgresql://u:p@host.docker.internal:8788/d");
    expect(env["OTHER"]).toBe("localhost:54321");
  });
  afterAll(() => stopServing());
});
