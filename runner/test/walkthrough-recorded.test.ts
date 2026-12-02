/**
 * The walkthrough is judged from what was recorded, not from what was typed.
 *
 * Two 20-minute boots failed on how the agent worded handled 401s and on an
 * object inside `failed_requests`, while the passing boot's report left out
 * 47 refused connections. These tests cover the recording pass-through, the
 * gate computed from its log and the firewall's, and the draft and template
 * the agent runs before it finishes.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HTTP_FORWARD_SOURCE } from "../src/commands/http-forward-source.js";
import { readDeniedHosts, suggestWildcards, unallowed } from "../src/commands/egress.js";
import { walkthroughCheckCommand } from "../src/commands/sandbox-cli.js";
import {
  readRequestLog,
  recordedItems,
  validateWalkthroughReport,
  walkthroughTemplate,
  type RecordedRequest,
} from "../src/commands/walkthrough.js";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

/** A folder with one non-empty screenshot, as the walkthrough leaves it. */
function artifactDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
  mkdirSync(join(dir, "screenshots"));
  writeFileSync(join(dir, "screenshots", "home.png"), PNG);
  return dir;
}

/** A report that passes on its own: one journey, its screenshot, nothing listed. */
function report(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "setup-walkthrough/1",
    verdict: "pass",
    summary: "clicked home",
    console_errors: [],
    failed_requests: [],
    journeys: [{ name: "Home", signed_in: false, ok: true, steps_taken: ["opened /"], observed: "rendered", screenshot: "screenshots/home.png", error: null }],
    ...over,
  };
}

const get = (path: string, status: number, dest: string | null = "empty"): RecordedRequest => ({ method: "GET", path, status, dest });

