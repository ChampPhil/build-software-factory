import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const script = join(REPO, "skill/scripts/restart-records.mjs");
const src = readFileSync(script, "utf8");

describe("a clean restart clears the factory's records and keeps setup's", () => {
  it("asks for the repository and changes nothing without it", () => {
    const r = spawnSync("node", [script], { encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage");
  });
  it("keeps env/ and budget.json, and only writes with --apply", () => {
    expect(src).toMatch(/e\.path === "env" \|\| e\.path === "budget\.json"/);
    expect(src).toMatch(/if \(!apply\)[^\n]*process\.exit\(0\)/);
  });
  it("starts the index and ledger the way setup does", () => {
    const init = readFileSync(join(REPO, "skill/scripts/init-data-refs.mjs"), "utf8");
    const ledger = /return (\{ schema: "ledger\/1".*\});/.exec(init)?.[1];
    expect(ledger).toBeDefined();
    expect(src).toContain(ledger!);
    for (const key of ["metrics", "daily", "recent_runs", "guardrails", "health", "_repo"]) expect(src).toContain(`${key}:`);
  });
  it("the re-running notes name it under Clean restart", () => {
    const notes = readFileSync(join(REPO, "skill/references/re-running.md"), "utf8");
    expect(notes).toContain("## Clean restart");
    expect(notes).toContain("scripts/restart-records.mjs");
  });
});
