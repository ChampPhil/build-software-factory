import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GuardrailList, PolicyConfig, SandboxRecipe } from "@bsf/shared";
import { detectLiveKey, SandboxSupervisor } from "../src/sandbox/supervisor.js";
import { computeSandboxCacheKey } from "../src/sandbox/image-cache.js";
import {
  checkDiffPolicy,
  renderGuardrailsMarkdown,
  runFormalGuardrails,
  runStaticGuardrails,
  scanDiffForSecrets,
  writeGuardrailsWithCopy,
} from "../src/guardrails/engine.js";

describe("repo-agnostic sandbox/2 corpus (CLI, library, API daemon, formal)", () => {
  it("runs a CLI/library repo with zero daemons and zero services", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-corpus-cli-"));
    try {
      writeFileSync(join(dir, "tool.mjs"), "console.log('hello-cli');\n");
      const recipe: SandboxRecipe = {
        schema: "sandbox/2",
        runs_on: "ubuntu-latest",
        setup: ["node -v"],
        services: [],
        daemons: [],
        checks: [{ name: "cli-run", command: "node tool.mjs" }],
        env: [{ name: "APP_MODE", value: "test", why: "test mode" }],
        egress: [],
        cache_inputs: ["tool.mjs"],
        caches: [],
      };
      const sup = new SandboxSupervisor(dir, recipe);
      await sup.runSetup();
      const res = await sup.runChecks(dir);
      expect(res.ok).toBe(true);
      expect(res.results[0]?.result.stdout).toContain("hello-cli");

      // Cache key changes when declared cache_inputs glob changes (zero hardcoded lockfiles)
      const k1 = computeSandboxCacheKey(dir, recipe);
      writeFileSync(join(dir, "tool.mjs"), "console.log('hello-cli-v2');\n");
      const k2 = computeSandboxCacheKey(dir, recipe);
      expect(k1).not.toBe(k2);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("starts a live HTTP daemon, waits for ready, redacts secrets, and rejects live keys", async () => {
    expect(detectLiveKey("STRIPE_KEY", "sk_live_1234567890abcdef1234")).toMatch(/Refusing live production/);

    const dir = mkdtempSync(join(tmpdir(), "bsf-corpus-api-"));
    try {
      writeFileSync(
        join(dir, "server.mjs"),
        `import http from "node:http";
const port = Number(process.env.PORT || 0);
const server = http.createServer((req, res) => {
  console.log("secret=" + process.env.TEST_SECRET);
  res.writeHead(200);
  res.end("ok");
});
server.listen(port, "127.0.0.1");
`,
      );
      const port = 34000 + Math.floor(Math.random() * 10000);
      const recipe: SandboxRecipe = {
        schema: "sandbox/2",
        runs_on: "ubuntu-latest",
        setup: [],
        services: [],
        daemons: [
          {
            name: "api",
            start: `node server.mjs`,
            ready: `node -e "fetch('http://127.0.0.1:${port}/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`,
            port,
            timeout_sec: 15,
          },
        ],
        checks: [
          {
            name: "health",
            command: `node -e "fetch('http://127.0.0.1:${port}/').then(r=>r.text()).then(t=>{if(t!=='ok')process.exit(1)})"`,
          },
        ],
        env: [
          { name: "PORT", value: String(port), why: "local api port" },
          { name: "TEST_SECRET", secret: "API_TEST_TOKEN", why: "test auth token" },
        ],
        egress: [],
        cache_inputs: [],
        caches: [],
      };
      const sup = new SandboxSupervisor(dir, recipe, { API_TEST_TOKEN: "tok_test_supersecret_999" });
      try {
        await sup.startDaemons(dir);
        const res = await sup.runChecks(dir);
        expect(res.ok).toBe(true);
        const logs = sup.logsOf("api");
        expect(logs).not.toContain("tok_test_supersecret_999");
        expect(logs).toContain("[redacted]");

        // Record sandbox_is_wrong edit
        sup.applyEdit("sandbox_is_wrong", "needs wider timeout", { TIMEOUT_MS: "5000" });
        expect(sup.recordedEdits).toHaveLength(1);
        expect(sup.currentRecipe.env.some((e) => e.name === "TIMEOUT_MS")).toBe(true);
      } finally {
        await sup.stopAll();
      }
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Windows sandbox may delay handle release on temp dirs until process exit
      }
    }
  });

  it("enforces all 4 guardrail kinds, seeded formal violation proof, full GUARDRAILS.md sync, and diff policy", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-corpus-guardrails-"));
    try {
      const list: GuardrailList = {
        schema: "guardrails/2",
        guardrails: [
          {
            id: "no-todo",
            kind: "static",
            status: "active",
            title: "No FIXME markers",
            why: "Avoid shipping unfinished work",
            paths: ["src/**"],
            command: `node -e "process.exit(0)"`,
            bad_example: "// FIXME",
            good_example: "// done",
          },
          {
            id: "formal-inv",
            kind: "formal",
            status: "active",
            title: "State machine invariant",
            why: "Prevents invalid transitions",
            paths: ["spec/**"],
            command: `node -e "process.exit(0)"`,
            seeded_violation_command: `node -e "process.exit(1)"`,
          },
          {
            id: "runtime-flow",
            kind: "runtime",
            status: "active",
            title: "Error banner visible",
            why: "Users need clear feedback",
            paths: ["src/**"],
            check: "Submit empty form and verify an error message renders.",
          },
          {
            id: "prose-clarity",
            kind: "prose",
            status: "active",
            title: "Plain English errors",
            why: "Readable for end users",
            paths: ["src/**"],
            rule: "Write user-facing errors in plain English without stack traces.",
          },
        ],
      };

      writeGuardrailsWithCopy(dir, list);
      expect(existsSync(join(dir, ".factory", "guardrails", "guardrails.yaml"))).toBe(true);
      const md = readFileSync(join(dir, ".factory", "guardrails", "GUARDRAILS.md"), "utf8");
      expect(md).toContain("No FIXME markers");
      expect(md).toContain("State machine invariant");
      expect(md).toContain("Error banner visible");
      expect(md).toContain("Plain English errors");
      expect(renderGuardrailsMarkdown(list)).toBe(md);

      const staticRes = await runStaticGuardrails(dir, ["src/app.ts"], list);
      expect(staticRes.ok).toBe(true);

      const formalRes = await runFormalGuardrails(dir, ["spec/machine.tla"], list);
      expect(formalRes.ok).toBe(true);
      expect(formalRes.ran).toBe(1);

      const policy: PolicyConfig = {
        schema: "policy/1",
        trust: { associations: ["OWNER"], accept_label: "factory:accepted" },
        paths: { definition: [".factory/definition/**"], guardrails: [".factory/guardrails/**"], protected: [".github/**", ".factory/definition/**"] },
        pipelines: {
          product_work: { may_change: ["code", "tests"] },
          gardening: { may_change: ["code", "tests"] },
          hardening: { may_change: ["code", "tests", "guardrails:tighten"] },
          definition: { may_change: ["definition", "guardrails", "code", "tests"], requires: "trusted_human_approval" },
          conflict: { may_change: ["code", "tests"] },
        },
      };
      expect(checkDiffPolicy(["src/a.ts"], "product_work", policy).ok).toBe(true);
      expect(checkDiffPolicy([".github/workflows/ci.yml"], "product_work", policy).ok).toBe(false);
      expect(checkDiffPolicy([".factory/guardrails/guardrails.yaml"], "hardening", policy).ok).toBe(true);
      expect(scanDiffForSecrets("+ const k = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz';", [])).toHaveLength(1);
      expect(scanDiffForSecrets("+ const env = 'sandbox';", ["sandbox"])).toHaveLength(0);
      expect(scanDiffForSecrets("+ const tok = 'live_tok_987654321';", ["live_tok_987654321"])).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