describe("the gate computed from the request log", () => {
  it("passes a handled 404 that the report accounts for", () => {
    const r = validateWalkthroughReport(
      report({ accounted: [{ what: "GET /api/apps/logo 404", seen_by_person: "initials instead of the app's logo" }] }),
      artifactDir(),
      { requests: [get("/", 200), get("/api/apps/logo", 404)] },
    );
    expect(r.errors).toEqual([]);
  });

  it("fails a handled 404 the report does not account for, naming method, path and status", () => {
    const r = validateWalkthroughReport(report(), artifactDir(), { requests: [get("/api/me", 401)] });
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("not accounted for: GET /api/me 401");
  });

  it("fails a 500 the report never mentions, whatever the report says", () => {
    const r = validateWalkthroughReport(
      report({ accounted: [{ what: "POST /api/invoices 500", seen_by_person: "the save button spins" }] }),
      artifactDir(),
      { requests: [{ method: "POST", path: "/api/invoices", status: 500, dest: "empty" }] },
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("POST /api/invoices 500");
  });

  it("treats a failed script or stylesheet as fatal", () => {
    expect(recordedItems({ requests: [get("/_next/static/app.js", 404, "script"), get("/x", 404)] }, []).fatal).toEqual(["GET /_next/static/app.js 404"]);
  });

  it("does not count a declared not_exercised item repeated as a gap", () => {
    const r = validateWalkthroughReport(
      report({ fidelity_audit: { services_verified: [], backend_mutations_verified: [], stubs_exercised: [], defeatist_gaps: ["Billing webhooks: not exercised in the sandbox"] } }),
      artifactDir(),
      { notExercised: ["billing webhooks"] },
    );
    expect(r.ok).toBe(true);
  });

  it("gives the same shape error for an object inside failed_requests from --draft and from the gate", () => {
    const dir = artifactDir();
    const file = join(dir, "report.json");
    writeFileSync(file, JSON.stringify(report({ failed_requests: [{ url: "/api/x", status: 404 }] })));
    const draft: string[] = [];
    const gate: string[] = [];
    const missing = join(dir, "none.jsonl");
    expect(walkthroughCheckCommand({ file, dir, draft: true, requests: missing, firewall: missing, manifest: missing }, (l) => draft.push(l))).toBe(1);
    expect(walkthroughCheckCommand({ file, dir, requests: missing, firewall: missing, manifest: missing }, (l) => gate.push(l))).toBe(1);
    const shape = (lines: string[]) => lines.join("\n").match(/failed_requests must be an array of strings/g);
    expect(shape(draft)).toHaveLength(1);
    expect(shape(gate)).toHaveLength(1);
  });

  it("writes a template with every journey named that passes the shape check once filled", () => {
    const t = walkthroughTemplate(["Sign in", "Create an invoice"]);
    expect(t.journeys.map((j) => j.name)).toEqual(["Sign in", "Create an invoice"]);
    const dir = artifactDir();
    const filled = {
      ...t,
      verdict: "pass",
      summary: "both journeys",
      journeys: t.journeys.map((j) => ({ ...j, ok: true, steps_taken: ["clicked"], observed: "worked", screenshot: "screenshots/home.png", error: null })),
    };
    expect(validateWalkthroughReport(filled, dir).errors).toEqual([]);
  });
});

/** A trimmed firewall log in the shape gh-aw's firewall writes, with host names replaced. */
const AUDIT = [
  ...Array.from({ length: 33 }, () => ({ host: "m.payments.example:443", decision: "TCP_DENIED" })),
  ...Array.from({ length: 6 }, () => ({ host: "a1b2c3.client.auth.example:443", decision: "TCP_DENIED" })),
  ...Array.from({ length: 6 }, () => ({ host: "z9y8x7.client.auth.example:443", decision: "TCP_DENIED" })),
  ...Array.from({ length: 3 }, () => ({ host: "logos.apps.example", decision: "TCP_DENIED" })),
  { host: "api.anthropic.com:443", decision: "TCP_TUNNEL" },
].map((e) => JSON.stringify(e)).join("\n") + "\nnot json\n";

describe("the firewall's own log", () => {
  it("lists refused hosts with counts, the port removed, and suggests the wildcard for sibling subdomains", () => {
    const r = readDeniedHosts(AUDIT);
    expect(r.denied).toEqual([
      { host: "m.payments.example", count: 33 },
      { host: "a1b2c3.client.auth.example", count: 6 },
      { host: "z9y8x7.client.auth.example", count: 6 },
      { host: "logos.apps.example", count: 3 },
    ]);
    expect(r.wildcards).toEqual([{ pattern: "*.client.auth.example", hosts: ["a1b2c3.client.auth.example", "z9y8x7.client.auth.example"] }]);
    expect(r.unreadable_lines).toBe(1);
    expect(suggestWildcards(["a.example.com"])).toEqual([]);
  });

  it("fails the gate on a refused host the report does not account for, and names it", () => {
    const r = validateWalkthroughReport(report(), artifactDir(), { egress: readDeniedHosts(AUDIT), egressAllowed: ["m.payments.example", "*.client.auth.example"] });
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("not accounted for: denied host logos.apps.example");
  });

  it("asks nothing about a host already in egress", () => {
    const egress = readDeniedHosts(AUDIT);
    expect(unallowed(egress, ["m.payments.example", "*.client.auth.example", "logos.apps.example"])).toEqual([]);
    expect(validateWalkthroughReport(report(), artifactDir(), { egress, egressAllowed: ["m.payments.example", "*.client.auth.example", "logos.apps.example"] }).ok).toBe(true);
  });

  it("asks nothing about a host the recipe decided stays refused, and still asks about the others", () => {
    // Run B on the harness: Chromium's own autofill traffic, decided once in the recipe,
    // must not fail every later walkthrough the agent cannot see the firewall log in.
    const egress = readDeniedHosts(AUDIT);
    const allowed = ["m.payments.example", "*.client.auth.example"];
    expect(validateWalkthroughReport(report(), artifactDir(), { egress, egressAllowed: allowed, egressRefused: ["logos.apps.example"] }).ok).toBe(true);
    const r = validateWalkthroughReport(report(), artifactDir(), { egress, egressAllowed: ["m.payments.example"], egressRefused: ["logos.apps.example"] });
    expect(r.errors.join("\n")).toContain("not accounted for: denied host");
    expect(r.errors.join("\n")).not.toContain("logos.apps.example");
  });
});

describe("the recording pass-through", () => {
  let upstream: Server | null = null;
  let forwarder: ChildProcess | null = null;
  afterEach(() => {
    forwarder?.kill();
    upstream?.close();
  });

  it("passes plain, chunked, server-sent and WebSocket traffic byte for byte, and logs each response", async () => {
    upstream = createServer((req, res) => {
      if (req.url === "/plain") { res.writeHead(200, { "content-type": "text/plain" }); res.end("hello"); return; }
      if (req.url?.startsWith("/chunked")) { res.writeHead(404); res.write("chunk-1;"); setTimeout(() => res.end("chunk-2"), 30); return; }
      if (req.url === "/events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: one\n\n");
        setTimeout(() => res.end("data: two\n\n"), 30);
        return;
      }
      res.writeHead(500); res.end();
    });
    upstream.on("upgrade", (_req, socket) => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      socket.on("data", (d) => socket.write(d));
    });
    await new Promise<void>((r) => upstream?.listen(0, "127.0.0.1", () => r()));
    const target = (upstream.address() as AddressInfo).port;
    const listen = 45000 + Math.floor(Math.random() * 2000);
    const dir = mkdtempSync(join(tmpdir(), "bsf-fwd-"));
    const log = join(dir, "requests.jsonl");
    writeFileSync(log, "");
    forwarder = spawn(process.execPath, ["--input-type=module", "-e", HTTP_FORWARD_SOURCE, String(listen), String(target), log, "", "bsf-port-forward"], { stdio: "ignore" });
    await waitForPort(listen);

    const fetchText = (path: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: listen, path, headers }, (res) => {
          let body = "";
          res.on("data", (c: Buffer) => { body += c.toString(); });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on("error", reject);
        req.end();
      });
    expect(await fetchText("/plain")).toEqual({ status: 200, body: "hello" });
    expect(await fetchText("/chunked?token=secret", { "sec-fetch-dest": "script" })).toEqual({ status: 404, body: "chunk-1;chunk-2" });
    expect(await fetchText("/events")).toEqual({ status: 200, body: "data: one\n\ndata: two\n\n" });

    const echoed = await new Promise<string>((resolve, reject) => {
      const s = connect(listen, "127.0.0.1", () => {
        s.write("GET /socket HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      });
      let seen = "";
      s.on("data", (d) => {
        seen += d.toString();
        if (seen.includes("\r\n\r\n") && !seen.includes("ping")) s.write("ping");
        if (seen.includes("ping")) { s.end(); resolve(seen); }
      });
      s.on("error", reject);
    });
    expect(echoed).toContain("101 Switching Protocols");
    expect(echoed).toContain("ping");

    await new Promise((r) => setTimeout(r, 200));
    const lines = readRequestLog(log) ?? [];
    expect(lines.map((l) => `${l.method} ${l.path} ${l.status}`)).toEqual(expect.arrayContaining([
      "GET /plain 200", "GET /chunked?token= 404", "GET /events 200",
    ]));
    expect(lines.find((l) => l.path.startsWith("/chunked"))?.dest).toBe("script");
    expect(readFileSync(log, "utf8")).not.toContain("secret");
  }, 30_000); // spawns the forwarder and a WebSocket round trip; 5 s is too tight on a busy runner
});

/**
 * Wait until something accepts connections on a port.
 *
 * port: the port.
 */
async function waitForPort(port: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const open = await new Promise<boolean>((resolve) => {
      const s = connect(port, "127.0.0.1", () => { s.destroy(); resolve(true); });
      s.on("error", () => resolve(false));
    });
    if (open) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`nothing listened on ${port}`);
}
