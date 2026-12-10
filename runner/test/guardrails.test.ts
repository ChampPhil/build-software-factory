import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkGuardrails, everyRuntimeCheck, guardrailChecks, newGuardrailChecks, newRuntimeChecks, parseGuardrails, renderBrief, renderGuardrailsMd, runtimePromises, selectGuardrails, unsyncedProofs,
  GUARDRAILS_MD_PATH, EMPTY_LIST,
} from "../src/lib/guardrails.js";
import { GUARDRAIL_CHECK_PREFIX, isGuardrailCheck } from "@bsf/shared";
import { proveFormal, proveGuardrails } from "../src/commands/guardrails-prove.js";

const YAML = `schema: guardrails/1
guardrails:
  - id: no-raw-fetch
    kind: static
    title: Network calls go through apiClient
    rule: Never call fetch directly.
    scope: ["src/**"]
    why: One place adds auth.
    origin: setup
    status: active
    bad: fetch(url)
    good: apiClient.get(url)
    tool: { id: semgrep, rule: no-raw-fetch }
  - id: claim-limit
    kind: formal
    title: Claim limit
    rule: Never more than N claims.
    scope: ["src/claims/**"]
    why: Money.
    origin: setup
    status: active
    spec: .factory/guardrails/formal/claim-limit
    covers: ["src/claims/**"]
    command: node check.mjs
    time_limit_s: 20
    seeded_violation: seeded
  - id: signup-works
    kind: runtime
    title: Sign-up works
    rule: A new person can sign up.
    scope: [web]
    why: Core journey.
    origin: setup
    status: active
    steps: [Open sign-up]
    must_be_true: [Welcome page shows]
  - id: server-validates
    kind: prose
    title: Servers validate
    rule: Server code rejects bad input.
    scope: ["src/**"]
    why: Clients lie.
    origin: hardening
    status: proposed
    bad: trust
    good: check
`;

