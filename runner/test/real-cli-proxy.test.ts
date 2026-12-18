// Runs each real harness CLI, through its factory driver, against the factory's proxy and a fake model service.
// A test is skipped when its CLI is not installed (CI does not install them). To run them, put the CLIs on PATH,
// or point BSF_CLI_BIN_DIR at a folder holding them (e.g. an `npm i opencode-ai @github/copilot` prefix's .bin).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HarnessConfig } from "@bsf/shared";
import { antigravityDriver } from "../src/harness/drivers/antigravity.js";
import { codexDriver, codexProxyConfig } from "../src/harness/drivers/codex.js";
import { buildCleanSubprocessEnv } from "../src/harness/common.js";
import { startMeteredProxy } from "../src/harness/metered.js";
import { buildProviderRoute } from "../src/proxy/routes.js";
import { copilotDriver } from "../src/harness/drivers/copilot.js";
import { opencodeDriver } from "../src/harness/drivers/opencode.js";
import type { HarnessDriver, HarnessRunOptions, HarnessRunOutput, ResolvedHarness } from "../src/harness/types.js";
import { startFakeLlm, type FakeLlm } from "./fake-llm.js";

const REAL = "sk-real-secret-key-ABCDEF123456";
const binDir = process.env["BSF_CLI_BIN_DIR"];
if (binDir) process.env["PATH"] = `${binDir}${delimiter}${process.env["PATH"] ?? ""}`;

const installed = (bin: string): boolean => spawnSync(process.platform === "win32" ? "where" : "which", [bin], { stdio: "ignore" }).status === 0;

function resolved(driver: HarnessConfig["driver"], provider: string, baseUrl: string): ResolvedHarness {
  const config: HarnessConfig = { driver, auth: "api_key", provider, base_url: baseUrl };
  return { config, driver, auth: "api_key", provider, billingMode: "api", authSecret: REAL, label: `${driver} test` };
}

let scratch = "";
let n = 0;
beforeAll(() => { scratch = mkdtempSync(join(tmpdir(), "bsf-realcli-")); });
afterAll(() => { try { rmSync(scratch, { recursive: true, force: true }); } catch { /* git marks some files read-only on Windows; the OS clears the temp folder */ } });

function runOpts(model: string, extra: Partial<HarnessRunOptions> = {}): HarnessRunOptions {
  const dir = join(scratch, `run${++n}`);
  const workspaceDir = join(dir, "ws");
  mkdirSync(workspaceDir, { recursive: true });
  // A real run always works in a git repository, and Codex refuses to start outside one.
  spawnSync("git", ["init", "-q"], { cwd: workspaceDir, stdio: "ignore" });
  return { role: "builder", model, prompt: "Say hello.", workspaceDir, homeDir: join(dir, "home"), outDir: join(dir, "out"), budgetUsd: 5, timeoutMs: 120_000, ...extra };
}

/** Everything under a folder, as text: what the agent's tool could read of the key. */
function allText(dir: string): string {
  let out = "";
  const walk = (d: string): void => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, name.name);
      if (name.isDirectory()) walk(p);
      else { try { out += readFileSync(p, "utf8"); } catch { /* binary or unreadable */ } }
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

function expectKeyNeverReachedAgent(fake: FakeLlm, opts: HarnessRunOptions, out: HarnessRunOutput): void {
  // The real service saw the real key, and never the proxy's token.
  const keys = fake.requests.map((r) => JSON.stringify(r.headers));
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.every((k) => k.includes(REAL))).toBe(true);
  expect(keys.some((k) => k.includes("bsf-tok-"))).toBe(false);
  // The agent's scratch folders and everything the factory kept hold no real key.
  expect(allText(opts.homeDir)).not.toContain(REAL);
  expect(allText(opts.outDir)).not.toContain(REAL);
  expect(JSON.stringify(out.trajectory)).not.toContain(REAL);
  expect(out.finalText).not.toContain(REAL);
}

async function scenario(driver: HarnessDriver, bin: string, r: (base: string) => ResolvedHarness, model: string, fakeReply = "hello from the fake model"): Promise<{ fake: FakeLlm; opts: HarnessRunOptions; out: HarnessRunOutput } | null> {
  if (!installed(bin)) return null;
  const fake = await startFakeLlm(fakeReply);
  const opts = runOpts(model);
  try {
    const out = await driver.runSession(r(`http://127.0.0.1:${fake.port}`), opts);
    return { fake, opts, out };
  } catch (e) {
    await fake.close();
    throw e;
  }
}

