/**
 * sandbox-enhancements.test.ts — tests for sandbox runtime hardening,
 * full outbound role egress, terminal API-limit halt, compound test commands,
 * local-first boot workflow, and local-only correction mining.
 */

import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import {
  agentEnv,
  dockerRunArgs,
  httpProbe,
  needsHost,
  startSandbox,
  stripHostSecrets,
  RUNTIME_ENV,
  type SandboxManifest,
} from "../src/commands/sandbox.js";
import { thinnerTest } from "../src/commands/boot-checks.js";
import { detectTerminalApiError } from "../src/commands/setup-steps.js";
import { assembleMine } from "../src/commands/mine-classify.js";
import { validate } from "../src/lib/schema.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const BASE_MANIFEST: SandboxManifest = {
  schema: "sandbox/1",
  tier: "renders",
  commands: { install: null, build: null, run: null, test: null },
  env: [],
  services: [],
};

describe("dockerRunArgs and schema services[].command / entrypoint", () => {
  it("rejects values that cannot occupy the Docker image position", () => {
    const service = { name: "test-db", image: "postgres:16", port: 5432, why: "Use a test database" };
    expect(dockerRunArgs(service)).toContain(service.image);
    expect(() => dockerRunArgs({ ...service, image: "-invalid" })).toThrow(/container image reference/);
    expect(() => dockerRunArgs({ ...service, image: "unexpected separator" })).toThrow(/container image reference/);
  });

  it("passes optional entrypoint and command arguments to docker run", () => {
    const args = dockerRunArgs({
      name: "minio",
      image: "minio/minio:latest",
      port: 9000,
      env: { MINIO_ROOT_USER: "minioadmin" },
      entrypoint: "/usr/bin/docker-entrypoint.sh",
      command: ["server", "/data"],
      why: "S3-compatible object storage",
    });
    expect(args).toEqual([
      "run",
      "-d",
      "--rm",
      "--name",
      "bsf-minio",
      "-p",
      "127.0.0.1:9000:9000",
      "-e",
      "MINIO_ROOT_USER=minioadmin",
      "--entrypoint",
      "/usr/bin/docker-entrypoint.sh",
      "minio/minio:latest",
      "server",
      "/data",
    ]);
  });

  it("validates manifests declaring services[].command and services[].entrypoint", () => {
    const doc = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: null, build: null, run: "npm start", test: "npm test" },
      app_url: "http://localhost:3000/",
      env: [],
      services: [
        {
          name: "minio",
          image: "minio/minio:latest",
          port: 9000,
          command: ["server", "/data"],
          why: "S3 storage",
        },
      ],
      egress: [],
      stubs: [],
      capabilities: { exercised: ["upload"], not_exercised: [] },
      episode: [{ attempt: 1, tried: "boot with minio", observed: "port 9000 opened" }],
      frozen_at: "2026-11-29T00:00:00Z",
    };
    const res = validate("sandbox", doc);
    expect(res.ok, res.ok ? "" : res.errors.map((e) => `${e.path}: ${e.message}`).join("\n")).toBe(true);
  });
});

