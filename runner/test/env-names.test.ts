import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bootProblems,
  defeatistExcuseProblem,
  droppedComposeServicesProblem,
  namesFromBootLog,
  storeMarkerProblem,
  stubPolicyProblem,
  thinnerTest,
  unusedSandboxKeysProblem,
} from "../src/commands/boot-checks.js";
import { envCommand } from "../src/commands/env-command.js";
import { scanConfigNames } from "../src/commands/env-names.js";
import { buildWait, emptyDecisions } from "../src/commands/env-state.js";
import { looksLikePastedSecret } from "../src/lib/placeholders.js";
import type { SandboxManifest } from "../src/commands/sandbox.js";

describe("the configuration scan", () => {
  it("reads the same names from the same tree, and does not pause on a computed name", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), 'const key = process.env.CLERK_SECRET_KEY;\nconst dyn = process.env[name];\n');
    writeFileSync(join(root, ".env.example"), "CLERK_SECRET_KEY=\nUSER=\n");
    const once = scanConfigNames(root);
    const twice = scanConfigNames(root);
    const namesOf = (scan: { names: ReadonlyMap<string, string> }): string[] => [...scan.names.keys()].sort();
    expect(namesOf(once)).toEqual(namesOf(twice));
    expect(once.names.has("CLERK_SECRET_KEY")).toBe(true);
    expect(once.dynamic.length).toBe(1);
    const wait = buildWait(once, emptyDecisions(), new Set(["CLERK_SECRET_KEY"]), []);
    expect(wait.names.find((n) => n.name === "CLERK_SECRET_KEY")?.decision).toBe("use");
    expect(wait.names.some((n) => n.name === "USER")).toBe(true);
    expect(wait.waiting).toBe(1);
    expect(wait.names.some((n) => n.name === "PATH")).toBe(false);
  });

  it("does not hold a writer on PORT, the listen port the host sets", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-port-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "server.mjs"), "const port = Number(process.env.PORT ?? 3000);\nconst shown = process.env.NEXT_PUBLIC_SOME_KEY;\n");
    const wait = buildWait(scanConfigNames(root), emptyDecisions(), new Set(["NEXT_PUBLIC_SOME_KEY"]), []);
    expect(wait.names.some((n) => n.name === "PORT")).toBe(false);
    expect(wait.waiting).toBe(0);
  });

  it("does not read gitignored source, and does not read a non-code extension", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-gi-"));
    execFileSync("git", ["-C", root, "init", "-q"], { stdio: "pipe" });
    writeFileSync(join(root, ".gitignore"), "ignored.ts\nartifacts/\n*.png\n");
    writeFileSync(join(root, "app.ts"), "const a = process.env.FROM_APP;\n");
    writeFileSync(join(root, "ignored.ts"), "const b = process.env.FROM_IGNORED;\n");
    mkdirSync(join(root, "artifacts"));
    writeFileSync(join(root, "artifacts", "dump.ts"), "const c = process.env.FROM_ARTIFACTS;\n");
    writeFileSync(join(root, "notes.md"), "const d = process.env.FROM_MD;\n");
    execFileSync("git", ["-C", root, "add", "app.ts", ".gitignore"], { stdio: "pipe" });
    const names = new Set(scanConfigNames(root).names.keys());
    expect(names.has("FROM_APP")).toBe(true);
    expect(names.has("FROM_IGNORED")).toBe(false);
    expect(names.has("FROM_ARTIFACTS")).toBe(false);
    expect(names.has("FROM_MD")).toBe(false);
  });

  it("still finds names with a withFileTypes walk when git is absent", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-walk-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), "const key = process.env.WALK_SECRET;\n");
    writeFileSync(join(root, "shot.png"), "not code");
    writeFileSync(join(root, "readme.md"), "process.env.FROM_MD\n");
    const scan = scanConfigNames(root);
    expect(scan.names.has("WALK_SECRET")).toBe(true);
    expect(scan.names.has("FROM_MD")).toBe(false);
  });
});

