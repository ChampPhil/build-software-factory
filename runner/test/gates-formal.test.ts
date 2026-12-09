import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGuardrails, type GuardrailList } from "../src/lib/guardrails.js";
import { anyFormalApplies, closedRun, formalEnv, formalWeakening, runFormalGate, selectFormal, summarizeFormal } from "../src/commands/gates-formal.js";
import type { Run } from "../src/commands/guardrails-prove.js";
import { planGates } from "../src/commands/gates.js";

const SPEC = ".factory/guardrails/formal/claim-limit";

const entry = (over: Record<string, string> = {}): string => `
  - id: ${over["id"] ?? "claim-limit"}
    kind: formal
    title: ${over["title"] ?? "Never more than three claims"}
    rule: Never more than three claims, even with two sign-ups at once.
    scope: ["src/claims/**"]
    why: Money.
    origin: setup
    status: ${over["status"] ?? "active"}
    spec: ${over["spec"] ?? SPEC}
    covers: ["src/claims/**"]
    command: "${over["command"] ?? "./check.sh"}"
    time_limit_s: ${over["limit"] ?? "20"}
    seeded_violation: seeded
`;
const list = (...entries: string[]): GuardrailList => parseGuardrails(`schema: guardrails/1\nguardrails:${entries.join("")}`);

const other = `
  - id: no-raw-fetch
    kind: prose
    title: Calls go through the client
    rule: Never call fetch directly.
    scope: ["src/**"]
    why: One place adds auth.
    origin: setup
    status: active
    bad: fetch(url)
    good: client.get(url)
`;

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), "bsf-formal-"));
  mkdirSync(join(root, SPEC, "seeded"), { recursive: true });
  writeFileSync(join(root, SPEC, "seeded", "claims.txt"), "bad");
  writeFileSync(join(root, SPEC, "check.sh"), "ok");
  return root;
}

describe("which proofs a change can affect", () => {
  const l = list(entry(), other);

  it("picks a proof whose covered code changed", () => {
    const sel = selectFormal(l, ["src/claims/limit.ts"], l);
    expect(sel.map((s) => s.guardrail.id)).toEqual(["claim-limit"]);
    expect(sel[0]).toMatchObject({ why: "covered code changed", definitionChanged: false });
  });

  it("leaves a proof alone when the change is somewhere it does not cover", () => {
    expect(selectFormal(l, ["src/billing/pay.ts", "README.md"], l)).toEqual([]);
  });

  it("picks a proof whose own folder changed, and marks its definition as changed", () => {
    const sel = selectFormal(l, [`${SPEC}/Claims.tla`], l);
    expect(sel[0]).toMatchObject({ why: "its proof changed", definitionChanged: true });
  });

  it("does not mistake a folder with a similar name for the proof's folder", () => {
    expect(selectFormal(l, [`${SPEC}-notes/a.md`], l)).toEqual([]);
  });

  it("marks a changed command as a changed definition, even when no file in the folder moved", () => {
    const sel = selectFormal(list(entry({ command: "true" })), ["src/claims/limit.ts"], l);
    expect(sel[0]).toMatchObject({ definitionChanged: true });
  });

  it("picks a proof that is new on this change, and one that was a proposal and is now active", () => {
    expect(selectFormal(l, ["unrelated.txt"], list(other))).toHaveLength(1);
    expect(selectFormal(l, ["unrelated.txt"], list(entry({ status: "proposed" }), other))).toHaveLength(1);
  });

  it("never picks a proposal, or a guardrail of another kind", () => {
    expect(selectFormal(list(entry({ status: "proposed" }), other), ["src/claims/limit.ts"])).toEqual([]);
  });

  it("says whether the proofs job has anything to do", () => {
    expect(anyFormalApplies(l, l, ["src/billing/pay.ts"])).toBe(false);
    expect(anyFormalApplies(l, l, ["src/claims/limit.ts"])).toBe(true);
    // A removed proof is a change the job must still fail.
    expect(anyFormalApplies(list(other), l, ["README.md"])).toBe(true);
  });
});