describe("httpProbe error diagnostics", () => {
  it("returns HTTP status and elapsed ms when the server answers", async () => {
    const srv = createServer((_req, res) => {
      res.writeHead(200);
      res.end("ok");
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    try {
      const probe = await httpProbe(`http://127.0.0.1:${port}/`);
      expect(probe.status).toBe(200);
      expect(probe.error).toBeNull();
      expect(probe.elapsedMs).toBeGreaterThanOrEqual(0);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("captures ECONNREFUSED instead of returning a silent null", async () => {
    const srv = createServer();
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const addr = srv.address();
    const port = typeof addr === "object" && addr !== null ? addr.port : 0;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    const probe = await httpProbe(`http://127.0.0.1:${port}/`);
    expect(probe.status).toBeNull();
    expect(probe.error).toMatch(/ECONNREFUSED|TypeError|fetch failed/i);
  });
});

describe("host/agent environment secret boundary", () => {
  const secretManifest: SandboxManifest = {
    ...BASE_MANIFEST,
    env: [
      { name: "DATABASE_URL", kind: "service", value: "postgresql://u:p@127.0.0.1:5432/app", why: "db" },
      { name: "NEXT_PUBLIC_APP_URL", kind: "self", value: "http://localhost:3000", why: "origin" },
      { name: "CLERK_SECRET_KEY", kind: "test_mode", secret: "CLERK_SECRET_KEY", why: "clerk dev key" },
      { name: "OPENAI_API_KEY", kind: "test_mode", secret: "OPENAI_API_KEY", why: "openai key" },
    ],
    services: [{ name: "db", image: "postgres:16", port: 5432, why: "db" }],
  };

  it("forces needsHost(manifest) whenever secret or test_mode variables exist", () => {
    expect(needsHost(BASE_MANIFEST)).toBe(false);
    expect(
      needsHost({
        ...BASE_MANIFEST,
        env: [{ name: "CLERK_SECRET_KEY", kind: "test_mode", secret: "CLERK_SECRET_KEY", why: "auth" }],
      }),
    ).toBe(true);
  });

  it("strips secret-backed and test_mode variables from agentEnv while rewriting service ports", () => {
    const full = {
      DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/app",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      CLERK_SECRET_KEY: "sk_test_super_secret",
      OPENAI_API_KEY: "sk-proj-super-secret",
    };
    const stripped = stripHostSecrets(secretManifest, full);
    expect(stripped["CLERK_SECRET_KEY"]).toBeUndefined();
    expect(stripped["OPENAI_API_KEY"]).toBeUndefined();
    expect(stripped["NEXT_PUBLIC_APP_URL"]).toBe("http://localhost:3000");

    const forAgent = agentEnv(secretManifest, full);
    expect(forAgent["CLERK_SECRET_KEY"]).toBeUndefined();
    expect(forAgent["OPENAI_API_KEY"]).toBeUndefined();
    expect(forAgent["DATABASE_URL"]).toBe("postgresql://u:p@host.docker.internal:8788/app");
    expect(forAgent["NEXT_PUBLIC_APP_URL"]).toBe("http://localhost:3000");
  });

  it("gives the agent only what the manifest declares, never what the runner added for itself", () => {
    const full = {
      DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/app",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      CLERK_SECRET_KEY: "sk_test_super_secret",
      NODE_EXTRA_CA_CERTS: "/home/runner/work/_temp/bsf-stubs/ca.crt",
      SSL_CERT_FILE: "/home/runner/work/_temp/bsf-stubs/bundle.crt",
      REQUESTS_CA_BUNDLE: "/home/runner/work/_temp/bsf-stubs/bundle.crt",
      CURL_CA_BUNDLE: "/home/runner/work/_temp/bsf-stubs/bundle.crt",
      PATH: "/usr/bin",
      RUNNER_TEMP: "/home/runner/work/_temp",
    };
    const forAgent = agentEnv(secretManifest, full);
    expect(Object.keys(forAgent).sort()).toEqual(
      ["BSF_BROWSER_PORT", "BSF_CONTROL_URL", "DATABASE_URL", "NEXT_PUBLIC_APP_URL"].sort(),
    );
    expect(forAgent["DATABASE_URL"]).toBe("postgresql://u:p@host.docker.internal:8788/app");
  });

  it("keeps test_mode secrets out of workspace .runtime.env when keepSecretsOffWorkspace is true", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-secret-split-"));
    mkdirSync(join(dir, ".factory/sandbox"), { recursive: true });
    const manifest = {
      schema: "sandbox/1",
      tier: "static",
      commands: { install: null, build: null, run: null, test: null },
      env: [
        { name: "APP_MODE", kind: "self", value: "sandbox", why: "mode" },
        { name: "CLERK_SECRET_KEY", kind: "test_mode", secret: "CLERK_SECRET_KEY", why: "auth" },
      ],
      services: [],
      egress: [],
      stubs: [],
      capabilities: { exercised: [], not_exercised: [] },
      episode: [{ attempt: 1, tried: "start sandbox", observed: "secrets stripped from workspace" }],
      frozen_at: "2026-11-29T00:00:00Z",
    };
    writeFileSync(join(dir, ".factory/sandbox/manifest.json"), JSON.stringify(manifest, null, 2));
    const started = await startSandbox({
      root: dir,
      workspace: dir,
      secretBlob: "CLERK_SECRET_KEY=sk_test_do_not_write_to_workspace\n",
      keepSecretsOffWorkspace: true,
      log: () => {},
    });
    expect(started.resolvedEnv["CLERK_SECRET_KEY"]).toBe("sk_test_do_not_write_to_workspace");
    expect(started.envNames).toEqual(["APP_MODE"]);
    const disk = readFileSync(join(dir, RUNTIME_ENV), "utf8");
    expect(disk).toContain("APP_MODE='sandbox'");
    expect(disk).not.toContain("CLERK_SECRET_KEY");
    expect(disk).not.toContain("sk_test_do_not_write_to_workspace");
  });
});

describe("thinnerTest compound multi-suite commands", () => {
  it("accepts pytest chained with a subshell npm test", () => {
    expect(thinnerTest(["pytest", "vitest run"], "pytest && (cd vibecoding-for-marketing-frontend && npm test)")).toBeNull();
    expect(thinnerTest(["vitest run"], "(cd frontend && pnpm run test)")).toBeNull();
  });

  it("still rejects filtered or narrowed test commands", () => {
    expect(thinnerTest(["pytest", "vitest run"], "pytest && (cd frontend && npm test -- --grep auth)")).not.toBeNull();
    expect(thinnerTest(["pytest"], "pytest -k smoke")).not.toBeNull();
  });
});

describe("detectTerminalApiError", () => {
  it("detects Anthropic 400 usage limit errors from _agent-diag logs", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-api-err-"));
    mkdirSync(join(dir, "_agent-diag"), { recursive: true });
    writeFileSync(
      join(dir, "_agent-diag/agent-stdio.log"),
      '{"type":"result","result":"API Error: 400 You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC."}\n',
    );
    const err = detectTerminalApiError(dir);
    expect(err).not.toBeNull();
    expect(err).toContain("API Error: 400");
    expect(err).toContain("2026-12-01");
  });

  it("returns null when no diagnostic error exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-api-ok-"));
    expect(detectTerminalApiError(dir)).toBeNull();
  });
});