describe("the boot checks", () => {
  it("refuses a thinner test and does not hardcode auth vendors in env-names scan", () => {
    expect(thinnerTest(["npm test", "pytest"], "npm test && pytest")).toBeNull();
    expect(thinnerTest(["pytest"], "pytest tests/one -k owned")).not.toBeNull();
    expect(looksLikePastedSecret("/api/backend/customer-workspaces/owned")).toBe(false);

    // env-names stays strictly vendor-agnostic: no hardcoded Clerk/Google/NextAuth table.
    const root = mkdtempSync(join(tmpdir(), "bsf-scan-novendors-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { "@clerk/nextjs": "5.0.0" } }));
    expect(scanConfigNames(root).signIn).toEqual([]);
  });

  it("sends a missing name back to the screen and validates stubs structurally without fake-key gates", () => {
    const named = namesFromBootLog("Error: API_SECRET_KEY is not set");
    expect(named.missing).toContain("API_SECRET_KEY");

    const root = mkdtempSync(join(tmpdir(), "bsf-stubs-"));
    mkdirSync(join(root, ".factory", "sandbox", "stubs"), { recursive: true });
    writeFileSync(join(root, ".factory", "sandbox", "stubs", "billing.mjs"), "// stub\n");

    const validStubManifest = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: "true", build: "true", run: "node server.mjs", test: "true" },
      app_url: "http://localhost:3000",
      env: [],
      services: [],
      stubs: [
        { name: "billing", path: "stubs/billing.mjs", hosts: ["api.billing.example"], port: 9100, start: "node stubs/billing.mjs" },
      ],
    } as unknown as SandboxManifest;
    expect(stubPolicyProblem(validStubManifest, root)).toEqual([]);

    const missingStart = {
      ...validStubManifest,
      stubs: [{ name: "billing", path: "stubs/billing.mjs", hosts: ["api.billing.example"] }],
    } as unknown as SandboxManifest;
    expect(stubPolicyProblem(missingStart, root).join("\n")).toContain("missing a runnable start command or port");

    const missingFile = {
      ...validStubManifest,
      stubs: [{ name: "missing", path: "stubs/nope.mjs" }],
    } as unknown as SandboxManifest;
    expect(stubPolicyProblem(missingFile, root).join("\n")).toContain("missing file");
  });

  it("enforces stack-agnostic database seeding without hardcoded database brand names", () => {
    const dbNoSeed = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: "true", build: "true", run: "true", test: "true" },
      app_url: "http://localhost:3000",
      env: [],
      services: [{ name: "acme-store", image: "acme/custom-db:2", port: 7777, ready: "port" }],
      dependencies: [{ name: "AcmeDB", kind: "database", stand_in: "service", probe: { path: "/api/health", signed_in: false }, why: "store" }],
    } as unknown as SandboxManifest;
    expect(storeMarkerProblem(dbNoSeed)).toContain("does not seed it");

    const dbSeedNoMarker = { ...dbNoSeed, commands: { ...dbNoSeed.commands, seed: "node seed.mjs" } } as unknown as SandboxManifest;
    expect(storeMarkerProblem(dbSeedNoMarker)).toContain("expect_text");

    const dbSeedWithMarker = {
      ...dbSeedNoMarker,
      dependencies: [{ name: "AcmeDB", kind: "database", stand_in: "service", probe: { path: "/api/health", signed_in: false, expect_text: "AcmeSeeded" }, why: "store" }],
    } as unknown as SandboxManifest;
    expect(storeMarkerProblem(dbSeedWithMarker)).toBeNull();
  });

  it("rejects recipes that ignore or downgrade available FACTORY_SANDBOX_ENV keys read by the repo", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-unused-keys-"));
    writeFileSync(join(root, "app.ts"), "const a = process.env.ACME_AI_KEY;\nconst b = process.env.ACME_PAY_KEY;\n");
    const secret = {
      ACME_AI_KEY: "test_ai_key_123",
      ACME_PAY_KEY: "test_pay_key_456",
      LOCAL_DB: "http://127.0.0.1:5432",
      UNREFERENCED_KEY: "not_in_repo_code",
    };

    const defeatist = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: "true", build: "true", run: "true", test: "true" },
      app_url: "http://localhost:3000",
      env: [
        { name: "ACME_AI_KEY", kind: "inert", value: "fake", why: "not exercised" },
      ],
      services: [],
    } as unknown as SandboxManifest;
    const problem = unusedSandboxKeysProblem(defeatist, root, secret);
    expect(problem).toContain("ACME_AI_KEY");
    expect(problem).toContain("ACME_PAY_KEY");
    expect(problem).not.toContain("LOCAL_DB");
    expect(problem).not.toContain("UNREFERENCED_KEY");

    const wired = {
      ...defeatist,
      env: [
        { name: "ACME_AI_KEY", kind: "test_mode", secret: "ACME_AI_KEY", why: "real dev key" },
        { name: "ACME_PAY_KEY", kind: "test_mode", secret: "ACME_PAY_KEY", why: "real test key" },
      ],
    } as unknown as SandboxManifest;
    expect(unusedSandboxKeysProblem(wired, root, secret)).toBeNull();
  });

  it("enforces Compose service & worker parity structurally via YAML topology (zero hardcoded image names)", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-compose-"));
    mkdirSync(join(root, "deployment"), { recursive: true });
    writeFileSync(
      join(root, "deployment", "docker-compose.yml"),
      [
        "services:",
        "  web:",
        "    build: .",
        "    ports: ['3000:3000']",
        "  acme-store:",
        "    image: acme/store:4",
        "    ports: ['7432:7432']",
        "  acme-broker:",
        "    image: acme/broker:1",
        "    ports: ['8288:8288']",
        "  acme-init:",
        "    image: acme/cli:1",
        "    entrypoint: '/bin/sh -c \"setup && exit 0\"'",
        "  bg-worker:",
        "    build: .",
        "    command: ['node', 'scripts/run_background_worker.mjs']",
      ].join("\n"),
    );

    const droppedManifest = {
      schema: "sandbox/1",
      tier: "renders",
      commands: { install: "true", build: "true", run: "node web.mjs", test: "true" },
      app_url: "http://localhost:3000",
      env: [],
      services: [{ name: "acme-store", image: "acme/store:4", port: 7432, ready: "port" }],
      dropped: [{ from: "docker-compose.yml", what: "acme-broker and bg-worker", why: "not needed to render" }],
    } as unknown as SandboxManifest;
    const msg = droppedComposeServicesProblem(droppedManifest, root);
    expect(msg).toContain("acme-broker");
    expect(msg).toContain("bg-worker");
    expect(msg).not.toContain("acme-store");
    expect(msg).not.toContain("acme-init");

    const fullManifest = {
      ...droppedManifest,
      commands: { ...droppedManifest.commands, run: "node scripts/run_background_worker.mjs & exec node web.mjs" },
      services: [
        { name: "acme-store", image: "acme/store:4", port: 7432, ready: "port" },
        { name: "acme-broker", image: "acme/broker:1", port: 8288, ready: "port" },
      ],
      dropped: [],
    } as unknown as SandboxManifest;
    expect(droppedComposeServicesProblem(fullManifest, root)).toBeNull();
  });

  it("rejects provably false defeatist excuses about factory runtime capabilities", () => {
    const manifest = {
      schema: "sandbox/1",
      tier: "renders",
      tier_reason: "External paths cannot run offline.",
      commands: { install: "true", build: "true", run: "true", test: "true" },
      app_url: "http://localhost:3000",
      env: [],
      services: [],
      capabilities: {
        exercised: ["landing"],
        not_exercised: [
          { what: "LLM", why: "No provider keys or egress" },
          { what: "Billing", why: "Third parties not stubbed" },
        ],
      },
    } as unknown as SandboxManifest;

    const refused = { egress: ["a.example"], egress_refused: [{ host: "a.example", seen_by_person: "nothing" }] } as unknown as SandboxManifest;
    expect(defeatistExcuseProblem(refused).join(" ")).toContain("a.example is in both egress and egress_refused");
    const errs = defeatistExcuseProblem(manifest, { OPENAI_API_KEY: "sk-test-123" });
    expect(errs.length).toBeGreaterThanOrEqual(3);
    expect(errs.join("\n")).toContain("cannot run offline");
    expect(errs.join("\n")).toMatch(/no provider keys/i);
    expect(errs.join("\n")).toContain("Third parties not stubbed");

    // bootProblems bundles all anti-defeatism checks together
    const root = mkdtempSync(join(tmpdir(), "bsf-boot-all-"));
    const all = bootProblems(manifest, root, { OPENAI_API_KEY: "sk-test-123" });
    expect(all.some((p) => p.includes("cannot run offline"))).toBe(true);
  });
});

describe("bsf env apply", () => {
  it("exits 0 after the choices are saved, even when other names are still waiting", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-apply-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), "const a = process.env.CLERK_SECRET_KEY;\nconst b = process.env.OTHER_KEY;\n");
    const prev = process.env["DECISIONS"];
    const resume = process.env["RESUME"];
    const repo = process.env["GITHUB_REPOSITORY"];
    process.env["DECISIONS"] = JSON.stringify({ use: ["CLERK_SECRET_KEY"] });
    process.env["RESUME"] = "false";
    // A local apply must not write the factory's data ref. CI sets
    // GITHUB_REPOSITORY, which would send this fixture at GitHub.
    delete process.env["GITHUB_REPOSITORY"];
    try {
      const code = await envCommand("apply", { root });
      expect(code).toBe(0);
    } finally {
      if (prev === undefined) delete process.env["DECISIONS"];
      else process.env["DECISIONS"] = prev;
      if (resume === undefined) delete process.env["RESUME"];
      else process.env["RESUME"] = resume;
      if (repo === undefined) delete process.env["GITHUB_REPOSITORY"];
      else process.env["GITHUB_REPOSITORY"] = repo;
    }
  });
});
