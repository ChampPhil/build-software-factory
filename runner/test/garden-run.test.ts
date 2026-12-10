import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// An in-memory data ref: gardening is tested for what it files and records,
// not for the Git Data API calls the store makes.
const files = new Map<string, string>();
vi.mock("../src/lib/store.js", async (orig) => {
  const real = await orig<typeof import("../src/lib/store.js")>();
  class FactoryStore {
    data = { readJson: async <T>(p: string): Promise<T | null> => (files.has(p) ? (JSON.parse(files.get(p)!) as T) : null) };
    async get<T>(p: string): Promise<T | null> {
      return this.data.readJson<T>(p);
    }
    async ledger(now: string) {
      return (await this.get(real.LEDGER)) ?? real.emptyLedger(now);
    }
    async put(changes: { path: string; content: string | null }[]) {
      for (const c of changes) {
        if (c.content === null) files.delete(c.path);
        else {
          const schema = real.schemaFor(c.path);
          if (schema !== null) (await import("../src/lib/schema.js")).assertValid(schema, JSON.parse(c.content));
          files.set(c.path, c.content);
        }
      }
      return "sha";
    }
  }
  return { ...real, FactoryStore };
});
const dispatched: string[] = [];
vi.mock("../src/commands/dispatch-run.js", () => ({
  dispatchRun: vi.fn(async (o: { workItem: string }) => {
    dispatched.push(o.workItem);
    return { sent: true };
  }),
}));

const garden = await import("../src/commands/garden.js");
const { LEDGER, workItemPath } = await import("../src/lib/store.js");
const { AUDIT_PATH, headCommit } = await import("../src/lib/garden-audit.js");

import type { Guardrail, GuardrailList } from "../src/lib/guardrails.js";
import type { GardenAudit } from "../src/lib/garden-audit.js";
import type { GardenChecked, GardenAI } from "../src/commands/garden.js";

const gh = {} as never;
const NOW = "2026-12-09T03:00:00Z";
const base = { why: "It keeps the code honest.", origin: "setup" as const, status: "active" as const };
const staticRule: Guardrail = { ...base, id: "no-any", kind: "static", title: "No loose types", rule: "Never use any.", scope: ["src/**"], tool: { id: "eslint", rule: "no-explicit-any" } };
const otherRule: Guardrail = { ...base, id: "no-log", kind: "static", title: "No stray logs", rule: "No console logs.", scope: ["src/**"], tool: { id: "eslint", rule: "no-console" } };
const proseRule: Guardrail = { ...base, id: "server-checks", kind: "prose", title: "Check input on the server", rule: "Server code rejects bad input.", scope: ["src/**"], bad: "trust it", good: "check it" };
const runtimeRule: Guardrail = { ...base, id: "signup-works", kind: "runtime", title: "Sign-up works", rule: "A new person can sign up.", scope: ["web"], steps: ["Open sign-up"], must_be_true: ["Welcome shows"] };
const listOf = (...g: Guardrail[]): GuardrailList => ({ schema: "guardrails/1", guardrails: g });

const found = (rule: string, file: string) => ({ rule, file, line: 1, message: `bad ${rule}`, severity: "error" as const });
const checkedWith = (findings: ReturnType<typeof found>[], over: Partial<GardenChecked> = {}): GardenChecked => ({
  plan: { since: garden.EMPTY_TREE, changed: null, formal: [] },
  static: { results: [{ tool: "eslint", counts: {}, findings, unavailable: false, detail: "" }], unavailable: [] },
  formal: { passed: [], failed: [] },
  ...over,
});

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "garden-run-"));
  const git = (...a: string[]): void => void execFileSync("git", a, { cwd: root, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  mkdirSync(join(root, "src"), { recursive: true });
  for (const f of ["a", "b", "c"]) writeFileSync(join(root, `src/${f}.ts`), `export const ${f} = 1;\n`);
  writeFileSync(join(root, "README.md"), "hello\n");
  git("add", "-A");
  git("commit", "-qm", "one");
});

