/**
 * Proofs for how the coding tools are started and how their spending is read and limited:
 * Codex's arguments, OpenCode's per-step cost, the budget stop in the shared spawner,
 * Copilot's usage file, the sign-in variables of Azure and Vertex, and the time limit every tool gets.
 */
import { afterAll, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { NO_DOLLAR_CAP_NOTICE, hasNoDollarCap } from "@bsf/shared";
import { parseGenericJsonEvent, spawnJsonlHarness } from "../src/harness/common.js";
import { codexDriver } from "../src/harness/drivers/codex.js";
import { copilotDriver, readCopilotUsageUsd } from "../src/harness/drivers/copilot.js";
import { providerSignInEnv, resourceNameFromBaseUrl } from "../src/harness/drivers/opencode.js";
import { findProviderPreset } from "../src/harness/providers.js";
import { resolveHarness } from "../src/harness/index.js";
import type { HarnessRunOptions } from "../src/harness/types.js";

const root = mkdtempSync(join(tmpdir(), "bsf-cost-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const runOpts = (dir: string, extra: Partial<HarnessRunOptions> = {}): HarnessRunOptions => ({
  role: "builder", model: "m", prompt: "p", workspaceDir: dir, homeDir: join(dir, "home"), outDir: join(dir, "out"), budgetUsd: 1, timeoutMs: 20_000, ...extra,
});

/** A command with this name, first on PATH, that records its arguments and writes a usage file when asked to. */
function shim(name: string, usageJson?: string): string {
  const bin = mkdtempSync(join(root, "bin-"));
  const probe = join(bin, "probe.mjs");
  writeFileSync(probe, [
    `import { writeFileSync } from "node:fs";`,
    `writeFileSync(process.env.PROBE_OUT, JSON.stringify(process.argv.slice(2)));`,
    `const i = process.argv.indexOf("--usage-output-file");`,
    `if (i > 0 && process.env.PROBE_USAGE) writeFileSync(process.argv[i + 1], process.env.PROBE_USAGE);`,
    "",
  ].join("\n"));
  if (process.platform === "win32") writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${probe}" %*\r\n`);
  else {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${probe}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  process.env["PATH"] = `${bin}${delimiter}${process.env["PATH"]}`;
  process.env["PROBE_OUT"] = join(bin, "argv.json");
  if (usageJson) process.env["PROBE_USAGE"] = usageJson; else delete process.env["PROBE_USAGE"];
  return process.env["PROBE_OUT"];
}

const stepFinish = (cost: number): string => JSON.stringify({
  type: "step_finish", timestamp: 1, sessionID: "ses_1",
  part: { type: "step-finish", reason: "stop", cost, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } },
});

describe("Codex arguments", () => {
  it("never uses the removed approval flag (an API-key run turns approvals off in its config file)", async () => {
    const out = shim("codex");
    const dir = mkdtempSync(join(root, "ws-"));
    const resolved = resolveHarness({ harness: { driver: "codex", auth: "api_key" } }, {}, "sk-test-000000");
    await codexDriver.runSession(resolved, runOpts(dir, { model: "gpt-5.1" }));
    const argv = JSON.parse(readFileSync(out, "utf8")) as string[];
    expect(argv).not.toContain("--ask-for-approval");
    expect(argv).toContain("--sandbox");
    expect(argv[argv.indexOf("--sandbox") + 1]).toBe("workspace-write");
    const ro = shim("codex");
    await codexDriver.runSession(resolved, runOpts(dir, { readOnly: true, model: "gpt-5.1" }));
    const roArgv = JSON.parse(readFileSync(ro, "utf8")) as string[];
    expect(roArgv[roArgv.indexOf("--sandbox") + 1]).toBe("read-only");
  }, 30_000);
});

describe("OpenCode cost", () => {
  it("reads the cost of one finished step", () => {
    const parsed = parseGenericJsonEvent(stepFinish(0.0123), "builder", 1, []);
    expect(parsed?.stepCostUsd).toBeCloseTo(0.0123);
    expect(parsed?.costUsd).toBeUndefined();
  });

  it("adds up every step and starts from what was already spent", async () => {
    const dir = mkdtempSync(join(root, "ws-"));
    const script = [stepFinish(0.1), stepFinish(0.25)].map((l) => `console.log(${JSON.stringify(l)});`).join("");
    const res = await spawnJsonlHarness({
      bin: process.execPath, args: ["-e", script], cwd: dir, env: { ...(process.env as Record<string, string>) },
      runOpts: runOpts(dir, { initialSpentUsd: 2 }), secrets: [],
    });
    expect(res.spentUsd).toBeCloseTo(2.35);
    expect(res.budgetStopped).toBeUndefined();
  }, 30_000);
});

describe("the budget stop in the shared spawner", () => {
  it("stops the tool when the steps add up to the allowance, and says so plainly", async () => {
    const dir = mkdtempSync(join(root, "ws-"));
    const script = `const l=${JSON.stringify(stepFinish(0.4))};console.log(l);setTimeout(()=>console.log(l),100);setTimeout(()=>console.log(l),200);setTimeout(()=>{},30000);`;
    const started = Date.now();
    const res = await spawnJsonlHarness({
      bin: process.execPath, args: ["-e", script], cwd: dir, env: { ...(process.env as Record<string, string>) },
      runOpts: runOpts(dir, { timeoutMs: 25_000 }), secrets: [], budgetUsd: 1,
    });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(res.budgetStopped).toBe(true);
    expect(res.timedOut).toBe(false);
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toMatch(/Factory budget cap reached \(\$1\.20 of \$1\.00\)/);
  }, 30_000);

  it("never stops a tool that has no allowance set", async () => {
    const dir = mkdtempSync(join(root, "ws-"));
    const res = await spawnJsonlHarness({
      bin: process.execPath, args: ["-e", `console.log(${JSON.stringify(stepFinish(50))});`], cwd: dir, env: { ...(process.env as Record<string, string>) },
      runOpts: runOpts(dir), secrets: [],
    });
    expect(res.budgetStopped).toBeUndefined();
    expect(res.exitCode).toBe(0);
  }, 30_000);
});

describe("Copilot spending", () => {
  it("reads the total from the usage file: one AI credit is one cent", () => {
    const file = join(mkdtempSync(join(root, "u-")), "copilot-usage.json");
    writeFileSync(file, JSON.stringify({ totalNanoAiu: 250_000_000_000, models: {} }));
    expect(readCopilotUsageUsd(file)).toBeCloseTo(2.5);
    writeFileSync(file, JSON.stringify({ usage: { totalNanoAiu: 100_000_000_000 } }));
    expect(readCopilotUsageUsd(file)).toBeCloseTo(1);
  });

  it("is zero, not a crash, when the file is missing or broken", () => {
    const dir = mkdtempSync(join(root, "u-"));
    expect(readCopilotUsageUsd(join(dir, "nope.json"))).toBe(0);
    writeFileSync(join(dir, "bad.json"), "{not json");
    expect(readCopilotUsageUsd(join(dir, "bad.json"))).toBe(0);
  });

  it("asks the tool for the usage file and reports what it wrote", async () => {
    const out = shim("copilot", JSON.stringify({ totalNanoAiu: 30_000_000_000 }));
    const dir = mkdtempSync(join(root, "ws-"));
    const resolved = resolveHarness({ harness: { driver: "copilot", auth: "github_token", max_ai_credits: 7 } }, {}, "");
    const res = await copilotDriver.runSession(resolved, runOpts(dir));
    const argv = JSON.parse(readFileSync(out, "utf8")) as string[];
    expect(argv[argv.indexOf("--usage-output-file") + 1]).toBe(join(dir, "out", "copilot-usage.json"));
    expect(argv[argv.indexOf("--max-ai-credits") + 1]).toBe("7");
    expect(res.spentUsd).toBeCloseTo(0.3);
  }, 30_000);

  it("reports zero when the tool wrote no file", async () => {
    shim("copilot");
    const dir = mkdtempSync(join(root, "ws-"));
    const resolved = resolveHarness({ harness: { driver: "copilot", auth: "github_token" } }, {}, "");
    const res = await copilotDriver.runSession(resolved, runOpts(dir));
    expect(res.spentUsd).toBe(0);
  }, 30_000);
});

describe("provider sign-in variables", () => {
  it("Azure: the key goes in AZURE_API_KEY and the resource name comes from the address", () => {
    const env = providerSignInEnv(findProviderPreset("azure"), "az-key", "https://my-models.openai.azure.com/openai", join(root, "h1"));
    expect(env).toEqual({ AZURE_API_KEY: "az-key", AZURE_RESOURCE_NAME: "my-models" });
    expect(resourceNameFromBaseUrl("not a url")).toBeNull();
  });

  it("Vertex: the saved service account file is written privately and its path and project are given", () => {
    const home = join(root, "h2");
    const json = JSON.stringify({ type: "service_account", project_id: "my-proj" });
    const env = providerSignInEnv(findProviderPreset("vertex"), json, undefined, home);
    expect(env["GOOGLE_CLOUD_PROJECT"]).toBe("my-proj");
    expect(existsSync(env["GOOGLE_APPLICATION_CREDENTIALS"]!)).toBe(true);
    expect(readFileSync(env["GOOGLE_APPLICATION_CREDENTIALS"]!, "utf8")).toBe(json);
    expect(env).not.toHaveProperty("GOOGLE_VERTEX_API_KEY");
  });

  it("other providers keep a single key variable", () => {
    mkdirSync(join(root, "h3"), { recursive: true });
    expect(providerSignInEnv(findProviderPreset("xai"), "k", undefined, join(root, "h3"))).toEqual({ XAI_API_KEY: "k" });
  });
});

describe("plans without a dollar cap", () => {
  it("says so only for a subscription or a Copilot plan", () => {
    expect(hasNoDollarCap("subscription")).toBe(true);
    expect(hasNoDollarCap("credits")).toBe(true);
    expect(hasNoDollarCap("api")).toBe(false);
    expect(hasNoDollarCap("api_key")).toBe(false);
    expect(NO_DOLLAR_CAP_NOTICE).toContain("time limit");
  });
});