describe("the formal gate", () => {
  const l = list(entry(), other);

  it("is neutral, saying nothing was checked, when no proof applies", async () => {
    const root = repo();
    const run: Run = async () => { throw new Error("must not run"); };
    const r = await runFormalGate({ root, list: l, before: l, changedFiles: ["README.md"], run });
    expect(r.conclusion).toBe("neutral");
    expect(r.summary).toContain("none of the 1 proof(s) covers the files this change touches");
  });

  it("is neutral in a repo with no proofs at all", async () => {
    const r = await runFormalGate({ root: repo(), list: list(other), before: list(other), changedFiles: ["a.ts"], run: async () => ({ code: 0, timedOut: false, output: "" }) });
    expect(r.conclusion).toBe("neutral");
    expect(r.summary).toContain("has no proofs yet");
  });

  it("runs the checker once in the proof's folder when only covered code changed, and passes", async () => {
    const root = repo();
    const calls: { command: string; cwd: string; limit: number }[] = [];
    const run: Run = async (command, cwd, limit) => { calls.push({ command, cwd, limit }); return { code: 0, timedOut: false, output: "" }; };
    const r = await runFormalGate({ root, list: l, before: l, changedFiles: ["src/claims/limit.ts"], run });
    expect(r.conclusion).toBe("success");
    expect(calls).toEqual([{ command: "./check.sh", cwd: join(root, SPEC), limit: 20 }]);
    expect(r.summary).toContain("1 of 1 proof(s) held");
  });

  it("fails a proof the checker rejects, naming the proof and the checker's last lines", async () => {
    const run: Run = async () => ({ code: 1, timedOut: false, output: "start\nInvariant ClaimLimit is violated\nstate 4\n" });
    const r = await runFormalGate({ root: repo(), list: l, before: l, changedFiles: ["src/claims/limit.ts"], run });
    expect(r.conclusion).toBe("failure");
    expect(r.outcomes[0]).toMatchObject({ id: "claim-limit", ok: false });
    expect(r.summary).toContain("Never more than three claims");
    expect(r.summary).toContain("Invariant ClaimLimit is violated");
  });

  it("fails a proof that does not finish inside its time limit, and says the limit", async () => {
    const run: Run = async () => ({ code: null, timedOut: true, output: "" });
    const r = await runFormalGate({ root: repo(), list: l, before: l, changedFiles: ["src/claims/limit.ts"], run });
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("did not finish in 20 seconds");
  });

  it("fails a proof whose folder is gone", async () => {
    const r = await runFormalGate({ root: mkdtempSync(join(tmpdir(), "bsf-empty-")), list: l, before: l, changedFiles: ["src/claims/limit.ts"], run: async () => ({ code: 0, timedOut: false, output: "" }) });
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("does not exist");
  });

  it("when the proof's own files changed, also shows it fails on its seeded violation", async () => {
    const root = repo();
    const seen: string[] = [];
    // Passes in the proof's own folder, fails in the copy that has the violation laid over it.
    const run: Run = async (_c, cwd) => { seen.push(cwd); return cwd === join(root, SPEC) ? { code: 0, timedOut: false, output: "" } : { code: 1, timedOut: false, output: "violated" }; };
    const r = await runFormalGate({ root, list: l, before: l, changedFiles: [`${SPEC}/Claims.tla`], run });
    expect(r.conclusion).toBe("success");
    expect(seen).toHaveLength(2);
  });

  it("fails a proof whose own files changed so that it now passes the seeded violation", async () => {
    const run: Run = async () => ({ code: 0, timedOut: false, output: "" });
    const r = await runFormalGate({ root: repo(), list: l, before: l, changedFiles: [`${SPEC}/Claims.tla`], run });
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("would not catch a real one");
  });

  it("fails a changed command that passes everything, even though no file in the folder moved", async () => {
    const run: Run = async () => ({ code: 0, timedOut: false, output: "" });
    const r = await runFormalGate({ root: repo(), list: list(entry({ command: "true" }), other), before: l, changedFiles: ["src/claims/limit.ts"], run });
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("would not catch a real one");
  });

  it("runs each applicable proof and reports each on its own line", async () => {
    const root = repo();
    mkdirSync(join(root, ".factory/guardrails/formal/other/seeded"), { recursive: true });
    const two = list(entry(), entry({ id: "other", title: "Other proof", spec: ".factory/guardrails/formal/other" }), other);
    const run: Run = async (_c, cwd) => (cwd.endsWith("other") ? { code: 1, timedOut: false, output: "no" } : { code: 0, timedOut: false, output: "" });
    const r = await runFormalGate({ root, list: two, before: two, changedFiles: ["src/claims/limit.ts"], run });
    expect(r.outcomes.map((o) => `${o.id}:${o.ok}`)).toEqual(["claim-limit:true", "other:false"]);
  });
});