beforeEach(() => {
  files.clear();
  dispatched.length = 0;
});

const ledger = (): { open: { work_item: string; pipeline: string; fixes?: string[] }[] } => JSON.parse(files.get(LEDGER) ?? '{"open":[]}') as { open: { work_item: string; pipeline: string; fixes?: string[] }[] };
const items = (): { id: string; title: string; body: string }[] =>
  ledger().open.map((o) => JSON.parse(files.get(workItemPath(o.work_item))!) as { id: string; title: string; body: string });
const audit = (): GardenAudit => JSON.parse(files.get(AUDIT_PATH)!) as GardenAudit;
const run = (over: Partial<Parameters<typeof garden.runGarden>[0]> & { checked: GardenChecked; list: GuardrailList }) =>
  garden.runGarden({ gh, now: NOW, root, surfaces: [], ai: null, ...over });

describe("filing the night's cleanup", () => {
  it("files one item per class, each listing its files, and starts them in the free slots", async () => {
    const r = await run({
      list: listOf(staticRule, otherRule),
      checked: checkedWith([found("no-explicit-any", "src/a.ts"), found("no-explicit-any", "src/b.ts"), found("no-console", "src/c.ts")]),
      freeSlots: 1,
    });
    expect(r.violations).toBe(3);
    expect(r.byKind.static).toBe(3);
    expect(r.filed).toHaveLength(2);
    expect(r.dispatched).toHaveLength(1);
    expect(items().map((i) => i.title).sort()).toEqual(["Gardening: No loose types", "Gardening: No stray logs"]);
    const anyItem = items().find((i) => i.title.includes("loose"))!;
    expect(anyItem.body).toContain("Files:\n- src/a.ts\n- src/b.ts");
    expect(ledger().open.every((o) => o.pipeline === "gardening")).toBe(true);
    expect(ledger().open.find((o) => o.work_item === anyItem.id)?.fixes).toEqual(["no-any"]);
  });

  it("files nothing and records a quiet night when nothing is wrong", async () => {
    const r = await run({ list: listOf(staticRule), checked: checkedWith([]) });
    expect(r.filed).toEqual([]);
    expect(files.has(LEDGER)).toBe(false);
    expect(audit().last_run).toMatchObject({ found: 0, filed: 0, waiting: 0 });
    expect(audit().commit).toBe(headCommit(root));
  });

  it("splits one class over more files than a pull request may touch", async () => {
    const many = Array.from({ length: 25 }, (_, i) => found("no-explicit-any", `src/gen${String(i).padStart(2, "0")}.ts`));
    const r = await run({ list: listOf(staticRule), checked: checkedWith(many) });
    expect(r.filed).toHaveLength(2);
    expect(items().map((i) => i.body.split("\nFiles:\n")[1]!.trim().split("\n").length).sort((a, b) => a - b)).toEqual([5, 20]);
    expect(items().map((i) => i.title).sort()).toEqual(["Gardening: No loose types (part 1 of 2)", "Gardening: No loose types (part 2 of 2)"]);
  });

  it("does not touch files an open gardening item already changes", async () => {
    await run({ list: listOf(staticRule), checked: checkedWith([found("no-explicit-any", "src/a.ts")]) });
    expect(ledger().open).toHaveLength(1);
    const next = await run({
      list: listOf(staticRule), now: "2026-12-10T03:00:00Z",
      checked: checkedWith([found("no-explicit-any", "src/a.ts"), found("no-explicit-any", "src/b.ts")]),
    });
    expect(next.filed).toHaveLength(1);
    expect(ledger().open).toHaveLength(2);
    expect(items().map((i) => i.body.split("\nFiles:\n")[1]!.trim())).toEqual(["- src/a.ts", "- src/b.ts"]);
  });

  it("holds back a class whose files another class is changing tonight, and says so", async () => {
    const r = await run({
      list: listOf(staticRule, otherRule),
      checked: checkedWith([found("no-explicit-any", "src/a.ts"), found("no-explicit-any", "src/b.ts"), found("no-console", "src/b.ts")]),
    });
    expect(r.filed).toHaveLength(1);
    expect(r.held).toEqual(["no-log"]);
  });

  it("plans without writing anything", async () => {
    const r = await run({ list: listOf(staticRule), checked: checkedWith([found("no-explicit-any", "src/a.ts")]), plan: true });
    expect(r.filed).toEqual(["(planned) no-any"]);
    expect(files.size).toBe(0);
    expect(dispatched).toEqual([]);
  });
});

