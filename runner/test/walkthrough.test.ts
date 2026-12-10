import { describe, it, expect, afterAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import {
  checkWalkthroughFile,
  formatWalkthroughResult,
  validateWalkthroughReport,
  type WalkthroughReport,
} from "../src/commands/walkthrough.js";
import { HOST_APP_PORT, needsHost, serveOnHost, startSandbox, stopServing, type SandboxManifest } from "../src/commands/sandbox.js";
import { roleText } from "./helpers/role-text.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "runner/dist/cli.js");

function makeArtifactDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-wt-"));
  mkdirSync(join(dir, "screenshots"), { recursive: true });
  // Minimal valid 1x1 PNG bytes so size > 0 and real binary file exists.
  const png = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
    "hex",
  );
  writeFileSync(join(dir, "screenshots/dashboard.png"), png);
  return dir;
}

function validReport(): WalkthroughReport {
  return {
    schema: "setup-walkthrough/1",
    verdict: "pass",
    summary: "Loaded test session, verified dashboard rendering, and created a new item.",
    console_errors: [],
    failed_requests: [],
    journeys: [
      {
        name: "Create item from dashboard",
        signed_in: true,
        ok: true,
        steps_taken: ["Loaded session.json", "Opened /dashboard", "Submitted new item form", "Reloaded page"],
        observed: "Item persisted across reload with zero console errors",
        screenshot: "screenshots/dashboard.png",
        error: null,
      },
    ],
  };
}

