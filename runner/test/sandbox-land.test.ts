import { describe, it, expect } from "vitest";
import { landBlockers } from "../src/commands/sandbox-land.js";
import type { SandboxManifest } from "../src/commands/sandbox.js";

const main: SandboxManifest = {
  schema: "sandbox/1",
  tier: "renders",
  commands: { install: "npm ci", build: null, run: "npm start", test: null },
  app_url: "http://localhost:3000",
  env: [{ name: "STRIPE_KEY", kind: "test_mode", secret: "STRIPE_TEST", why: "w" }],
  services: [],
  dependencies: [{ name: "db", kind: "database", stand_in: "service", probe: { path: "/", signed_in: false }, proven: true, why: "w" }],
};
const files = [".factory/sandbox/manifest.json", ".factory/sandbox/stubs/sign-in/mint.mjs"];
const better: SandboxManifest = {
  ...main,
  sign_in: { command: "node .factory/sandbox/stubs/sign-in/mint.mjs", why: "w" },
  dependencies: [
    ...(main.dependencies ?? []),
    { name: "sign-in", kind: "sign_in", stand_in: "session", probe: { path: "/teams/a", signed_in: true }, proven: true, why: "w" },
  ],
};

describe("an amendment merges itself only when it cannot widen what the sandbox reaches", () => {
  it("merges a repair that only adds what was missing", () => {
    expect(landBlockers({ mode: "automatic", files, main, candidate: better })).toEqual([]);
  });

  it("waits for a person on every way it could widen or weaken the sandbox", () => {
    const b = (candidate: SandboxManifest, f = files, mode: "automatic" | "reviewed" = "automatic") =>
      landBlockers({ mode, files: f, main, candidate }).join(" | ");
    expect(b(better, [...files, ".github/workflows/x.yml"])).toMatch(/outside .factory\/sandbox/);
    expect(b({ ...better, egress: ["api.stripe.com"] } as SandboxManifest)).toMatch(/new hosts: api.stripe.com/);
    expect(b({ ...better, env: [...better.env, { name: "K", kind: "test_mode", secret: "GOOGLE_TEST", why: "w" }] })).toMatch(/secrets.*GOOGLE_TEST/);
    expect(b({ ...better, tier: "build_and_test" })).toMatch(/below main's renders/);
    expect(b({ ...better, dependencies: [] })).toMatch(/no longer proves.*db/);
    expect(b(better, files, "reviewed")).toMatch(/review every sandbox repair/);
    expect(landBlockers({ mode: "automatic", files, main: null, candidate: better })).toHaveLength(1);
  });
});