describe("guardrail list", () => {
  const list = parseGuardrails(YAML);

  it("selects by files for static, formal and prose and by part for runtime; proposals are never active", () => {
    expect(selectGuardrails(list, { files: ["src/a.ts"] }).map((g) => g.id)).toEqual(["no-raw-fetch"]);
    expect(selectGuardrails(list, { files: ["src/claims/x.ts"] }).map((g) => g.id).sort()).toEqual(["claim-limit", "no-raw-fetch"]);
    expect(selectGuardrails(list, { surfaces: ["web"] }).map((g) => g.id)).toEqual(["signup-works"]);
    expect(selectGuardrails(list).map((g) => g.id)).toHaveLength(3);
  });

  it("marks each runtime check as a guardrail check, so it is told apart from the request's own promises", () => {
    const [one, ...rest] = guardrailChecks(list, ["web"]);
    expect(rest).toEqual([]);
    expect(one!.startsWith(GUARDRAIL_CHECK_PREFIX)).toBe(true);
    expect(isGuardrailCheck(one!)).toBe(true);
    expect(isGuardrailCheck("Sign-up works")).toBe(false);
    expect(one).toContain("Welcome page shows");
    expect(guardrailChecks(list, ["cli"])).toEqual([]);
  });

  it("finds code a proof covers that changed while its proof did not", () => {
    const spec = ".factory/guardrails/formal/claim-limit";
    const found = unsyncedProofs(list, ["src/claims/x.ts", "src/other.ts"]);
    expect(found.map((u) => u.guardrail.id)).toEqual(["claim-limit"]);
    expect(found[0]!.files).toEqual(["src/claims/x.ts"]);
    // The proof changed with the code: nothing to confirm.
    expect(unsyncedProofs(list, ["src/claims/x.ts", `${spec}/model.tla`])).toEqual([]);
    // Code the proof does not cover: nothing to confirm.
    expect(unsyncedProofs(list, ["src/other.ts"])).toEqual([]);
    // A change to the proof alone is not "covered code".
    expect(unsyncedProofs(list, [`${spec}/model.tla`])).toEqual([]);
  });

  it("turns runtime checks into promise lines for the verifier", () => {
    const p = runtimePromises(list, ["web"]);
    expect(p).toHaveLength(1);
    expect(p[0]!.text).toContain("Open sign-up");
    expect(p[0]!.text).toContain("Welcome page shows");
    expect(runtimePromises(list, ["cli"])).toHaveLength(0);
  });

  it("renders a briefing with all four kinds in plain words and a people copy that omits nothing active", () => {
    const brief = renderBrief(list, { files: ["src/claims/x.ts"], surfaces: ["web"] });
    expect(brief).toContain("Network calls go through apiClient");
    expect(brief).toContain("change the proof in the same pull request");
    expect(brief).toContain("Sign-up works");
    expect(renderGuardrailsMd(list)).toContain("Waiting for a person to accept");
  });

  it("rejects a formal entry with no time limit", () => {
    expect(() => parseGuardrails(YAML.replace("    time_limit_s: 20\n", ""))).toThrow();
  });

  it("check finds a static rule no tool defines, a missing spec folder, and a stale copy", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-g-"));
    const problems = checkGuardrails(root, list);
    expect(problems.join("\n")).toContain("no rule no-raw-fetch exists in semgrep");
    expect(problems.join("\n")).toContain("spec folder");
    expect(problems.join("\n")).toContain(GUARDRAILS_MD_PATH);
  });

  it("a copy checked out with Windows line endings is not out of date", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-g-"));
    const list = { schema: "guardrails/1" as const, guardrails: [{ id: "a-rule", kind: "prose" as const, status: "active" as const, origin: "setup" as const, title: "A rule", why: "- 2026-01-01 here\n- 2026-02-02 there", rule: "Say it plainly.", files: ["README.md"] }] };
    mkdirSync(join(root, ".factory/guardrails"), { recursive: true });
    writeFileSync(join(root, ".factory/guardrails/GUARDRAILS.md"), renderGuardrailsMd(list).replace(/\n/g, "\r\n"));
    expect(checkGuardrails(root, list as never).filter((p) => p.includes("out of date"))).toEqual([]);
  });

  it("installed language packs are a catalogue: they need no list entry, and an empty list needs no copy", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-g-"));
    mkdirSync(join(root, ".factory/rules"), { recursive: true });
    writeFileSync(join(root, ".factory/rules/python.yaml"), "schema: rulepack/1\nlanguage: python\ntools: []\nrules:\n  - id: no-bare-except\n    tool: ruff\n");
    expect(checkGuardrails(root, { schema: "guardrails/1", guardrails: [] })).toEqual([]);
  });

  it("check finds a tool rule that is not in the list", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-g-"));
    mkdirSync(join(root, ".factory/guardrails/semgrep"), { recursive: true });
    writeFileSync(join(root, ".factory/guardrails/semgrep/x.yaml"), "rules:\n  - id: stray\n");
    expect(checkGuardrails(root, { schema: "guardrails/1", guardrails: [] }).join("\n")).toContain("semgrep/stray is configured in a tool but is not in the guardrail list");
  });
});

describe("proving formal checks", () => {
  const g = parseGuardrails(YAML).guardrails[1]!;
  const root = mkdtempSync(join(tmpdir(), "bsf-f-"));
  const spec = join(root, g.spec!);
  mkdirSync(join(spec, "seeded"), { recursive: true });
  writeFileSync(join(spec, "model.txt"), "good");
  writeFileSync(join(spec, "seeded", "model.txt"), "bad");
  // A stand-in checker: passes when model.txt says "good".
  const run = async (_c: string, cwd: string) => {
    const { readFileSync } = await import("node:fs");
    return { code: readFileSync(join(cwd, "model.txt"), "utf8") === "good" ? 0 : 1, timedOut: false, output: "" };
  };

  it("passes when the checker accepts the spec and rejects the seeded violation", async () => {
    expect(await proveFormal(root, g, run)).toMatchObject({ ok: true });
  });

  it("fails when the checker also accepts the seeded violation", async () => {
    expect(await proveFormal(root, g, async () => ({ code: 0, timedOut: false, output: "" }))).toMatchObject({ ok: false });
  });

  it("fails when the checker runs out of time", async () => {
    expect(await proveFormal(root, g, async () => ({ code: null, timedOut: true, output: "" }))).toMatchObject({ ok: false });
  });

  it("proves a runtime check by shape and leaves an unreadable prose rule unproved", async () => {
    const out = await proveGuardrails({ root, list: { schema: "guardrails/1", guardrails: parseGuardrails(YAML).guardrails.filter((x) => x.kind !== "static" && x.kind !== "formal") }, run });
    expect(out.map((o) => o.ok)).toEqual([true]);
  });
});