describe("Stage 2 setup walkthrough report validation", () => {
  it("passes when verdict is pass, every journey is ok, zero console errors, and screenshots exist", () => {
    const dir = makeArtifactDir();
    const res = validateWalkthroughReport(validReport(), dir);
    expect(res.ok, res.errors.join("\n")).toBe(true);
    expect(res.errors).toEqual([]);
    expect(formatWalkthroughResult(res)).toContain("walkthrough passed: 1 journey(s) verified");
  });

  it("rejects verdict=fail even when screenshots exist", () => {
    const dir = makeArtifactDir();
    const res = validateWalkthroughReport({ ...validReport(), verdict: "fail", summary: "Auth bounced to /sign-in" }, dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('verdict was "fail"'))).toBe(true);
  });

  it("rejects a failed journey even if top-level verdict claims pass", () => {
    const dir = makeArtifactDir();
    const bad = {
      ...validReport(),
      journeys: [
        { ...validReport().journeys[0]!, ok: false, error: "Save button returned HTTP 500" },
      ],
    };
    const res = validateWalkthroughReport(bad, dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Save button returned HTTP 500"))).toBe(true);
  });

  it("rejects a browser console error the report does not account for, and accepts it once accounted", () => {
    const dir = makeArtifactDir();
    const message = "Uncaught TypeError: Cannot read properties of undefined";
    const res = validateWalkthroughReport({ ...validReport(), console_errors: [message] }, dir);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes(`not accounted for: ${message}`))).toBe(true);
    const accounted = validateWalkthroughReport(
      { ...validReport(), console_errors: [message], accounted: [{ what: message, seen_by_person: "nothing: the widget still renders" }] },
      dir,
    );
    expect(accounted.ok).toBe(true);
  });

  it("rejects missing, empty, or path-traversal screenshot paths", () => {
    const dir = makeArtifactDir();
    writeFileSync(join(dir, "screenshots/empty.png"), "");

    const missing = validateWalkthroughReport(
      { ...validReport(), journeys: [{ ...validReport().journeys[0]!, screenshot: "screenshots/nope.png" }] },
      dir,
    );
    expect(missing.ok).toBe(false);
    expect(missing.errors.some((e) => e.includes("not found"))).toBe(true);

    const empty = validateWalkthroughReport(
      { ...validReport(), journeys: [{ ...validReport().journeys[0]!, screenshot: "screenshots/empty.png" }] },
      dir,
    );
    expect(empty.ok).toBe(false);
    expect(empty.errors.some((e) => e.includes("empty"))).toBe(true);

    const escape = validateWalkthroughReport(
      { ...validReport(), journeys: [{ ...validReport().journeys[0]!, screenshot: "../outside.png" }] },
      dir,
    );
    expect(escape.ok).toBe(false);
    expect(escape.errors.some((e) => e.includes("escapes artifact dir"))).toBe(true);
  });

  it("validates fidelity_audit and reports defeatist_gaps beside the verdict, not in it", () => {
    const dir = makeArtifactDir();
    const withCleanAudit = validateWalkthroughReport(
      {
        ...validReport(),
        fidelity_audit: {
          services_verified: ["postgres", "queue"],
          backend_mutations_verified: ["Created item and confirmed persistence after reload"],
          stubs_exercised: ["billing-stub"],
          defeatist_gaps: [],
        },
      },
      dir,
    );
    expect(withCleanAudit.ok, withCleanAudit.errors.join("\n")).toBe(true);

    const withGap = validateWalkthroughReport(
      {
        ...validReport(),
        fidelity_audit: {
          services_verified: ["postgres"],
          backend_mutations_verified: [],
          stubs_exercised: [],
          defeatist_gaps: ["Background worker process was not started; job enqueue returned 503"],
        },
      },
      dir,
    );
    // The verdict judges the journeys as written; the gap is reported, loudly, but does not flip it.
    expect(withGap.ok, withGap.errors.join("; ")).toBe(true);
    expect(withGap.advisories?.some((e) => e.includes("fidelity audit found backend/sandbox gap"))).toBe(true);
    expect(formatWalkthroughResult(withGap)).toContain("does not decide the verdict");
  });

  it("reports missing or invalid JSON files cleanly via checkWalkthroughFile", () => {
    const dir = makeArtifactDir();
    const absent = checkWalkthroughFile(join(dir, "missing.json"), dir);
    expect(absent.ok).toBe(false);
    expect(absent.errors[0]).toContain("not found");

    const badJsonPath = join(dir, "bad.json");
    writeFileSync(badJsonPath, "{not-json");
    const badJson = checkWalkthroughFile(badJsonPath, dir);
    expect(badJson.ok).toBe(false);
    expect(badJson.errors[0]).toContain("not valid JSON");
  });

  it("runs end-to-end through `bsf sandbox walkthrough-check` CLI", () => {
    const dir = makeArtifactDir();
    const reportPath = join(dir, "report.json");
    writeFileSync(reportPath, JSON.stringify(validReport(), null, 2));

    const out = execFileSync(process.execPath, [CLI, "sandbox", "walkthrough-check", "--file", reportPath, "--dir", dir], {
      encoding: "utf8",
    });
    expect(out).toContain("walkthrough passed: 1 journey(s) verified");

    // Flip verdict to fail and assert non-zero exit with failed_requests included
    writeFileSync(
      reportPath,
      JSON.stringify({ ...validReport(), verdict: "fail", failed_requests: ["POST /api/items -> 500"] }, null, 2),
    );
    let failed = false;
    let stderr = "";
    try {
      execFileSync(process.execPath, [CLI, "sandbox", "walkthrough-check", "--file", reportPath, "--dir", dir], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      failed = true;
      stderr = String((err as { stderr?: Buffer | string }).stderr ?? "");
    }
    expect(failed).toBe(true);
    expect(stderr).toContain("walkthrough failed");
    expect(stderr).toContain("POST /api/items -> 500");
  });
});