describe("formal checks and the commit the record holds", () => {
  const formal: Guardrail = {
    ...base, id: "claim-limit", kind: "formal", title: "Never more than N claims", rule: "Never.", scope: ["src/**"],
    spec: ".factory/guardrails/formal/claim-limit", covers: ["src/**"], command: "tlc", time_limit_s: 30, seeded_violation: "Broken.tla",
  };

  it("moves the record's commit to the head when every formal check held", async () => {
    await run({ list: listOf(formal), checked: checkedWith([], { formal: { passed: ["claim-limit"], failed: [] } }) });
    expect(audit().commit).toBe(headCommit(root));
  });

  it("keeps the old commit when a formal check failed, so it runs again tomorrow, and files the cleanup", async () => {
    const r = await run({
      list: listOf(formal),
      checked: checkedWith([], { plan: { since: garden.EMPTY_TREE, changed: null, formal: ["claim-limit"] }, formal: { passed: [], failed: [{ id: "claim-limit", why: "the checker rejected it" }] } }),
    });
    expect(r.byKind.formal).toBe(3);
    expect(audit().commit).toBe(garden.EMPTY_TREE);
    expect(items()[0]?.title).toBe("Gardening: Never more than N claims");
  });
});

interface FakeAI extends GardenAI {
  readonly flagged: () => number;
  readonly settled: { usd: number }[];
}

/** A model that flags line 1 of every file it is shown; `verdict` says, for the code shown, whether that is a real break. */
function ai(verdict: string | ((shown: string) => string), opts: { refused?: string } = {}): FakeAI {
  const settled: { usd: number }[] = [];
  let flagged = 0;
  return {
    flagged: () => flagged,
    settled,
    flagModel: "claude-haiku-5-5",
    confirmModel: "claude-sonnet-5-5",
    flag: (async () => {
      flagged += 1;
      return { text: '{"flags":[{"rule":"server-checks","line":1,"why":"maybe"}]}', tokensIn: 100, tokensOut: 20 };
    }),
    confirm: (async (_system: string, user: string) => ({ text: typeof verdict === "string" ? verdict : verdict(user), tokensIn: 100, tokensOut: 5 })),
    reserve: async () => (opts.refused === undefined ? { allowanceUsd: 5 } : { refused: opts.refused }),
    settle: async (spent) => void settled.push({ usd: spent.usd }),
  };
}