describe("the runtime checks that are new on a pull request", () => {
  const runtime = (id: string, steps: string[], more = "") => `  - id: ${id}
    kind: runtime
    title: Check ${id}
    rule: r
    scope: [web app]
    why: w
    origin: setup
    status: ${more === "proposed" ? "proposed" : "active"}
    steps: [${steps.join(", ")}]
    must_be_true: [it is true]
`;
  const list = (...entries: string[]) => entries.length === 0 ? EMPTY_LIST : parseGuardrails(`schema: guardrails/1\nguardrails:\n${entries.join("")}`);

  it("finds a new check, a changed check and leaves an untouched check out, in one diff", () => {
    const before = list(runtime("check-kept", ["a"]), runtime("check-edited", ["b"]));
    const after = list(runtime("check-kept", ["a"]), runtime("check-edited", ["b", "c"]), runtime("check-added", ["d"]));
    expect(newRuntimeChecks(before, after).map((g) => g.id)).toEqual(["check-edited", "check-added"]);
  });

  it("counts a check that changed what must be true, and one that was only proposed and is now active", () => {
    const before = list(runtime("check-a", ["x"]), runtime("check-b", ["y"], "proposed"));
    const after = list(runtime("check-a", ["x"]), runtime("check-b", ["y"]));
    const mustChange = parseGuardrails(`schema: guardrails/1\nguardrails:\n${runtime("check-a", ["x"]).replace("it is true", "it is different")}${runtime("check-b", ["y"])}`);
    expect(newRuntimeChecks(before, after).map((g) => g.id)).toEqual(["check-b"]);
    expect(newRuntimeChecks(before, mustChange).map((g) => g.id)).toEqual(["check-a", "check-b"]);
  });

  it("never counts a check that is not runtime or not active", () => {
    const before = list();
    expect(newRuntimeChecks(before, list(runtime("check-p", ["x"], "proposed")))).toEqual([]);
    expect(newRuntimeChecks(before, parseGuardrails(YAML)).every((g) => g.kind === "runtime")).toBe(true);
  });

  it("is the whole list when there was no list at the branch point", () => {
    expect(newRuntimeChecks(list(), list(runtime("check-a", ["x"]), runtime("check-b", ["y"]))).map((g) => g.id)).toEqual(["check-a", "check-b"]);
  });

  it("gives each as a promise that starts New guardrail check, with the steps", () => {
    const [one] = newGuardrailChecks(list(), list(runtime("check-a", ["open it"])));
    expect(one!.promise.startsWith("New guardrail check: Check check-a. Do: open it.")).toBe(true);
    expect(one!.promise).toContain("Then this must be true: it is true.");
  });

  it("owes every active runtime check, whatever its scope, leaving out the ones named", () => {
    const l = list(runtime("check-a", ["x"]), runtime("check-b", ["y"]), runtime("check-c", ["z"], "proposed"));
    expect(everyRuntimeCheck(l)).toHaveLength(2);
    expect(everyRuntimeCheck(l, new Set(["check-a"]))).toHaveLength(1);
    expect(everyRuntimeCheck(l).every(isGuardrailCheck)).toBe(true);
  });
});
