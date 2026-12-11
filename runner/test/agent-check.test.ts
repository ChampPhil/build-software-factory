import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OUTPUT_ROLES, REGISTRY, checkRole, formatFaults, namesSameThing, registeredPaths, type OutputRole } from "../src/commands/agent-outputs.js";
import { MAX_BLOCKS, checkCommand, hookAnswer } from "../src/commands/check-command.js";
import { keepValidParts, fitReport } from "../src/commands/pr-report.js";
import { SCHEMA_DIR, type SchemaName } from "../src/lib/schema.js";
import { parseGuardrails } from "../src/lib/guardrails.js";
import { GUARDRAIL_CHECK_PREFIX, NEW_GUARDRAIL_CHECK_PREFIX } from "@bsf/shared";
import { roleText } from "./helpers/role-text.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-check-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (rel: string, doc: unknown): void => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), typeof doc === "string" ? doc : JSON.stringify(doc));
};

const goodReport = {
  schema: "pr-report/2",
  summary: ["Did the thing."],
  blocks: [],
  answers: [{ promise: "It works", answer: "holds", seen: "directly", evidence: "clicked it and saw it" }],
};

describe("the registry of agent outputs", () => {
  const prompts = readdirSync(join(repoRoot, "templates", "workflows"))
    .filter((f) => /^factory-(role|setup)-.*\.md$/.test(f) && !f.endsWith("-host.md"))
    .map((f) => ({ name: f, text: roleText(f) }));
  const body = (text: string): string => text.replace(/^---[\s\S]*?\n---\n/, "");
  const known = new Set(registeredPaths());
  const knownNames = new Set(registeredPaths().map((p) => p.split("/").pop()));
  const WRITES = /\b(write|writes|wrote|written)\b/i;

  it("has every JSON file a prompt tells its agent to write", () => {
    const missing: string[] = [];
    for (const p of prompts) {
      for (const line of body(p.text).split("\n")) {
        if (!WRITES.test(line)) continue;
        for (const m of line.matchAll(/\/tmp\/gh-aw\/agent\/bsf\/([A-Za-z0-9_./-]+\.json)/g)) {
          const rel = m[1]!;
          // Files the factory hands the agent to read, named on a line that also says what to write.
          if (/^(work-item|spec|app|session|garden-budget|to-score|drift|harden|gate-failures|requests\.jsonl)/.test(rel) && !/Write `\/tmp\/gh-aw\/agent\/bsf\/(spec)\.json/.test(line)) continue;
          if (/^step-report|^brief-context|^setup\/(amend|_agent)|^walkthrough\/(audit|previous)|^picture\/(brief|previous)/.test(rel)) continue;
          if (!known.has(rel)) missing.push(`${p.name}: ${rel}`);
        }
        for (const m of line.matchAll(/[Ww]rite[^`\n]*`([A-Za-z0-9_-]+\.json)`/g)) {
          if (!knownNames.has(m[1])) missing.push(`${p.name}: ${m[1]}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("only lists files that the role's own prompt mentions", () => {
    const promptsOf: Record<OutputRole, string[]> = {
      builder: ["factory-role-builder.md"],
      hardener: ["factory-role-hardener.md"],
      verifier: ["factory-role-verifier.md"],
      briefer: ["factory-role-briefer.md"],
      spec: ["factory-role-spec.md"],
      triage: ["factory-role-triage.md", "factory-role-triage-light.md"],
      scorer: ["factory-role-scorer.md"],
      picture: ["factory-role-picture.md"],
      "guardrail-finder": ["factory-role-guardrail-finder.md"],
      setup: ["factory-setup-agent.md"],
      walkthrough: ["factory-setup-walkthrough.md"],
    };
    const lost: string[] = [];
    for (const spec of REGISTRY) {
      for (const [role, spot] of Object.entries(spec.spots)) {
        // The evidence record is written by a command the prompt names, not by name.
        if (spec.id === "evidence-record") continue;
        for (const path of [spot.path, ...(spot.also ?? [])]) {
          const name = path.split("/").pop()!;
          for (const file of promptsOf[role as OutputRole]) {
            if (!prompts.find((p) => p.name === file)!.text.includes(name)) lost.push(`${role}: ${path} is not in ${file}`);
          }
        }
      }
    }
    expect(lost).toEqual([]);
  });

  it("covers every role", () => {
    for (const role of OUTPUT_ROLES) expect(REGISTRY.some((s) => s.spots[role] !== undefined)).toBe(true);
  });

  it("wires the Stop hook into every role and setup workflow", () => {
    for (const p of prompts) {
      // The researcher writes one file that `bsf setup research-check` reads before every boot, so it has no output of its own to check.
      if (p.name.includes("setup-researcher")) continue;
      expect(p.text, p.name).toContain('args: ["--settings", "/tmp/gh-aw/agent/bsf/claude-settings.json"]');
      expect(p.text, p.name).toMatch(/bsf check --role [a-z-]+ --hook/);
    }
  });
});

describe("every property of an agent-written schema is read by code", () => {
  const names = (node: unknown, out: Set<string>): void => {
    if (Array.isArray(node)) {
      for (const x of node) names(x, out);
    } else if (node !== null && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "properties" && v !== null && typeof v === "object" && !Array.isArray(v)) for (const p of Object.keys(v)) out.add(p);
        names(v, out);
      }
    }
  };
  const sources = (dir: string): string => {
    let text = "";
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) text += sources(full);
      else if (e.name.endsWith(".ts")) text += readFileSync(full, "utf8");
    }
    return text;
  };
  // Properties allowed to be unread, each with its reason. Ideally none.
  const EXCEPTIONS: Readonly<Record<string, string>> = {
    "sandbox.amended_by": "kept only so a manifest an earlier release wrote still reads",
    "sandbox.captured_at": "kept only so a manifest an earlier release wrote still reads",
    "sandbox.captured_from": "kept only so a manifest an earlier release wrote still reads",
  };
  const code = `${sources(join(repoRoot, "runner", "src"))}${sources(join(repoRoot, "shared", "src"))}`;

  for (const schema of [...new Set(REGISTRY.flatMap((s) => (s.schema === undefined ? [] : [s.schema])))] as SchemaName[]) {
    it(`${schema}: no field nobody reads`, () => {
      const props = new Set<string>();
      names(JSON.parse(readFileSync(join(SCHEMA_DIR, `${schema}.json`), "utf8")), props);
      const unread = [...props].filter((p) => !code.includes(p) && EXCEPTIONS[`${schema}.${p}`] === undefined);
      expect(unread).toEqual([]);
    });
  }
});

describe("bsf check", () => {
  it("passes a good report and says nothing is wrong when nothing is written", async () => {
    expect(await checkRole("builder", root)).toEqual([]);
    put("report/report.json", goodReport);
    expect(await checkRole("hardener", root).then((f) => f.filter((x) => !x.what.startsWith("the breakdowns")))).toEqual([]);
  });

  it("says plainly what is wrong, naming the file and the part, with the exact shape", async () => {
    // The real failure: the builder wrote next as an object.
    put("report/report.json", { ...goodReport, problems: [{ what: "x", blocks: true, next: { type: "needs_person" } }] });
    const faults = (await checkRole("builder", root)).filter((f) => f.file === "report/report.json" && !f.what.startsWith("the breakdowns"));
    expect(faults.map((f) => f.what).join("\n")).toContain("/problems/0/next");
    const text = formatFaults(faults);
    expect(text).toContain('"next" is just the word, never an object');
  });

  it("wants evidence for a holding answer and a why for a broken one", async () => {
    put("report/report.json", {
      ...goodReport,
      answers: [
        { promise: "a", answer: "holds", seen: "directly" },
        { promise: "b", answer: "broken", evidence: "oops" },
        { promise: "c", answer: "fulfilled", evidence: "old shape" },
      ],
    });
    const what = (await checkRole("builder", root)).map((f) => f.what).join("\n");
    expect(what).toContain('"evidence"');
    expect(what).toContain('"why"');
    expect(what).toContain("/answers/2/answer");
  });

  it("treats a length over the schema's limit as a hard error", async () => {
    put("report/report.json", { ...goodReport, summary: ["x".repeat(201)] });
    const what = (await checkRole("builder", root)).map((f) => f.what).join("\n");
    expect(what).toContain("is too long (201 characters): the limit is 200");
  });

  it("reports a promise answered holds that a blocking problem names as a contradiction", async () => {
    put("report/report.json", { ...goodReport, problems: [{ what: "it is blank", promise: "It works", blocks: true, next: "retry" }] });
    const what = (await checkRole("builder", root)).map((f) => f.what).join("\n");
    expect(what).toContain('answered "holds" and also named by a problem that blocks the change');
  });

  it("reports evidence recorded as not holding that nothing in the report explains", async () => {
    put("report/report.json", { ...goodReport, blocks: [{ type: "file", file: "a.png", caption: "the page" }] });
    put("report/a.png", "x");
    const manifest = (extra: object) => ({
      schema: "evidence-manifest/1",
      artifacts: [{ id: "a.png", kind: "screenshot", file: "a.png", commit: "c", check: null, observed: "does_not_hold", route: "/", viewport: null, line: "the page is blank", role: "builder", ...extra }],
    });
    put("report/evidence/manifest.json", manifest({}));
    expect((await checkRole("builder", root)).map((f) => f.what).join("\n")).toContain("a.png was recorded as not holding");
    put("report/report.json", { ...goodReport, blocks: [{ type: "file", file: "a.png", caption: "the page" }], problems: [{ what: "blank", files: ["a.png"], blocks: false, next: "retry" }] });
    expect((await checkRole("builder", root)).map((f) => f.what).join("\n")).not.toContain("recorded as not holding");
  });

  it("names a file the report points at but did not write", async () => {
    put("report/report.json", { ...goodReport, blocks: [{ type: "file", file: "gone.png", caption: "x" }] });
    expect((await checkRole("builder", root)).map((f) => f.what).join("\n")).toContain("gone.png, which is not in");
  });

  it("holds the verifier to answer every promise it was given", async () => {
    put("spec.json", { promises: ["It works", "It is fast"] });
    put("media/report.json", goodReport);
    const what = (await checkRole("verifier", root)).map((f) => f.what).join("\n");
    expect(what).toContain('the promise "It is fast" has no answer');
    expect(what).not.toContain('"It works" has no answer');
  });

  it("checks the other roles' files with the rules their storing commands apply", async () => {
    put("triage.json", { outcome: "needs_info" });
    expect((await checkRole("triage", root)).map((f) => f.what).join("\n")).toContain("needs_info names the one question");
    put("scores.json", { scores: [{ run: "r", score: 1 }] });
    expect((await checkRole("scorer", root)).map((f) => f.what).join("\n")).toContain('needs a "tag"');
    put("sandbox-report.json", { role: "verifier" });
    expect((await checkRole("verifier", root)).map((f) => f.what).join("\n")).toContain("needs is required");
    put("triage.json", "{nope");
    expect((await checkRole("triage", root)).map((f) => f.what).join("\n")).toContain("not valid JSON");
  });

  it("prints problems and exits 1; exits 0 when every file is right", async () => {
    let said = "";
    put("triage.json", { outcome: "proceed" });
    expect(await checkCommand({ role: "triage", root }, (t) => (said += t))).toBe(1);
    expect(said).toContain("reason is required");
    put("triage.json", { outcome: "proceed", reason: "clear" });
    said = "";
    expect(await checkCommand({ role: "triage", root }, (t) => (said += t))).toBe(0);
    expect(await checkCommand({ role: "nobody" }, (t) => (said += t))).toBe(2);
  });
});

describe("bsf check --hook", () => {
  const run = async (session = "s1"): Promise<string> => {
    let out = "";
    const rc = await checkCommand({ role: "triage", root, hook: true }, (t) => (out += t), () => ({ session_id: session }));
    expect(rc).toBe(0);
    return out;
  };

  it("says nothing when every file is right", async () => {
    put("triage.json", { outcome: "proceed", reason: "clear" });
    expect(await run()).toBe("");
  });

  it("blocks with the problems and what to do, as the hook's JSON", async () => {
    put("triage.json", { outcome: "proceed" });
    const answer = JSON.parse(await run()) as { decision: string; reason: string };
    expect(answer.decision).toBe("block");
    expect(answer.reason).toContain("reason is required");
    expect(answer.reason).toContain("Fix these in the files, then finish.");
  });

  it("stops blocking after five blocks in one session, so an agent never loops for ever", async () => {
    put("triage.json", { outcome: "proceed" });
    for (let i = 0; i < MAX_BLOCKS; i++) expect(JSON.parse(await run())).toMatchObject({ decision: "block" });
    expect(await run()).toBe("");
    expect(await run()).toBe("");
    expect(JSON.parse(readFileSync(join(root, "check-hook.json"), "utf8"))).toEqual({ session: "s1", blocks: MAX_BLOCKS });
  });

  it("counts each session on its own", async () => {
    put("triage.json", { outcome: "proceed" });
    for (let i = 0; i < MAX_BLOCKS; i++) await run("a");
    expect(await run("a")).toBe("");
    expect(JSON.parse(await run("b"))).toMatchObject({ decision: "block" });
  });

  it("never traps the agent when the check itself breaks", async () => {
    let out = "";
    const rc = await checkCommand({ role: "triage", root, hook: true }, (t) => (out += t), () => {
      throw new Error("boom");
    });
    expect(rc).toBe(0);
    expect(out).toBe("");
  });

  it("hookAnswer lets it stop at once when there is nothing wrong", () => {
    expect(hookAnswer("", "s", root)).toBeNull();
    expect(existsSync(join(root, "check-hook.json"))).toBe(false);
  });
});

describe("keeping the valid parts of a report", () => {
  it("drops only the invalid answer and says why, in plain words", () => {
    const kept = keepValidParts({
      ...goodReport,
      answers: [goodReport.answers[0], { promise: "Second thing", answer: "holds", seen: "directly" }],
    });
    expect(kept.report.answers).toHaveLength(1);
    expect(kept.report.summary).toEqual(["Did the thing."]);
    expect(kept.dropped).toHaveLength(1);
    expect(kept.dropped[0]!.what).toContain('answer 2 ("Second thing")');
    expect(kept.dropped[0]!.why).toContain("is missing");
  });

  it("drops the one field the builder got wrong and keeps the rest of its problems", () => {
    const kept = keepValidParts({
      ...goodReport,
      problems: [
        { what: "fine", blocks: false, next: "retry" },
        { what: "wrong shape", blocks: true, next: { type: "needs_person" } },
      ],
    });
    expect(kept.report.problems).toEqual([{ what: "fine", blocks: false, next: "retry" }]);
    expect(kept.dropped.map((d) => d.what).join(" ")).toContain("problem 2");
  });

  it("drops a field the schema no longer has, such as the old verdict word", () => {
    const kept = keepValidParts({ ...goodReport, verdict: "pass", not_done: [] });
    expect("verdict" in kept.report).toBe(false);
    expect(kept.dropped).toHaveLength(2);
  });

  it("keeps a report with nothing wrong whole", () => {
    expect(keepValidParts(goodReport)).toEqual({ report: goodReport, dropped: [] });
  });

  it("does not drop a text for being too long: that is for the rewriter", () => {
    const kept = keepValidParts({ ...goodReport, summary: ["x".repeat(300)] });
    expect(kept.dropped).toEqual([]);
    expect(kept.report.summary[0]).toHaveLength(300);
  });

  it("fills a missing summary and blocks with empty lists rather than losing the report", () => {
    const kept = keepValidParts({ answers: goodReport.answers });
    expect(kept.report.summary).toEqual([]);
    expect(kept.report.answers).toHaveLength(1);
  });
});

describe("a text that cannot be made to fit is not kept silently", () => {
  it("is returned as unresolved, with the exact numbers, when no rewriter can shorten it", async () => {
    const r = await fitReport({ ...goodReport, summary: ["x".repeat(260)] } as never, null);
    expect(r.unresolved.join(" ")).toContain("260 characters");
    expect(r.report.summary[0]).toBe("x".repeat(260));
  });

  it("covers the fields added later too, because the limits are read from the schema", async () => {
    const r = await fitReport(
      { ...goodReport, problems: [{ what: "y".repeat(1600), blocks: false, next: "retry" }] } as never,
      { shorter: async (_t: string, max: number) => "z".repeat(max - 1), fewer: async () => null, clearer: async () => null },
    );
    expect(r.unresolved).toEqual([]);
    expect(r.rewritten.join(" ")).toContain("Problem 1's what");
    expect((r.report.problems![0] as { what: string }).what).toHaveLength(1499);
  });
});

describe("bsf check and the guardrail list", () => {
  const list = parseGuardrails(`schema: guardrails/1
guardrails:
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
`);
  const deps = (changed: string[] | null) => ({ guardrails: () => list, changed: () => changed });

  it("lists a covered file whose proof did not change, for the builder to confirm or fix", async () => {
    put("report/report.json", goodReport);
    const what = (await checkRole("builder", root, deps(["src/claims/x.ts"]))).map((f) => f.what).join("\n");
    expect(what).toContain('src/claims/x.ts is covered by the proof "Claim limit"');
    expect(what).toContain("Proof still holds");
  });

  it("is satisfied when the proof changed too, or when the report says the proof still holds and why", async () => {
    put("report/report.json", goodReport);
    const withProof = (await checkRole("builder", root, deps(["src/claims/x.ts", ".factory/guardrails/formal/claim-limit/model.tla"]))).map((f) => f.what).join("\n");
    expect(withProof).not.toContain("is covered by the proof");
    put("report/report.json", { ...goodReport, focus: [{ title: "Proof still holds: Claim limit", detail: "Only a log line changed; the count is untouched." }] });
    const said = (await checkRole("builder", root, deps(["src/claims/x.ts"]))).map((f) => f.what).join("\n");
    expect(said).not.toContain("is covered by the proof");
  });

  it("asks nothing when no formal guardrail covers the change, or the changed files cannot be told", async () => {
    put("report/report.json", goodReport);
    expect((await checkRole("builder", root, deps(["src/other.ts"]))).map((f) => f.what).join("\n")).not.toContain("is covered by the proof");
    expect((await checkRole("builder", root, deps(null))).map((f) => f.what).join("\n")).not.toContain("is covered by the proof");
  });

  it("holds the verifier to an answer for every guardrail check, like any promise", async () => {
    const check = `${GUARDRAIL_CHECK_PREFIX}Sign-up works. Do: Open sign-up. Then this must be true: Welcome page shows.`;
    put("spec.json", { promises: ["It works", check] });
    put("media/report.json", goodReport);
    const what = (await checkRole("verifier", root)).map((f) => f.what).join("\n");
    expect(what).toContain("Guardrail check: Sign-up works");
    expect(what).toContain("has no answer");
    put("media/report.json", { ...goodReport, answers: [...goodReport.answers, { promise: check, answer: "holds", seen: "directly", evidence: "signed up and saw the welcome page" }] });
    expect((await checkRole("verifier", root)).map((f) => f.what).join("\n")).not.toContain("has no answer");
  });
});

describe("bsf check and the answers for guardrail checks", () => {
  const check = `${GUARDRAIL_CHECK_PREFIX}Sign-up works. Do: Open sign-up. Then this must be true: Welcome page shows.`;
  const fresh = `${NEW_GUARDRAIL_CHECK_PREFIX}Refunds work. Do: Press refund. Then this must be true: Money returns.`;
  const verifierSays = async (answers: unknown[], spec: Record<string, unknown> = {}): Promise<string> => {
    put("spec.json", { promises: ["It works", check, fresh], ...spec });
    put("media/report.json", { ...goodReport, answers: [...goodReport.answers, ...answers] });
    return (await checkRole("verifier", root)).map((f) => f.what).join("\n");
  };
  const okFresh = { promise: fresh, answer: "holds", seen: "directly", evidence: "refunded, money came back" };
  const okCheck = { promise: check, answer: "holds", seen: "directly", evidence: "signed up" };

  it("refuses not_checked on a guardrail check, and says what to answer instead", async () => {
    const what = await verifierSays([{ promise: check, answer: "not_checked", reason_kind: "tried_and_blocked", why: "did not get to it" }, okFresh]);
    expect(what).toContain('answered "not_checked", which is not an answer for a guardrail check');
    expect(what).toContain("not_affected");
  });

  it("takes not_affected with a reason on a guardrail check, and refuses it without one", async () => {
    expect(await verifierSays([{ promise: check, answer: "not_affected", why: "the change only edits docs" }, okFresh])).toBe("");
    expect(await verifierSays([{ promise: check, answer: "not_affected" }, okFresh])).toContain(`is missing "why"`);
  });

  it("refuses not_affected on a new guardrail check", async () => {
    const what = await verifierSays([okCheck, { promise: fresh, answer: "not_affected", why: "unrelated" }]);
    expect(what).toContain('answered "not_affected"');
    expect(what).toContain("must be done here");
  });

  it("refuses not_affected and could_not_do on a promise of the change itself, and keeps not_checked for it", async () => {
    const own = (answer: unknown): unknown => ({ promise: "It is fast", ...(answer as object) });
    const base = [okCheck, okFresh];
    const what = await verifierSays([...base, own({ answer: "not_affected", why: "w" })], { promises: ["It works", "It is fast", check, fresh] });
    expect(what).toContain('"It is fast" is answered "not_affected", which only a guardrail check may be');
    expect(await verifierSays([...base, own({ answer: "not_checked", reason_kind: "tried_and_blocked", why: "w" })], { promises: ["It works", "It is fast", check, fresh] })).toBe("");
  });

  it("refuses a not_checked answer with no reason_kind when a role writes it, and says what to add", async () => {
    const what = await verifierSays([okCheck, okFresh, { promise: "It is fast", answer: "not_checked", why: "w" }], { promises: ["It works", "It is fast", check, fresh] });
    expect(what).toContain("no reason_kind");
    expect(what).toContain("not_tried");
  });

  describe("an answer that this sandbox cannot do it", () => {
    const own = (why: string): unknown => ({ promise: "It is fast", answer: "not_checked", reason_kind: "not_possible_here", why });
    const run = (why: string): Promise<string> => verifierSays([okCheck, okFresh, own(why)], { promises: ["It works", "It is fast", check, fresh] });
    let agent: string;
    beforeEach(() => {
      agent = mkdtempSync(join(tmpdir(), "bsf-agent-"));
      process.env["BSF_AGENT_DIR"] = agent;
      delete process.env["BSF_CONTROL_URL"];
    });
    afterEach(() => {
      delete process.env["BSF_AGENT_DIR"];
      rmSync(agent, { recursive: true, force: true });
    });

    it("stands when the agent was given no way to restart the app", async () => {
      expect(await run("The sandbox has no app to start.")).toBe("");
    });
    it("is refused when the agent has a way to restart the app and has not tried it", async () => {
      writeFileSync(join(agent, "app.json"), JSON.stringify({ url: "http://x", control: 4321 }));
      const what = await run("I cannot set the settings or restart it.");
      expect(what).toContain("not_possible_here");
      expect(what).toContain("sandbox restart --set NAME=value");
      expect(what).toContain("No setting is involved");
    });
    it("stands once the agent has tried to restart it", async () => {
      writeFileSync(join(agent, "app.json"), JSON.stringify({ url: "http://x", control: 4321 }));
      writeFileSync(join(agent, "restart-attempts.log"), "2026-12-11T00:00:00Z\n");
      expect(await run("I restarted it with the setting on and it still could not be reached.")).toBe("");
    });
    it("stands when the agent says no setting is involved", async () => {
      writeFileSync(join(agent, "app.json"), JSON.stringify({ url: "http://x", control: 4321 }));
      expect(await run("No setting is involved: the sandbox has no card network to call.")).toBe("");
    });
    it("is found from the environment's control address too", async () => {
      process.env["BSF_CONTROL_URL"] = "http://host.docker.internal:4321";
      try {
        expect(await run("I cannot restart it.")).toContain("sandbox restart");
      } finally {
        delete process.env["BSF_CONTROL_URL"];
      }
    });
  });

  it("refuses could_not_do with no sandbox report, and takes it when the report names the same missing thing", async () => {
    const stuck = { promise: check, answer: "could_not_do", why: "tried to sign up and the mail service is missing", missing: "a test mail service" };
    expect(await verifierSays([stuck, okFresh])).toContain("there is no sandbox-report.json");
    put("sandbox-report.json", { role: "verifier", needs: "a test mail service the app can send to", paths: [".factory/sandbox/manifest.json"], why: "the sign-up check" });
    expect(await verifierSays([stuck, okFresh])).toBe("");
    put("sandbox-report.json", { role: "verifier", needs: "a browser that can print to pdf", paths: [], why: "another check" });
    const what = await verifierSays([stuck, okFresh]);
    expect(what).toContain("Say the same thing in both");
  });

  it("takes could_not_do on a new guardrail check (the verdict, not bsf check, fails it)", async () => {
    put("sandbox-report.json", { role: "verifier", needs: "a test payment service", paths: [], why: "the refund check" });
    expect(await verifierSays([okCheck, { promise: fresh, answer: "could_not_do", why: "no payments", missing: "a test payment service" }])).toBe("");
  });

  it("refuses not_affected in the nightly audit, which has no change to judge", async () => {
    const audit = await verifierSays([{ promise: check, answer: "not_affected", why: "unrelated" }, okFresh], { audit: true });
    expect(audit).toContain("nightly audit");
  });

  it("names the extra answers in the shape it prints", () => {
    const shape = REGISTRY.find((r) => r.id === "pr-report")!.shape;
    expect(shape).toContain("not_affected");
    expect(shape).toContain("could_not_do");
  });
});

describe("two descriptions of one missing thing", () => {
  it("match when one holds the other or they share at least half their words, and not otherwise", () => {
    expect(namesSameThing("a test mail service", "A test mail service the app can send to")).toBe(true);
    expect(namesSameThing("a mail server for sign-up emails", "test mail server to receive sign-up emails")).toBe(true);
    expect(namesSameThing("a test mail service", "a browser that prints pdf files")).toBe(false);
    expect(namesSameThing("", "x")).toBe(false);
  });
});