describe("a proof made weaker fails the formal gate", () => {
  const before = list(entry(), other);

  it("fails when a proof was removed, though nothing else ran", async () => {
    const r = await runFormalGate({ root: repo(), list: list(other), before, changedFiles: ["README.md"], run: async () => ({ code: 0, timedOut: false, output: "" }) });
    expect(r.conclusion).toBe("failure");
    expect(r.summary).toContain("A proof got weaker");
    expect(r.summary).toContain("claim-limit was removed");
  });

  it("fails when a proof's reach shrank, or its time limit rose", () => {
    const shrunk = parseGuardrails(`schema: guardrails/1\nguardrails:${entry().replace('covers: ["src/claims/**"]', 'covers: ["src/claims/one.ts"]')}`);
    expect(formalWeakening(before, shrunk).join(" ")).toContain("no longer covers src/claims/**");
    expect(formalWeakening(before, list(entry({ limit: "900" }))).join(" ")).toContain("time limit rose from 20 to 900");
  });

  it("does not count a change to a guardrail of another kind", () => {
    const loosened = list(entry(), other.replace('scope: ["src/**"]', 'scope: ["lib/**"]'));
    expect(formalWeakening(before, loosened)).toEqual([]);
  });

  it("lets a proof grow or tighten freely", () => {
    expect(formalWeakening(before, list(entry({ limit: "10" }), other))).toEqual([]);
  });
});

describe("the summary a person reads", () => {
  it("lists what held, with how long it took and why it ran", () => {
    const text = summarizeFormal([{ id: "a", title: "A proof", ok: true, why: "", seconds: 4, reason: "covered code changed" }], [], 1);
    expect(text).toContain("A proof (4s, covered code changed)");
  });
});

describe("how the checker is run", () => {
  it("gives the checker no token or secret, only what a shell needs and the cache folder", async () => {
    process.env["GH_TOKEN"] = "must-not-leak";
    process.env["ANTHROPIC_API_KEY"] = "must-not-leak";
    const r = await closedRun(formalEnv("/cache/here"))(`node -p "[process.env.GH_TOKEN, process.env.ANTHROPIC_API_KEY, process.env.FACTORY_FORMAL_CACHE].join(',')"`, tmpdir(), 30);
    expect(r.code).toBe(0);
    expect(r.output.trim()).toBe(",,/cache/here");
  });

  it("stops a checker that runs past its limit and says it timed out", async () => {
    const r = await closedRun(formalEnv("/cache/here"))(`node -e "setTimeout(() => {}, 60000)"`, tmpdir(), 1);
    expect(r.timedOut).toBe(true);
  });

  it("returns the checker's exit code", async () => {
    const r = await closedRun(formalEnv("/cache/here"))(`node -e "process.exit(3)"`, tmpdir(), 30);
    expect(r).toMatchObject({ code: 3, timedOut: false });
  });
});

describe("the proofs run on every pull request, not only the factory's", () => {
  it("plans them for a person's PR as for the factory's", () => {
    const req = { commit: "c", labels: [], alreadyChecked: {}, isUpdateFromMain: false, mainTouchesFeatureFolders: false, verifyLabel: "factory:verify" };
    expect(planGates({ ...req, actor: "human" })).toMatchObject({ formal: true, agentVerification: false });
  });
});
