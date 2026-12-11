import { describe, it, expect } from "vitest";
import { networkTrouble, retryWhileNetworkTrouble, networkNote } from "../src/lib/transient.js";

const REGISTRY = `docker: Error response from daemon: error from registry: failed to resolve reference "docker.io/library/postgres:16": failed to authorize: failed to fetch oauth token: unexpected status from POST request to https://auth.docker.io/token: 500 Internal Server Error`;

describe("networkTrouble", () => {
  it("recognises the registry outage that failed a real check", () => {
    expect(networkTrouble(REGISTRY)).not.toBeNull();
  });
  it.each([
    "npm ERR! network request to https://registry.npmjs.org/x failed, reason: connect ETIMEDOUT 1.2.3.4:443",
    "pip._vendor.urllib3.exceptions.ReadTimeoutError: Read timed out.",
    "curl: (6) Could not resolve host: example.com",
    "fatal: unable to access 'https://x/': Failed to connect: Network is unreachable",
    "Get \"https://registry-1.docker.io/v2/\": net/http: TLS handshake timeout",
    "error: RPC failed; curl 56 OpenSSL SSL_read: Connection reset by peer",
    "toomanyrequests: You have reached your pull rate limit",
    "go: github.com/x/y: Get https://proxy.golang.org/x: dial tcp: lookup proxy.golang.org: no such host",
    "HTTP/1.1 503 Service Unavailable",
    "getaddrinfo EAI_AGAIN registry.yarnpkg.com",
  ])("recognises a network failure from any tool: %s", (text) => expect(networkTrouble(text)).not.toBeNull());
  it.each([
    "AssertionError: expected 3 to be 4",
    "error TS2322: Type 'string' is not assignable to type 'number'",
    "ModuleNotFoundError: No module named 'foo'",
    "FAILED tests/test_a.py::test_x - assert 500 == 200",
    "npm ERR! code ERESOLVE unable to resolve dependency tree",
    "port 5432 is already allocated",
  ])("does not call a real failure a network blip: %s", (text) => expect(networkTrouble(text)).toBeNull());
});

describe("retryWhileNetworkTrouble", () => {
  const no = async (): Promise<void> => {};
  it("tries again after a blip and passes", async () => {
    let n = 0;
    const waited: number[] = [];
    const r = await retryWhileNetworkTrouble(() => (++n < 3 ? { ok: false, text: REGISTRY } : { ok: true, text: "" }), { what: "starting postgres", sleep: async (s) => { waited.push(s); } });
    expect(r).toMatchObject({ tries: 3, trouble: null, result: { ok: true } });
    expect(waited).toEqual([10, 30]);
  });
  it("gives up after the last wait and says why", async () => {
    let n = 0;
    const lines: string[] = [];
    const r = await retryWhileNetworkTrouble(() => { n += 1; return { ok: false, text: REGISTRY }; }, { what: "starting postgres", sleep: no, log: (l) => lines.push(l) });
    expect(n).toBe(4);
    expect(r.trouble).toContain("5xx");
    expect(lines).toHaveLength(3);
    expect(networkNote(r.trouble!, r.tries)).toContain("not your change");
  });
  it("never runs a real failure again", async () => {
    let n = 0;
    const r = await retryWhileNetworkTrouble(() => { n += 1; return { ok: false, text: "ModuleNotFoundError: No module named 'foo'" }; }, { what: "install", sleep: no });
    expect(n).toBe(1);
    expect(r.trouble).toBeNull();
  });
  it("runs a step that passes once", async () => {
    let n = 0;
    await retryWhileNetworkTrouble(() => { n += 1; return { ok: true, text: "" }; }, { what: "x", sleep: no });
    expect(n).toBe(1);
  });
});

import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runServiceContainer } from "../src/commands/sandbox.js";
import { StepRunner } from "../src/commands/step-runner.js";

describe("starting a service container", () => {
  const svc = { name: "db" };
  const none = async (): Promise<void> => {};
  it("tries again when the registry fails, and starts", async () => {
    let n = 0;
    const r = await runServiceContainer(svc, ["run"], () => {}, () => (++n < 3 ? { status: 125, stdout: "", stderr: REGISTRY } : { status: 0, stdout: "id", stderr: "" }), none);
    expect(r).toMatchObject({ ok: true, note: null });
    expect(n).toBe(3);
  });
  it("says it was the network when every try fails that way", async () => {
    let n = 0;
    const r = await runServiceContainer(svc, ["run"], () => {}, () => { n += 1; return { status: 125, stdout: "", stderr: REGISTRY }; }, none);
    expect(n).toBe(4);
    expect(r.ok).toBe(false);
    expect(r.note).toContain("not your change");
  });
  it("does not try again for a port that is taken", async () => {
    let n = 0;
    const r = await runServiceContainer(svc, ["run"], () => {}, () => { n += 1; return { status: 125, stdout: "", stderr: "Bind for 127.0.0.1:5432 failed: port is already allocated" }; }, none);
    expect(n).toBe(1);
    expect(r.note).toBeNull();
  });
});

describe("a sandbox step", () => {
  it("is run again after a network failure, any tool, and passes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-net-"));
    try {
      const counter = join(dir, "n");
      writeFileSync(counter, "");
      const command = `echo x >> ${JSON.stringify(counter)}; if [ $(wc -l < ${JSON.stringify(counter)}) -lt 4 ]; then echo "curl: (6) Could not resolve host: example.com"; exit 6; fi`;
      const runner = new StepRunner(dir, { PATH: process.env["PATH"] ?? "" }, () => {}, undefined, 60_000, false);
      runner.sleep = async () => {};
      const out = await runner.run("install", command, { cacheable: false, retry: true });
      expect(out.ok).toBe(true);
      expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("is not run again after a real failure, apart from the one second look it always had", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-net-"));
    try {
      const counter = join(dir, "n");
      writeFileSync(counter, "");
      const runner = new StepRunner(dir, { PATH: process.env["PATH"] ?? "" }, () => {}, undefined, 60_000, false);
      runner.sleep = async () => {};
      const out = await runner.run("install", `echo x >> ${JSON.stringify(counter)}; echo "ModuleNotFoundError: No module named foo"; exit 1`, { cacheable: false, retry: true });
      expect(out.ok).toBe(false);
      expect(readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2);
      expect(out.tail).not.toContain("not your change");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
