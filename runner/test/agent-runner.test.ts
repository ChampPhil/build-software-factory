import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import {
  runAgentSession,
  assertCleanAgentEnv,
  buildAgentEnv,
  readBuilderResult,
  readVerifierResult,
  sealSessionBlob,
  unsealSessionBlob,
} from "../src/isolate/agent-runner.js";

describe("agent-runner isolation and parsing", () => {
  it("strips host secrets and enforces proxy-only credentials", () => {
    const env = buildAgentEnv({
      baseEnv: {
        PATH: "/usr/bin",
        ANTHROPIC_API_KEY: "sk-ant-real-secret-12345",
        GITHUB_TOKEN: "ghp_real_token_99999",
        FACTORY_APP_PRIVATE_KEY: "-----BEGIN RSA-----",
        NODE_OPTIONS: "--require=/evil.js",
        SAFE_VAR: "hello",
      },
      homeDir: "/tmp/bsf-home",
      proxyUrl: "http://127.0.0.1:41234",
      proxyToken: "bsf-tok-0123456789abcdef0123456789abcdef",
      outDir: "/tmp/bsf-out",
    });

    expect(env["GITHUB_TOKEN"]).toBeUndefined();
    expect(env["FACTORY_APP_PRIVATE_KEY"]).toBeUndefined();
    expect(env["NODE_OPTIONS"]).toBeUndefined();
    expect(env["ANTHROPIC_API_KEY"]).toBe("bsf-tok-0123456789abcdef0123456789abcdef");
    expect(env["SAFE_VAR"]).toBe("hello");
    expect(() => assertCleanAgentEnv(env, ["sk-ant-real-secret-12345", "ghp_real_token_99999"])).not.toThrow();

    expect(() => assertCleanAgentEnv({ ...env, LEAKED: "sk-ant-real-secret-12345" }, ["sk-ant-real-secret-12345"])).toThrow(/Forbidden secret/);
  });

  it("reads minimal builder and verifier outputs from result.json or fenced fallback", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-agent-test-"));
    try {
      writeFileSync(join(dir, "result.json"), JSON.stringify({ complete: true, report: "Added waitlist endpoint." }));
      const b = readBuilderResult(dir, "");
      expect(b.complete).toBe(true);
      expect(b.report).toContain("waitlist");

      rmSync(join(dir, "result.json"));
      const v = readVerifierResult(dir, "```json\n{\"verdict\":\"pass\",\"winner\":\"B\",\"breakdown\":\"All checks passed.\"}\n```");
      expect(v.verdict).toBe("pass");
      expect(v.winner).toBe("B");
      expect(v.breakdown).toContain("All checks passed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("seals and unseals compressed session blobs with AES-256-GCM for public repos", () => {
    const raw = Buffer.from("{\"session_id\":\"sess_1\",\"text\":\"private reasoning\"}\n", "utf8");
    const secret = "-----BEGIN PRIVATE KEY-----\ntest-key-material\n-----END PRIVATE KEY-----";
    const sealed = sealSessionBlob(raw, secret);
    expect(sealed.subarray(0, 8).toString("ascii")).toBe("BSFENC1\0");
    expect(sealed.toString("utf8")).not.toContain("private reasoning");
    expect(() => unsealSessionBlob(sealed)).toThrow(/encrypted/);
    expect(unsealSessionBlob(sealed, secret).toString("utf8")).toBe(raw.toString("utf8"));

    // Unencrypted gzip mode (private repos)
    const plainGz = sealSessionBlob(raw);
    expect(unsealSessionBlob(plainGz).toString("utf8")).toBe(raw.toString("utf8"));
  });

  describe("thinking summaries", () => {
    async function argvFor(showThinking: boolean | undefined): Promise<string[]> {
      const dir = mkdtempSync(join(tmpdir(), "bsf-argv-"));
      try {
        const bin = join(dir, "fake-claude.mjs");
        writeFileSync(bin, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(dir, "argv.json"))}, JSON.stringify(process.argv.slice(2)));\n`);
        await runAgentSession({
          role: "builder", model: "m", prompt: "p", workspaceDir: dir, homeDir: dir, outDir: dir,
          proxyUrl: "http://127.0.0.1:1", proxyToken: "bsf-tok-0123456789abcdef0123456789abcdef", claudeBin: bin, timeoutMs: 20_000,
          ...(showThinking !== undefined ? { showThinking } : {}),
        });
        return JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")) as string[];
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }

    it("asks the tool to print thinking summaries when the run shows thinking", async () => {
      const a = await argvFor(true);
      expect(a.join(" ")).toContain("--thinking-display summarized");
    });

    it("does not ask when the run keeps thinking private", async () => {
      expect((await argvFor(false)).join(" ")).not.toContain("--thinking-display");
      expect((await argvFor(undefined)).join(" ")).not.toContain("--thinking-display");
    });
  });
});
