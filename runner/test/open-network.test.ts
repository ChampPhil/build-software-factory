import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNetworkAt } from "../src/lib/settings.js";

describe("the sandbox's network setting, read from a checkout", () => {
  const at = (yaml: string | null) => {
    const root = mkdtempSync(join(tmpdir(), "bsf-open-"));
    if (yaml !== null) {
      mkdirSync(join(root, ".factory", "definition"), { recursive: true });
      writeFileSync(join(root, ".factory", "definition", "factory.yaml"), yaml);
    }
    return root;
  };

  it("is open unless the owner turned it off", () => {
    expect(openNetworkAt(at(null))).toBe(true);
    expect(openNetworkAt(at("schema: factory/2\n"))).toBe(true);
    expect(openNetworkAt(at("sandbox:\n  open_network: true\n"))).toBe(true);
    expect(openNetworkAt(at("sandbox:\n  open_network: false\n"))).toBe(false);
    expect(openNetworkAt(at(":: not yaml"))).toBe(true);
  });
});

describe("the app's log beside the walkthrough's evidence", () => {
  it("keeps the end of the log and replaces every sandbox secret's value", async () => {
    const { appLogFor } = await import("../src/commands/sandbox.js");
    const dir = mkdtempSync(join(tmpdir(), "bsf-applog-"));
    const log = join(dir, "app.log");
    expect(appLogFor(log, "", 10)).toBeNull();
    writeFileSync(log, ["boot", "port 3000", "Stripe: Invalid API Key provided: sk_test_synthetic_123456", "POST /invoices/6 500"].join("\n"));
    const out = appLogFor(log, "STRIPE_SECRET_KEY=sk_test_synthetic_123456\nPORT=3000\n", 3) ?? "";
    expect(out).toContain("Invalid API Key provided: [redacted]");
    expect(out).not.toContain("sk_test_synthetic_123456");
    expect(out).toContain("port 3000");
    expect(out).not.toContain("boot");
  });
});

describe("the redaction list sandbox start leaves beside the app's log", () => {
  it("is used even when the secret is not in the step's environment", async () => {
    const { appLogFor, REDACT_FILE } = await import("../src/commands/sandbox.js");
    const dir = mkdtempSync(join(tmpdir(), "bsf-applog-"));
    writeFileSync(join(dir, "app.log"), "auth with whsec_live_abcdef failed\n");
    writeFileSync(join(dir, REDACT_FILE), JSON.stringify(["whsec_live_abcdef"]));
    expect(appLogFor(join(dir, "app.log"), "", 10)).toBe("auth with [redacted] failed\n");
  });
});