describe("reading the written rules", () => {
  it("files what the stronger model confirms, and records only the files it found clean", async () => {
    // a.ts is confirmed as broken; the others are not.
    const model = ai((shown) => (shown.includes("export const a ") ? "YES: no check." : "NO: fine."));
    const r = await run({ list: listOf(proseRule), checked: checkedWith([]), ai: model });
    expect(r.byKind.prose).toBe(1);
    expect(r.filed).toHaveLength(1);
    expect(items()[0]?.body).toContain("src/a.ts:1: no check.");
    expect(Object.keys(audit().files).sort()).toEqual(["src/b.ts", "src/c.ts"]);
    expect(model.settled).toHaveLength(1);
    expect(model.settled[0]!.usd).toBeGreaterThan(0);
  });

  it("reads nothing on the next night when no file and no rule changed", async () => {
    const model = ai("NO: fine.");
    await run({ list: listOf(proseRule), checked: checkedWith([]), ai: model });
    const first = model.flagged();
    expect(first).toBe(3);
    await run({ list: listOf(proseRule), checked: checkedWith([]), ai: model, now: "2026-12-10T03:00:00Z" });
    expect(model.flagged()).toBe(first);
  });

  it("reads every file again when a prose rule is changed", async () => {
    const model = ai("NO: fine.");
    await run({ list: listOf(proseRule), checked: checkedWith([]), ai: model });
    const before = model.flagged();
    await run({ list: listOf({ ...proseRule, rule: "Server code rejects bad input and says why." }), checked: checkedWith([]), ai: model, now: "2026-12-10T03:00:00Z" });
    expect(model.flagged()).toBe(before + 3);
  });

  it("says what it left, and records nothing it did not read, when the budget gives it nothing", async () => {
    const model = ai("NO", { refused: "$9.00 of gardening's $8.75 share is spent or held" });
    const r = await run({ list: listOf(proseRule), checked: checkedWith([]), ai: model });
    expect(r.unread).toBe(3);
    expect(model.flagged()).toBe(0);
    expect(audit().files).toEqual({});
    expect(audit().last_run?.waiting).toBe(3);
    expect(audit().last_run?.note).toContain("They go first next run.");
    expect(r.notes.join(" ")).toContain("did not start");
  });

  it("leaves the written rules for a night with a model key", async () => {
    const r = await run({ list: listOf(proseRule), checked: checkedWith([]), ai: null });
    expect(r.unread).toBe(3);
    expect(audit().last_run?.note).toContain("no model key");
  });
});