describe("local-only mine-corrections message", () => {
  it("instructs writing classes.json without telling the user to set ANTHROPIC_API_KEY", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-mine-msg-"));
    const res = await assembleMine({
      session: { available: false, corrections: [], searched: 0, note: "none" },
      clear: [],
      pending: [{ id: "f1", source: "fix_commit", text: "fix: avoid raw sql", at: null, session: "git:abc" }],
      counts: { session_searches: 0, reverts: 0, fixes: 1, reviews: 0, bugs: 0, prose: 0 },
      notes: [],
      out: join(dir, "guardrails.yaml"),
      reportPath: join(dir, "mining-report.json"),
      now: "2026-11-29T00:00:00Z",
    });
    expect(res.code).toBe(2);
    const text = res.lines.join("\n");
    expect(text).toContain("--classes");
    expect(text).not.toContain("ANTHROPIC_API_KEY");
  });
});

describe("full outbound egress templates & local-first boot workflow", () => {
  it("gives builder and verifier a baseline ecosystem list, not a match-all domain", () => {
    for (const role of ["builder", "builder-host", "verifier", "verifier-host"]) {
      const raw = readFileSync(join(ROOT, `templates/workflows/factory-role-${role}.md`), "utf8");
      const m = /^---\n([\s\S]*?)\n---/.exec(raw);
      expect(m?.[1]).toBeDefined();
      const fm = parseYaml(m![1]!) as {
        strict?: boolean;
        network?: { allowed?: string[]; "allowed-input"?: boolean };
        sandbox?: { agent?: { id?: string } };
      };
      expect(fm.strict).toBe(true);
      expect(fm.network?.allowed).not.toContain("*");
      expect(fm.network?.["allowed-input"]).toBeUndefined();
      expect(fm.sandbox?.agent?.id).toBe("awf");
      expect(raw).not.toContain('- "*"');
      expect(raw).not.toContain("FACTORY_EGRESS_HOSTS");
    }
  });

  it("factory-setup-check.yml supports direct branch ref boot with --require-met and artifact upload", () => {
    const yml = readFileSync(join(ROOT, "templates/workflows/factory-setup-check.yml"), "utf8");
    expect(yml).toContain("ref:");
    expect(yml).toContain("bsf sandbox trial --candidate .factory/sandbox/manifest.json");
    expect(yml).toContain("--require-met");
    expect(yml).toContain("name: setup-boot-trial");
    expect(yml).toContain("bsf setup boot");
  });

  it("SKILL.md and dashboard reflect local-first setup, grouped env names, and ~1 hour timescale", () => {
    const skill = readFileSync(join(ROOT, "skill/SKILL.md"), "utf8");
    // The agent boots with one command; dispatching and recording by hand is gone.
    expect(skill).toContain("bsf setup boot");
    expect(skill).not.toContain("bsf setup record-boot --stage");
    expect(skill).toContain("list\n   every variable name under its group");
    expect(skill).toContain("about an hour");
    expect(skill).toContain("gh aw compile");
    expect(skill).toContain("bsf sandbox check --file .factory/sandbox/manifest.json");
    const install = readFileSync(join(ROOT, "dashboard/components/install-skill.tsx"), "utf8");
    const landing = readFileSync(join(ROOT, "dashboard/components/landing.tsx"), "utf8");
    expect(install).toContain("About an hour");
    expect(landing).toContain("about an hour");
  });

  it("bsf sandbox check catches defeatist manifests and unused env keys locally before GitHub dispatch", () => {
    const cli = join(ROOT, "runner/dist/cli.js");
    const dir = mkdtempSync(join(tmpdir(), "bsf-check-cli-"));
    writeFileSync(join(dir, "app.ts"), "const k = process.env.ACME_DEV_KEY;\n");
    writeFileSync(join(dir, "env-names.txt"), "ACME_DEV_KEY\n");
    const manifestPath = join(dir, "manifest.json");
    const baseManifest = {
      schema: "sandbox/1",
      tier: "renders",
      tier_reason: "External APIs cannot run offline.",
      commands: { install: "true", build: "true", run: "node app.mjs", test: "true" },
      app_url: "http://localhost:3000",
      env: [{ name: "ACME_DEV_KEY", kind: "inert", value: "dummy", why: "not exercised" }],
      services: [],
      egress: [],
      stubs: [],
      dropped: [],
      capabilities: { exercised: ["home"], not_exercised: [{ what: "API", why: "No provider keys or egress" }] },
      episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
      frozen_at: "2026-11-30T00:00:00Z",
    };
    writeFileSync(manifestPath, JSON.stringify(baseManifest, null, 2));

    let failed = false;
    let stderr = "";
    try {
      execFileSync(process.execPath, [cli, "sandbox", "check", "--file", manifestPath, "--env-names", join(dir, "env-names.txt")], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      failed = true;
      stderr = String((err as { stderr?: Buffer | string }).stderr ?? "");
    }
    expect(failed).toBe(true);
    expect(stderr).toContain("ACME_DEV_KEY");
    expect(stderr).toContain("cannot run offline");

    // Clean high-fidelity manifest passes pre-flight
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          ...baseManifest,
          tier_reason: null,
          env: [{ name: "ACME_DEV_KEY", kind: "test_mode", secret: "ACME_DEV_KEY", why: "real dev key" }],
          capabilities: { exercised: ["home", "api"], not_exercised: [] },
        },
        null,
        2,
      ),
    );
    const okOut = execFileSync(process.execPath, [cli, "sandbox", "check", "--file", manifestPath, "--env-names", join(dir, "env-names.txt")], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(okOut).toContain("valid sandbox manifest, tier renders");
  });

  it("expands host-access workflow ports to 6 forwarded services (8788-8793)", () => {
    for (const file of [
      "templates/workflows/factory-role-builder-host.md",
      "templates/workflows/factory-role-verifier-host.md",
    ]) {
      const raw = readFileSync(join(ROOT, file), "utf8");
      expect(raw).toContain("8793");
    }
  });
});