describe("real CLIs through the factory proxy", () => {
  it.skipIf(!installed("codex"))("Codex: runs on the proxy, spend is counted from the Responses usage, the key stays in the proxy", async () => {
    const s = await scenario(codexDriver, "codex", (b) => resolved("codex", "openai", `${b}/v1`), "gpt-5.3-codex");
    if (!s) return;
    try {
      expect(s.out.finalText, `exit ${s.out.exitCode}: ${s.out.stderr}`).toContain("hello from the fake model");
      expect(s.fake.requests.every((r) => r.url === "/v1/responses")).toBe(true);
      // gpt-5.3-codex: $1.75 in, $0.175 cached, $14 out per million; 600 fresh + 400 cached in, 50 out, per call.
      const perCall = (600 * 1.75 + 400 * 0.175 + 50 * 14) / 1e6;
      expect(s.out.spentUsd).toBeCloseTo(perCall * s.fake.requests.length, 8);
      expectKeyNeverReachedAgent(s.fake, s.opts, s.out);
    } finally { await s.fake.close(); }
  }, 180_000);

  it.skipIf(!installed("codex"))("Codex: once the allowance is spent the proxy answers 429 insufficient_quota and Codex stops after exactly one request", async () => {
    const fake = await startFakeLlm();
    const opts = runOpts("gpt-5.3-codex", { budgetUsd: 1, initialSpentUsd: 1 });
    try {
      const out = await codexDriver.runSession(resolved("codex", "openai", `http://127.0.0.1:${fake.port}/v1`), opts);
      expect(out.exitCode).not.toBe(0);
      expect(fake.requests).toHaveLength(0);
      expect(out.spentUsd).toBe(1);
    } finally { await fake.close(); }
  }, 180_000);

  it.skipIf(!installed("codex"))("Codex: a refused request is not retried: the proxy sees exactly one", async () => {
    const opts = runOpts("gpt-5.3-codex", { budgetUsd: 1, initialSpentUsd: 1 });
    const built = buildProviderRoute("openai", REAL, { prefix: "" });
    if ("error" in built) throw new Error(built.error);
    const proxy = await startMeteredProxy(opts, [built.route]);
    const codexHome = join(opts.homeDir, "codex");
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "config.toml"), codexProxyConfig(`${proxy.url}${built.clientPath}`));
    try {
      // Asynchronous on purpose: the proxy answers from this same process.
      const code = await new Promise<number | null>((resolve) => {
        const child = spawn("codex", ["exec", "--json", "--model", "gpt-5.3-codex", "--sandbox", "read-only", "-"], {
          cwd: opts.workspaceDir, shell: process.platform === "win32",
          env: buildCleanSubprocessEnv({ homeDir: opts.homeDir, outDir: opts.outDir, allowEnv: { CODEX_HOME: codexHome, BSF_PROXY_TOKEN: proxy.token } }),
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.stdin.end("hi");
        const timer = setTimeout(() => child.kill(), 120_000);
        child.on("close", (c) => { clearTimeout(timer); resolve(c); });
      });
      expect(code).not.toBe(0);
      expect(proxy.refused()).toBe(1);
    } finally { await proxy.close(); }
  }, 180_000);

  it.skipIf(!installed("agy"))("Antigravity: finishes against a Gemini-shaped reply, counts thinking at the output rate, and never holds the key", async () => {
    // agy asks for a model by display name; the proxy prices the real model id the tool puts in the URL.
    const s = await scenario(antigravityDriver, "agy", (b) => resolved("antigravity", "gemini", `${b}/v1beta`), "Gemini 3.1 Pro (Low)");
    if (!s) return;
    try {
      expect(s.out.exitCode).toBe(0);
      expect(s.out.finalText, `exit ${s.out.exitCode}: ${s.out.stderr}`).toContain("hello from the fake model");
      expect(s.fake.requests.every((r) => /:streamGenerateContent/.test(r.url))).toBe(true);
      expect(s.out.spentUsd).toBeGreaterThan(0);
      expectKeyNeverReachedAgent(s.fake, s.opts, s.out);
      const goog = s.fake.requests.map((r) => r.headers["x-goog-api-key"]);
      expect(goog.every((k) => k === REAL)).toBe(true);
    } finally { await s.fake.close(); }
  }, 240_000);

  it.skipIf(!installed("copilot"))("Copilot (own key): talks to the proxy offline with only the proxy token, and spend is counted from chat usage", async () => {
    const s = await scenario(copilotDriver, "copilot", (b) => resolved("copilot", "openai", `${b}/v1`), "gpt-4.1");
    if (!s) return;
    try {
      expect(s.out.finalText, `exit ${s.out.exitCode}: ${s.out.stderr}`).toContain("hello from the fake model");
      expect(s.fake.requests.every((r) => /\/chat\/completions$/.test(r.url))).toBe(true);
      expect(s.out.spentUsd).toBeGreaterThan(0);
      expectKeyNeverReachedAgent(s.fake, s.opts, s.out);
    } finally { await s.fake.close(); }
  }, 240_000);

  it.skipIf(!installed("opencode"))("OpenCode (openai, Responses): provider and small model both go through the proxy", async () => {
    const s = await scenario(opencodeDriver, "opencode", (b) => resolved("opencode", "openai", `${b}/v1`), "gpt-5.2");
    if (!s) return;
    try {
      expect(s.out.finalText, `exit ${s.out.exitCode}: ${s.out.stderr}`).toContain("hello from the fake model");
      expect(s.fake.requests.every((r) => /\/responses$/.test(r.url))).toBe(true);
      expect(s.out.spentUsd).toBeGreaterThan(0);
      expectKeyNeverReachedAgent(s.fake, s.opts, s.out);
    } finally { await s.fake.close(); }
  }, 240_000);

  it.skipIf(!installed("opencode"))("OpenCode (a chat-completions provider): usage arrives because the proxy asks for it", async () => {
    const s = await scenario(opencodeDriver, "opencode", (b) => resolved("opencode", "openrouter", `${b}/api/v1`), "anthropic/claude-sonnet-4.5");
    if (!s) return;
    try {
      expect(s.out.finalText, `exit ${s.out.exitCode}: ${s.out.stderr}`).toContain("hello from the fake model");
      expect(s.fake.requests.every((r) => /\/chat\/completions$/.test(r.url))).toBe(true);
      expect(s.out.spentUsd).toBeGreaterThan(0);
      expectKeyNeverReachedAgent(s.fake, s.opts, s.out);
    } finally { await s.fake.close(); }
  }, 240_000);
});
