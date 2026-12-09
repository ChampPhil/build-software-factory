import { describe, it, expect } from "vitest";
import { cpSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadGuardrails, writeGuardrails, type GuardrailList } from "../src/lib/guardrails.js";
import { closedRun, formalEnv, runFormalGate, FORMAL_CACHE_ENV } from "../src/commands/gates-formal.js";

/**
 * The formal gate, end to end: a real list on disk, a real checker process,
 * the seeded violation laid over the proof, and the fix laid back.
 *
 * Two kinds of fixture. The stand-in one needs nothing installed and always
 * runs. The real ones (TLA+ and Lean) install their checker the way a
 * repository does, through the proof folder's own `setup.sh`, into the formal
 * cache folder; the `gates-on-fixtures` CI job turns them on with
 * BSF_FORMAL_REAL=1 and caches that folder.
 */

const REPO = resolve(__dirname, "..", "..");
const REAL = process.env["BSF_FORMAL_REAL"] === "1" && process.platform !== "win32";
const SPEC = ".factory/guardrails/formal/claim-limit";
const CACHE = process.env[FORMAL_CACHE_ENV] ?? join(homedir(), ".cache", "factory-formal");

const gate = (root: string, list: GuardrailList, changedFiles: readonly string[]) =>
  runFormalGate({ root, list, before: list, changedFiles, run: closedRun(formalEnv(CACHE)) });

const FIXTURE_LIMIT = 25 * 60_000;

describe("the formal gate with a stand-in checker", () => {
  function standIn(limit = 20): { root: string; list: GuardrailList } {
    const root = mkdtempSync(join(tmpdir(), "bsf-formal-standin-"));
    mkdirSync(join(root, SPEC, "seeded"), { recursive: true });
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src/claims.js"), "export const LIMIT = 3;\n");
    // The checker is a script that reads the model and exits 0 only when it says the rule holds.
    writeFileSync(join(root, SPEC, "check.mjs"), 'import { readFileSync } from "node:fs";\nconst says = readFileSync("model.txt", "utf8").trim();\nif (says !== "holds") { console.error(`the model says: ${says}`); process.exit(1); }\n');
    writeFileSync(join(root, SPEC, "model.txt"), "holds\n");
    writeFileSync(join(root, SPEC, "seeded/model.txt"), "never more than three is broken\n");
    const list: GuardrailList = {
      schema: "guardrails/1",
      guardrails: [{
        id: "claim-limit", kind: "formal", title: "Never more than three claims", rule: "No more than three claims.", scope: ["src/**"],
        why: "Money.", origin: "setup", status: "active", spec: SPEC, covers: ["src/**"], command: "node check.mjs", time_limit_s: limit, seeded_violation: "seeded",
      }],
    };
    writeGuardrails(root, list);
    return { root, list: loadGuardrails(root) };
  }

  it("passes when covered code changes and the proof holds", async () => {
    const { root, list } = standIn();
    const r = await gate(root, list, ["src/claims.js"]);
    expect(r.conclusion).toBe("success");
  });

  it("is neutral when the change is outside everything a proof covers", async () => {
    const { root, list } = standIn();
    expect((await gate(root, list, ["docs/readme.md"])).conclusion).toBe("neutral");
  });

  it("fails the seeded violation, and passes again once it is fixed", async () => {
    const { root, list } = standIn();
    const model = join(root, SPEC, "model.txt");
    const good = readFileSync(model, "utf8");
    copyFileSync(join(root, SPEC, "seeded/model.txt"), model);
    const broken = await gate(root, list, [`${SPEC}/model.txt`]);
    expect(broken.conclusion).toBe("failure");
    expect(broken.summary).toContain("the model says: never more than three is broken");
    writeFileSync(model, good);
    expect((await gate(root, list, [`${SPEC}/model.txt`])).conclusion).toBe("success");
  });

  it("fails a proof that does not finish inside its time limit", async () => {
    const { root, list } = standIn(1);
    writeFileSync(join(root, SPEC, "check.mjs"), "setTimeout(() => {}, 60000);\n");
    const r = await gate(root, list, ["src/claims.js"]);
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("did not finish in 1 seconds");
  }, 60_000);
});

describe.skipIf(!REAL)("the formal gate with the real checkers", () => {
  const cases = [
    { fixture: "formal-tla", checker: "TLA+", file: "ClaimLimit.tla" },
    { fixture: "formal-lean", checker: "Lean", file: "Claims.lean" },
  ] as const;

  for (const c of cases) {
    function copy(): { root: string; list: GuardrailList } {
      const root = mkdtempSync(join(tmpdir(), `bsf-${c.fixture}-`));
      cpSync(join(REPO, "fixtures", c.fixture), root, { recursive: true });
      return { root, list: loadGuardrails(root) };
    }

    it(`${c.checker}: passes when covered code changes and the proof holds`, async () => {
      const { root, list } = copy();
      const r = await gate(root, list, ["src/claims.js"]);
      expect(r.summary).toContain("1 of 1 proof(s) held");
      expect(r.conclusion).toBe("success");
    }, FIXTURE_LIMIT);

    it(`${c.checker}: fails the seeded violation, and passes once it is fixed`, async () => {
      const { root, list } = copy();
      const spec = join(root, SPEC, c.file);
      const good = readFileSync(spec, "utf8");
      copyFileSync(join(root, SPEC, "seeded", c.file), spec);
      const broken = await gate(root, list, [`${SPEC}/${c.file}`]);
      expect(broken.conclusion).toBe("failure");
      expect(broken.summary).toContain("rejected the spec itself");
      writeFileSync(spec, good);
      // The fixed proof holds, and the gate also sees that the seeded violation still fails it.
      const fixed = await gate(root, list, [`${SPEC}/${c.file}`]);
      expect(fixed.summary).toContain("1 of 1 proof(s) held");
      expect(fixed.conclusion).toBe("success");
    }, FIXTURE_LIMIT);
  }
});