describe("Stage 2 always-host serveOnHost + session.json path on a synthetic app", () => {
  afterAll(() => stopServing());

  it("serves an app with no services/secrets on HOST_APP_PORT and mints session.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-wt-app-"));
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const port = 43400 + (Date.now() % 400);

    // Synthetic multi-route app requiring a session cookie on /dashboard
    writeFileSync(
      join(dir, "server.mjs"),
      [
        'import { createServer } from "node:http";',
        'const items = ["Seeded welcome item"];',
        'createServer((req, res) => {',
        '  const cookie = req.headers.cookie || "";',
        '  const authed = cookie.includes("session=test-user-42");',
        '  if (req.url === "/dashboard") {',
        '    if (!authed) { res.writeHead(302, { Location: "/sign-in" }); res.end(); return; }',
        '    res.writeHead(200, { "Content-Type": "text/html" });',
        '    res.end(`<html><body><h1>Dashboard</h1><ul id="items">${items.map(i => `<li>${i}</li>`).join("")}</ul></body></html>`);',
        '    return;',
        '  }',
        '  res.writeHead(200, { "Content-Type": "text/html" });',
        '  res.end("<html><body><h1>Sign In</h1></body></html>");',
        `}).listen(${port}, "0.0.0.0");`,
      ].join("\n"),
    );

    const manifest: SandboxManifest = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: null, build: null, run: "node server.mjs", test: null },
      app_url: `http://localhost:${port}/`,
      env: [],
      services: [],
      sign_in: {
        command: `node -e 'console.log(JSON.stringify({ cookies: [{ name: "session", value: "test-user-42", path: "/" }] }))'`,
        why: "authenticate synthetic test user",
      },
    };
    writeFileSync(
      join(dir, ".factory/sandbox/manifest.json"),
      JSON.stringify(
        {
          ...manifest,
          tier_reason: null,
          egress: [],
          stubs: [],
          dropped: [],
          capabilities: { exercised: ["dashboard"], not_exercised: [] },
          episode: [{ attempt: 1, tried: "boot synthetic app", observed: "200 OK" }],
          frozen_at: "2026-11-29T00:00:00Z",
        },
        null,
        2,
      ),
    );

    // An app with no services, secrets, or sign_in would NOT trigger needsHost,
    // which is why Stage 2 passes `--always-host`; with sign_in it also serves on host.
    const { sign_in: _omittedSignIn, ...withoutSignIn } = manifest;
    expect(needsHost(withoutSignIn)).toBe(false);
    expect(needsHost(manifest)).toBe(true);

    const started = await startSandbox({ root: dir, workspace: dir, keepSecretsOffWorkspace: true });
    const infoFile = join(dir, "app.json");
    const served = await serveOnHost({
      manifest,
      workspace: dir,
      env: started.resolvedEnv,
      infoFile,
      log: () => {},
    });

    const info = JSON.parse(readFileSync(infoFile, "utf8")) as { url: string; session_file: string | null; ports: { app: number } };
    expect(info.ports.app).toBeGreaterThanOrEqual(HOST_APP_PORT);
    expect(served.url).toBe(`http://host.docker.internal:${info.ports.app}/`);
    expect(info.url).toBe(served.url);
    expect(info.session_file).toBeTruthy();
    expect(existsSync(info.session_file!)).toBe(true);

    // Unauthenticated /dashboard redirects; authenticated with minted cookie returns 200 + Dashboard HTML
    const unauth = await fetch(`http://127.0.0.1:${info.ports.app}/dashboard`, { redirect: "manual" });
    expect(unauth.status).toBe(302);

    const state = JSON.parse(readFileSync(info.session_file!, "utf8")) as {
      cookies: { name: string; value: string }[];
    };
    const cookieHeader = state.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    const authed = await fetch(`http://127.0.0.1:${info.ports.app}/dashboard`, { headers: { Cookie: cookieHeader } });
    expect(authed.status).toBe(200);
    expect(await authed.text()).toContain("Seeded welcome item");
  }, 60_000);
});

