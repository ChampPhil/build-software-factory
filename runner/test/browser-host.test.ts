import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bridgeAddress, withRemoteBrowser, browserEndpoint, playwrightCoreCli, browserServe, BROWSER_PORT } from "../src/commands/browser-host.js";
// @ts-expect-error -- a plain .mjs script with no type declarations
import { hostVariant, BROWSER_PORT as VARIANT_PORT } from "../scripts/host-variants.mjs";

describe("the browser runs on the runner, outside the agent's firewall", () => {
  it("points the agent's CLI at the runner's browser and keeps what was configured", () => {
    const before = JSON.stringify({ browser: { launchOptions: { args: ["--disable-features=X"] } }, outputDir: "o" });
    const after = JSON.parse(withRemoteBrowser(before, 8794)) as { browser: { remoteEndpoint: string; launchOptions: unknown }; outputDir: string };
    expect(after.browser.remoteEndpoint).toBe("ws://host.docker.internal:8794/?browser=chromium");
    expect(after.browser.launchOptions).toEqual({ args: ["--disable-features=X"] });
    expect(after.outputDir).toBe("o");
    expect(JSON.parse(withRemoteBrowser("not json", 1)).browser.remoteEndpoint).toBe(browserEndpoint(1));
  });

  it("uses the Playwright build the agent's CLI ships, so the protocol matches", () => {
    const root = mkdtempSync(join(tmpdir(), "pw-"));
    expect(playwrightCoreCli(root)).toBeNull();
    mkdirSync(join(root, "@playwright", "cli", "node_modules", "playwright-core"), { recursive: true });
    writeFileSync(join(root, "@playwright", "cli", "node_modules", "playwright-core", "cli.js"), "");
    expect(playwrightCoreCli(root)).toBe(join(root, "@playwright", "cli", "node_modules", "playwright-core", "cli.js"));
  });

  it("leaves the browser where it was when the owner turned the open network off", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-"));
    mkdirSync(join(root, ".factory", "definition"), { recursive: true });
    writeFileSync(join(root, ".factory", "definition", "factory.yaml"), "sandbox:\n  open_network: false\n");
    const r = await browserServe({ root, log: () => undefined });
    expect(r.served).toBe(false);
    expect(r.why).toMatch(/open_network is off/);
  });

  it("is given its port and its step only in the host-access variants", () => {
    expect(VARIANT_PORT).toBe(BROWSER_PORT);
    const repo = join(__dirname, "..", "..", "templates", "workflows");
    for (const role of ["builder", "verifier"]) {
      const host = readFileSync(join(repo, `factory-role-${role}-host.md`), "utf8");
      const base = readFileSync(join(repo, `factory-role-${role}.md`), "utf8");
      expect(host).toContain("run: bsf browser serve");
      expect(host).toContain(`, ${BROWSER_PORT}]`);
      expect(base).not.toContain("bsf browser serve");
      expect(hostVariant(base, role)).toBe(host);
    }
    expect(readFileSync(join(repo, "factory-setup-walkthrough.md"), "utf8")).toContain("run: bsf browser serve");
  });
});

describe("names the sandbox supplies do not wait for a person", () => {
  it("counts self, service, stub and inert entries, and a test credential whose secret is stored", async () => {
    const { providedNames, buildWait } = await import("../src/commands/env-state.js");
    const env = [
      { name: "APP_URL", kind: "self", value: "http://localhost:3000" },
      { name: "DATABASE_URL", kind: "service", value: "postgres://x" },
      { name: "STRIPE_KEY", kind: "test_mode", secret: "STRIPE_TEST_KEY" },
      { name: "MAIL_KEY", kind: "test_mode", secret: "MAIL_TEST_KEY" },
      { name: "ANALYTICS_ID", kind: "inert", value: "x" },
    ];
    const keys = new Set(["STRIPE_TEST_KEY"]);
    const provided = providedNames(env, keys);
    expect([...provided].sort()).toEqual(["ANALYTICS_ID", "APP_URL", "DATABASE_URL", "STRIPE_KEY"]);
    const scan = { names: new Map([["DATABASE_URL", "db.ts:1"], ["MAIL_KEY", "mail.ts:2"]]), dynamic: [], signIn: [] };
    const wait = buildWait(scan as never, { fake: [], ignore: [], replace: [], skipped_sign_in: [] }, keys, [], provided);
    expect(wait.names.map((n) => `${n.name}:${n.decision}`)).toEqual(["DATABASE_URL:sandbox", "MAIL_KEY:missing"]);
    expect(wait.waiting).toBe(1);
  });
});

describe("the address both sides use for the runner", () => {
  // Live boot 47205542749: mapping host.docker.internal to 127.0.0.1 on the
  // runner reached the agent's container through its hosts file, where
  // 127.0.0.1 is the container, and the app was refused there.
  it("is the docker bridge's address, never loopback", () => {
    expect(bridgeAddress(() => "3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\       valid_lft forever")).toBe("172.17.0.1");
    expect(bridgeAddress(() => "3: docker0    inet 10.9.0.1/24 brd 10.9.0.255 scope global docker0")).toBe("10.9.0.1");
    expect(bridgeAddress(() => "inet 127.0.0.1/8")).toBe("172.17.0.1");
    expect(bridgeAddress(() => { throw new Error("no docker0"); })).toBe("172.17.0.1");
  });
});