describe("auditing the running app", () => {
  const web = [{ name: "web", paths: ["web/**"] }];
  const list = listOf(runtimeRule);

  it("asks the verifier to answer the checks of a part that was never audited", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    expect(r.runtime?.parts).toEqual(["web"]);
    const asked = JSON.parse(files.get(garden.RUNTIME_AUDIT_PATH)!) as { work_item: string; commit: string; parts: string[] };
    expect(asked).toMatchObject({ work_item: r.runtime?.workItem, commit: headCommit(root), parts: ["web"] });
    const item = JSON.parse(files.get(workItemPath(asked.work_item))!) as { promises: string[]; body: string };
    expect(item.promises).toHaveLength(1);
    expect(item.promises[0]).toContain("Sign-up works");
    expect(item.body).toContain("Nothing is being changed");
    // It builds nothing, so it is not in the ledger and nothing dispatches it.
    expect(files.has(LEDGER)).toBe(false);
    expect(dispatched).toEqual([]);
  });

  it("does not ask again for a part nothing changed in", async () => {
    await run({ list, checked: checkedWith([]), surfaces: web });
    const done = audit();
    files.set(AUDIT_PATH, JSON.stringify({ ...done, parts: { web: headCommit(root) } }));
    files.delete(garden.RUNTIME_AUDIT_PATH);
    const r = await run({ list, checked: checkedWith([]), surfaces: web, now: "2026-12-10T03:00:00Z" });
    expect(r.runtime).toBeNull();
  });

  /** What the verifier stored for the audit item, answering its one promise. */
  const verifierSaid = (workItem: string, commit: string, answer: object): void => {
    files.set(
      `reports/${workItem}/verifier.json`,
      JSON.stringify({
        role: "verifier", attempt: 1, commit,
        report: { schema: "pr-report/2", summary: [], blocks: [], answers: [{ promise: "Sign-up works. Do: Open sign-up. Then this must be true: Welcome shows.", ...answer }] },
        media_commit: null, media_prefix: "", inline: {}, problems: [], stored_at: NOW,
      }),
    );
  };

  it("records a part as audited when every check holds, and removes the audit item", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    verifierSaid(r.runtime!.workItem, r.runtime!.commit, { answer: "holds", seen: "directly", evidence: "signed up" });
    const res = await garden.runtimeResult({ gh, now: NOW, list });
    expect(res?.held).toEqual(["signup-works"]);
    expect(res?.filed).toEqual([]);
    expect(audit().parts).toEqual({ web: r.runtime!.commit });
    expect(files.has(workItemPath(r.runtime!.workItem))).toBe(false);
    expect(files.has(garden.RUNTIME_AUDIT_PATH)).toBe(false);
  });

  it("files cleanup for a broken check and leaves the part unrecorded, so it is asked again", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    verifierSaid(r.runtime!.workItem, r.runtime!.commit, { answer: "broken", why: "the button does nothing" });
    const res = await garden.runtimeResult({ gh, now: NOW, list, freeSlots: 5 });
    expect(res?.broken).toEqual(["signup-works"]);
    expect(res?.filed).toHaveLength(1);
    expect(res?.dispatched).toHaveLength(1);
    expect(items()[0]?.body).toContain('In "web": the button does nothing');
    expect(audit().parts).toEqual({});
    expect(audit().last_run?.found).toBe(1);
  });

  it("leaves a part unrecorded when its check was not answered", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    verifierSaid(r.runtime!.workItem, r.runtime!.commit, { answer: "not_checked", why: "the app would not start" });
    const res = await garden.runtimeResult({ gh, now: NOW, list });
    expect(res?.unanswered).toEqual(["signup-works"]);
    expect(res?.filed).toEqual([]);
    expect(audit().parts).toEqual({});
    expect(audit().last_run?.note).toContain("go first next run");
  });

  it("leaves a part unrecorded when its check was answered not affected: an audit has no change to judge", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    verifierSaid(r.runtime!.workItem, r.runtime!.commit, { answer: "not_affected", why: "nothing changed" });
    const res = await garden.runtimeResult({ gh, now: NOW, list });
    expect(res?.unanswered).toEqual(["signup-works"]);
    expect(res?.held).toEqual([]);
    expect(audit().parts).toEqual({});
  });

  it("counts could not do as unanswered and files a sandbox report naming what is missing", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    verifierSaid(r.runtime!.workItem, r.runtime!.commit, { answer: "could_not_do", why: "the mail service is not there", missing: "a test mail service" });
    const res = await garden.runtimeResult({ gh, now: NOW, list });
    expect(res?.unanswered).toEqual(["signup-works"]);
    expect(audit().parts).toEqual({});
    const reports = [...files.entries()].filter(([k]) => k.startsWith("sandbox-reports/"));
    expect(reports).toHaveLength(1);
    expect(JSON.parse(reports[0]![1])).toMatchObject({ role: "verifier", needs: "a test mail service" });
  });

  it("asks the audit's verifier to do every check and to say so when the sandbox lacks something", async () => {
    const r = await run({ list, checked: checkedWith([]), surfaces: web });
    const asked = JSON.parse(files.get(garden.RUNTIME_AUDIT_PATH)!) as { work_item: string };
    const item = JSON.parse(files.get(workItemPath(asked.work_item))!) as { body: string };
    expect(r.runtime).not.toBeNull();
    expect(item.body).toContain("could_not_do");
    expect(item.body).toContain("no check can be");
  });

  it("does nothing when no audit was asked for", async () => {
    expect(await garden.runtimeResult({ gh, now: NOW, list })).toBeNull();
  });
});

describe("what setup records", () => {
  it("writes the record so that the first night has nothing to read", async () => {
    const list = listOf(proseRule, runtimeRule);
    const a = await garden.recordAudit({ gh, root, now: NOW, list, surfaces: [{ name: "web", paths: ["web/**"] }] });
    expect([...Object.keys(a.files)].sort()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(a.parts).toEqual({ web: headCommit(root) });
    expect(JSON.parse(files.get(AUDIT_PATH)!)).toEqual(a);
    const model = ai("NO");
    const r = await run({ list, checked: checkedWith([]), ai: model, surfaces: [{ name: "web", paths: ["web/**"] }] });
    expect(model.flagged()).toBe(0);
    expect(r.runtime).toBeNull();
  });
});