describe("Stage 2 workflow contracts (factory-setup-boot.yml + factory-setup-walkthrough.md)", () => {
  it("factory-setup-walkthrough.md uses full outbound egress, Playwright, always-host serve, and walkthrough-check", () => {
    const md = roleText("factory-setup-walkthrough");
    const fmRaw = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
    const fm = parseYaml(fmRaw) as Record<string, unknown>;

    expect(fm["strict"]).toBe(true);
    const net = fm["network"] as { allowed?: string[]; "allowed-input"?: boolean };
    expect(net.allowed).not.toContain("*");
    expect(net["allowed-input"]).toBeUndefined();
    expect(net.allowed).toEqual(["cdn.playwright.dev", "playwright.download.prss.microsoft.com"]);
    expect(fm["tools"]).toHaveProperty("playwright");
    const sandbox = fm["sandbox"] as { agent?: { id?: string; runtime?: string; "allow-host-ports"?: number[] } };
    expect(sandbox?.agent?.id).toBe("awf");
    expect(sandbox?.agent?.runtime).toBe("docker-sudo-iptables");
    expect(sandbox?.agent?.["allow-host-ports"]).toContain(HOST_APP_PORT);
    expect(md).not.toContain('- "*"');
    expect(md).not.toContain("FACTORY_EGRESS_HOSTS");

    expect(md).toContain("bsf sandbox start --serve --always-host");
    expect(md).toContain("bsf sandbox walkthrough-check");
    expect(md).toContain("setup-boot-walkthrough");
    expect(existsSync(join(ROOT, "templates/compiled/factory-setup-walkthrough.lock.yml"))).toBe(true);
  });

  it("factory-setup-boot.yml gates Stage 2 walkthrough on Stage 1 boot reaching renders", () => {
    const raw = readFileSync(join(ROOT, "templates/workflows/factory-setup-boot.yml"), "utf8");
    const doc = parseYaml(raw) as {
      on: { workflow_dispatch: { inputs: Record<string, unknown> } };
      jobs: {
        boot: { outputs?: Record<string, string> };
        walkthrough?: { needs?: string; if?: string; uses?: string };
      };
    };

    expect(doc.on.workflow_dispatch.inputs).toHaveProperty("ref");
    expect(doc.on.workflow_dispatch.inputs).toHaveProperty("skip_walkthrough");
    expect(doc.on.workflow_dispatch.inputs).toHaveProperty("model");
    expect(doc.on.workflow_dispatch.inputs).toHaveProperty("stage");
    expect(doc.jobs.boot.outputs).toHaveProperty("reached");
    expect(doc.jobs.boot.outputs).toHaveProperty("has_anthropic_key");

    expect(doc.jobs.walkthrough).toBeDefined();
    expect(doc.jobs.walkthrough?.needs).toBe("boot");
    expect(doc.jobs.walkthrough?.if).toContain("inputs.stage == 'walkthrough'");
    expect(doc.jobs.walkthrough?.if).toContain("needs.boot.outputs.reached == 'renders'");
    expect(doc.jobs.walkthrough?.if).toContain("needs.boot.outputs.has_anthropic_key == 'true'");
    expect(doc.jobs.walkthrough?.if).toContain("inputs.skip_walkthrough != true");
    expect(doc.jobs.walkthrough?.uses).toBe("./.github/workflows/factory-setup-walkthrough.lock.yml");
  });
});

describe("a journey whose dependency the recipe declares not exercised", () => {
  const pay = {
    name: "Pay with card", signed_in: true, ok: false, steps_taken: ["Opened the sent invoice"],
    observed: "Did not press Pay: Stripe Checkout is declared not exercised", screenshot: null, error: null,
  };
  const evidence = { notExercised: ["Pay with card (Stripe Checkout session creation)"] };

  it("is reported, not failed, when it names the declared item word for word", () => {
    const r = validateWalkthroughReport(
      { ...validReport(), journeys: [...validReport().journeys, { ...pay, not_exercised: "pay with card (Stripe Checkout session creation)" }] },
      makeArtifactDir(), evidence,
    );
    expect(r.ok, r.errors.join("\n")).toBe(true);
    expect(r.advisories?.join("\n")).toContain('journey "Pay with card" was not exercised');
  });

  it("fails when the reason is not one the recipe declares, so an agent cannot excuse a failure", () => {
    const r = validateWalkthroughReport(
      { ...validReport(), journeys: [...validReport().journeys, { ...pay, not_exercised: "Stripe was flaky" }] },
      makeArtifactDir(), evidence,
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("which the manifest's capabilities.not_exercised does not declare");
  });

  it("still fails a walkthrough in which nothing was exercised and passed", () => {
    const r = validateWalkthroughReport(
      { ...validReport(), journeys: [{ ...pay, screenshot: "screenshots/dashboard.png", not_exercised: "Pay with card (Stripe Checkout session creation)" }] },
      makeArtifactDir(), evidence,
    );
    expect(r.ok).toBe(false);
    expect(r.errors.join("\n")).toContain("no journey was exercised and passed");
  });
});

describe("a request the factory's proxy could not pass on", () => {
  it("is accounted for, not fatal: the app was down or restarting, it did not answer with an error", async () => {
    const { recordedItems } = await import("../src/commands/walkthrough.js");
    const down = { method: "GET", path: "/api/health", status: 502, dest: null, unreachable: true };
    const broke = { method: "GET", path: "/api/x", status: 500, dest: null };
    const r = recordedItems({ requests: [down, broke] } as never, []);
    expect(r.fatal).toHaveLength(1);
    expect(r.fatal[0]).toContain("/api/x");
    expect(r.toAccount.join(" ")).toContain("/api/health");
  });
});
