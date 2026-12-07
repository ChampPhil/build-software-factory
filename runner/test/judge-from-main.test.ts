import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The work being judged never supplies its own judge.
 *
 * These run the built CLI's tests gate in two folders: the pull request's
 * checkout (the code under test) and the default branch's copy (what judges
 * it, the folder a workflow points BSF_TRUSTED_ROOT at). Each command appends
 * its own name to a log, so the log says which commands ran and in what order.
 */
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cli = join(REPO, "runner/dist/cli.js");

const manifest = (test: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    schema: "sandbox/1",
    tier: "renders",
    tier_reason: null,
    commands: { install: null, build: null, run: "true", test, seed: null },
    app_url: "http://localhost:3000/",
    env: [],
    services: [],
    egress: [],
    stubs: [],
    dropped: [],
    capabilities: { exercised: ["x"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
    frozen_at: "2026-11-20T21:40:00Z",
    ...extra,
  });

function place(root: string, test: string | null): void {
  mkdirSync(join(root, ".factory/sandbox"), { recursive: true });
  if (test !== null) writeFileSync(join(root, ".factory/sandbox/manifest.json"), manifest(test));
}

function gate(checkout: string, trusted: string): { status: number | null; out: string } {
  // The sandbox start writes this in the checkout; here it is written by hand.
  writeFileSync(join(checkout, ".factory/sandbox/.runtime.env"), "PORT='3000'\n");
  const r = spawnSync(process.execPath, [cli, "gates", "tests"], {
    cwd: checkout,
    encoding: "utf8",
    env: {
      PATH: process.env["PATH"] ?? "",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_WORKSPACE: checkout,
      GITHUB_SHA: "abc",
      BSF_TRUSTED_ROOT: trusted,
    },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.skipIf(!existsSync(cli))("the tests gate takes its command from the default branch", () => {
  const made: string[] = [];
  const dirs = () => {
    const checkout = mkdtempSync(join(tmpdir(), "bsf-pr-"));
    const trusted = mkdtempSync(join(tmpdir(), "bsf-main-"));
    made.push(checkout, trusted);
    // The factory's settings come from the default branch's copy too.
    mkdirSync(join(trusted, ".factory/definition"), { recursive: true });
    copyFileSync(join(REPO, "templates/definition/factory.yaml"), join(trusted, ".factory/definition/factory.yaml"));
    return { checkout, trusted };
  };
  const logOf = (d: string): string[] => (existsSync(join(d, "log")) ? readFileSync(join(d, "log"), "utf8").split("\n").filter((l) => l !== "") : []);
  const cleanup = () => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));

  it("runs main's command on an ordinary pull request, and the pull request's file is only the code under test", () => {
    const { checkout, trusted } = dirs();
    place(trusted, "echo MAIN >> log");
    place(checkout, "echo MAIN >> log");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(0);
    expect(logOf(checkout)).toEqual(["MAIN"]);
    cleanup();
  }, 60_000);

  it("judges a pull request that changes how tests run both ways, old way first", () => {
    const { checkout, trusted } = dirs();
    place(trusted, "echo OLD >> log");
    place(checkout, "echo NEW >> log");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(0);
    expect(logOf(checkout)).toEqual(["OLD", "NEW"]);
    expect(r.out).toMatch(/Both ways passed/);
    cleanup();
  }, 60_000);

  it("fails when the new way fails, even though the old way passes", () => {
    const { checkout, trusted } = dirs();
    place(trusted, "echo OLD >> log");
    place(checkout, "echo NEW >> log; exit 1");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/new way failed/);
    cleanup();
  }, 60_000);

  it("records, and does not fail, an old way that cannot start, so a repair can pass", () => {
    const { checkout, trusted } = dirs();
    place(trusted, "bsf-no-such-test-runner");
    place(checkout, "echo NEW >> log");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/recorded, not failed/);
    expect(logOf(checkout)).toEqual(["NEW"]);
    cleanup();
  }, 60_000);

  it("does not let a pull request that only narrows its own command grade itself green", () => {
    // Main's full command fails; the pull request swaps in one that passes. The old way decides.
    const { checkout, trusted } = dirs();
    place(trusted, "echo OLD >> log; exit 1");
    place(checkout, "echo NEW >> log");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(1);
    cleanup();
  }, 60_000);

  it("with no manifest on main, the pull request's own way is all there is", () => {
    const { checkout, trusted } = dirs();
    place(trusted, null);
    place(checkout, "echo NEW >> log");
    const r = gate(checkout, trusted);
    expect(r.status, r.out).toBe(0);
    expect(logOf(checkout)).toEqual(["NEW"]);
    cleanup();
  }, 60_000);
});
