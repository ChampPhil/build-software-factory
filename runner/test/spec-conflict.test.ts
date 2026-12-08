import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { limitOn, planProblems, readConflicts, reviewFiles, sentencesIn, specProblems, writtenPromiseProblems } from "../src/commands/spec-gate.js";
import { validate } from "../src/lib/schema.js";
import { conflictHold, conflictQuestion } from "../src/commands/spec-conflicts.js";
import { writeSpec } from "../src/commands/role-io.js";
import { FactoryStore, LEDGER, emptyLedger, json, workItemPath } from "../src/lib/store.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";
import { roleText } from "./helpers/role-text.js";
import type { GitHub } from "../src/lib/github.js";

const root = (() => {
  const d = mkdtempSync(join(tmpdir(), "bsf-spec-"));
  mkdirSync(join(d, "lib"));
  writeFileSync(join(d, "lib/invoices.ts"), "a\nb\nc\n");
  return d;
})();
const base = { root, protectedPaths: [".github/workflows/**", ".github/reviews/**", ".railway/**"] };
const research = [{ claim: "x", source: "lib/invoices.ts" }];
const conflict = {
  file: ".github/workflows/docs.yml",
  rule: "CONTRIBUTING.md (Docs)",
  limit: "no token the factory holds may write workflows",
  instead: "add the docs check to the existing test script",
};

describe("a planned file is free, for review, or impossible (the policy decides, not a fixed list)", () => {
  it("sends a protected path for review when the policy says request-review", () => {
    expect(limitOn(".railway/config.json", base)).toEqual({ kind: "review" });
    expect(reviewFiles(["lib/a.ts", ".railway/config.json", ".github/reviews/x.md"], base)).toEqual([".railway/config.json", ".github/reviews/x.md"]);
    expect(specProblems({ ...base, spec: { files: [".railway/config.json"], research } })).toEqual([]);
  });
  it("lets a pipeline's own exclusion and an `allowed` policy through without review", () => {
    expect(limitOn(".railway/config.json", { ...base, pipelineExclusions: [".railway/"] })).toEqual({ kind: "free" });
    expect(limitOn(".railway/config.json", { ...base, protectedFilesPolicy: "allowed" })).toEqual({ kind: "free" });
  });
  it("refuses a protected path only when the policy refuses it", () => {
    expect(limitOn(".railway/config.json", { ...base, protectedFilesPolicy: "blocked" }).kind).toBe("cannot");
    expect(limitOn(".railway/config.json", { ...base, protectedFilesPolicy: "fallback-to-issue" }).kind).toBe("cannot");
  });
  it("never lets .github/workflows/ through: no factory token can push it", () => {
    for (const protectedFilesPolicy of ["request-review", "allowed"] as const) {
      expect(limitOn(".github/workflows/ci.yml", { ...base, protectedFilesPolicy, pipelineExclusions: [".github/"] }).kind).toBe("cannot");
    }
  });
  it("tells a plan that lists such a file to raise it as a conflict", () => {
    const problems = specProblems({ ...base, spec: { files: [".github/workflows/ci.yml"], research } }).join();
    expect(problems).toContain("conflicts");
    expect(problems).not.toContain("CONFLICT:");
  });
  it("accepts the same file once it is raised and left out of files", () => {
    expect(specProblems({ ...base, spec: { files: ["lib/invoices.ts"], conflicts: [conflict], research } })).toEqual([]);
  });
  it("rejects a file that is in both files and conflicts", () => {
    expect(specProblems({ ...base, spec: { files: [conflict.file], conflicts: [conflict], research } }).join()).toContain("both files and conflicts");
  });
});

describe("a conflict is a structured field, not a paragraph", () => {
  it("needs the file, the rule, the limit and what the plan does instead", () => {
    expect(readConflicts([conflict]).problems).toEqual([]);
    for (const k of ["file", "rule", "limit", "instead"] as const) {
      const { [k]: _, ...partial } = conflict;
      expect(readConflicts([partial]).problems.join()).toContain(k);
    }
    expect(readConflicts("nope").problems).toEqual(["conflicts must be a list"]);
  });
  it("is in the spec schema, with the same four required fields", () => {
    const schema = JSON.parse(readFileSync(resolve(__dirname, "../../schema/work-item.json"), "utf8")) as {
      properties: { spec: { oneOf: { properties?: Record<string, { items?: { required: string[] } }> }[] } };
    };
    const spec = schema.properties.spec.oneOf[1]!.properties!;
    expect(spec["conflicts"]!.items!.required).toEqual(["file", "rule", "limit", "instead"]);
  });
  it("is asked about in plain words that name every conflict, its rule, its limit and the choices", () => {
    const q = conflictQuestion([conflict, { ...conflict, file: ".github/workflows/b.yml" }]);
    for (const w of [conflict.file, ".github/workflows/b.yml", conflict.rule, conflict.limit, conflict.instead, "go on", "leave it out"]) expect(q).toContain(w);
    expect(q).toContain("stopped before building anything");
  });
  it("holds the work item for a person, with the one thing that clears it", () => {
    expect(conflictHold([conflict], "#5", "2026-12-04T10:00:00Z")).toMatchObject({ kind: "person", who: "you", ref: "#5", since: "2026-12-04T10:00:00Z" });
  });
});

describe("the plan is short enough to read whole", () => {
  it("counts sentences without splitting on file names or abbreviations", () => {
    expect(sentencesIn("Export adds a button in lib/export.ts. It downloads a CSV, e.g. the invoices.")).toBe(2);
    expect(sentencesIn("One.\n\nTwo is another paragraph.")).toBe(2);
  });
  it("accepts 3 sentences within 400 characters", () => {
    expect(planProblems("Adds a button. It downloads a CSV. Nothing else changes.")).toEqual([]);
  });
  it("refuses a fourth sentence, or more than 400 characters, and says how to fix it", () => {
    expect(planProblems("A. B. C. D is here.").join()).toContain("at most 3 sentences");
    const long = `${"word ".repeat(100)}ends.`;
    expect(planProblems(long).join()).toContain("400 characters");
    expect(specProblems({ ...base, spec: { plan: long, research } }).join()).toContain("400 characters");
  });
});

describe("the limits are held where new text is written, not in the stored record", () => {
  const longPlan = `${"word ".repeat(100)}ends.`;
  const stored = (spec: unknown, promises: string[]) => ({
    schema: "work-item/1",
    id: "wi_00000000000000000000000000",
    created_at: "2000-01-01T00:00:00Z",
    source: { kind: "dashboard", actor: "x" },
    trigger_class: "request",
    pipeline: "product_work",
    title: "t",
    body: "",
    priority: "normal",
    fingerprint: `sha256:${"0".repeat(64)}`,
    status: "queued",
    runs: [],
    pr: null,
    parent: null,
    related: [],
    spec,
    promises,
  });

  it("the stored work item reads a plan and promises of any length an earlier release allowed", () => {
    const res = validate("work-item", stored({ plan: longPlan, acceptance_checks: ["a"] }, ["p".repeat(900)]));
    expect(res.ok, JSON.stringify(res.ok ? [] : res.errors)).toBe(true);
  });

  it("a promise the spec writes is held to 160 characters by the spec gate, which bsf check and write-spec both run", () => {
    const long = "p".repeat(161);
    expect(writtenPromiseProblems(["fine", long]).join()).toContain("Promise 2 is 161 characters");
    expect(writtenPromiseProblems(["p".repeat(160)])).toEqual([]);
    expect(specProblems({ ...base, spec: { plan: "Adds a button.", research, promises: [long] } }).join()).toContain("at most 160 characters");
  });
});

describe("the spec prompt lets the repository's own rules decide", () => {
  const t = roleText("spec");
  it("reads the repository's rules and raises conflicts in the structured field", () => {
    for (const w of ["repo-prose.md", "wiki", "`conflicts`", "conflicts_raised", "3 sentences and 400 characters"]) expect(t).toContain(w);
    expect(t).not.toContain("CONFLICT:");
  });
  it("carries no fixed rule against a file the repository's rules may require", () => {
    expect(t).not.toMatch(/plan a new markdown file/i);
    expect(t).not.toMatch(/should be split/i);
  });
});

/** A work item on a fake data ref, and the issue comments the factory posts on it. */
async function world() {
  const data = fakeDataGitHub();
  const comments: string[] = [];
  const gh = {
    repo: "o/r",
    get: async (p: string) => (p.includes("/issues/5/comments") ? comments.map((body) => ({ body })) : (data.gh as unknown as { get(p: string): Promise<unknown> }).get(p)),
    send: async (m: string, p: string, b: Record<string, unknown>) => {
      if (m === "POST" && p === "repos/o/r/issues/5/comments") {
        comments.push(String(b["body"]));
        return {};
      }
      return (data.gh as unknown as { send(m: string, p: string, b: unknown): Promise<unknown> }).send(m, p, b);
    },
  } as unknown as GitHub;
  const WI = "wi_01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const now = "2026-12-04T10:00:00Z";
  const item = { schema: "work-item/1", id: WI, created_at: now, source: { kind: "issue", ref: "#5", actor: "philip", via: null }, trigger_class: "request", pipeline: "product_work", title: "t", body: "b", priority: "normal", fingerprint: `sha256:${"0".repeat(64)}`, status: "running", runs: [], pr: null, parent: null, related: [], spec: null, promises: ["It works."] };
  await new FactoryStore(gh).put(
    [
      { path: workItemPath(WI), content: json(item) },
      { path: LEDGER, content: json({ ...emptyLedger(now), open: [{ work_item: WI, pipeline: "product_work", status: "running", source_ref: "#5" }] }) },
    ],
    "seed",
  );
  const read = async () => (await new FactoryStore(gh).get<Record<string, unknown>>(workItemPath(WI), "work-item"))!;
  return { gh, WI, now, comments, read, ledger: () => new FactoryStore(gh).ledger(now) };
}

function specFile(spec: Record<string, unknown>): string {
  const f = join(mkdtempSync(join(tmpdir(), "bsf-spec-file-")), "spec.json");
  writeFileSync(f, JSON.stringify({ plan: "Adds a button.", acceptance_checks: ["Click it"], research, files: ["lib/invoices.ts"], ...spec }));
  return f;
}

describe("conflicts stop the pipeline before any build", () => {
  it("holds the work item for the person, asks on the issue, and stores no plan", async () => {
    const w = await world();
    const r = await writeSpec(w.gh, w.WI, specFile({ conflicts: [conflict] }), w.now, base);
    expect(r.held).toBe(true);
    const item = await w.read();
    // Not running: the run's next step (`bsf run status`) goes no further, so nothing is built.
    expect(item["status"]).toBe("queued");
    expect(item["blocked"]).toMatchObject({ kind: "person", who: "you", ref: "#5" });
    expect(item["spec"]).toBeNull();
    expect(item["conflicts_raised"]).toEqual([conflict]);
    expect((await w.ledger()).open[0]).toMatchObject({ status: "queued" });
    expect(w.comments).toHaveLength(1);
    expect(w.comments[0]).toContain(conflict.file);
    expect(w.comments[0]).toContain(conflict.instead);
  });
  it("asks again for a later, different conflict but never twice for the same one", async () => {
    const w = await world();
    await writeSpec(w.gh, w.WI, specFile({ conflicts: [conflict] }), w.now, base);
    await writeSpec(w.gh, w.WI, specFile({ conflicts: [conflict] }), w.now, base);
    expect(w.comments).toHaveLength(1);
    await writeSpec(w.gh, w.WI, specFile({ conflicts: [{ ...conflict, file: ".github/workflows/other.yml" }] }), w.now, base);
    expect(w.comments).toHaveLength(2);
  });
  it("stores the plan and goes on when there are none, naming the files a person must review", async () => {
    const w = await world();
    const r = await writeSpec(w.gh, w.WI, specFile({ files: ["lib/invoices.ts", ".railway/config.json"], conflicts: [] }), w.now, base);
    expect(r.held).toBeUndefined();
    const item = await w.read();
    expect(item["blocked"]).toBeUndefined();
    expect(item["spec"]).toMatchObject({ review_files: [".railway/config.json"] });
    expect(item["spec"]).not.toHaveProperty("conflicts");
    expect(w.comments).toHaveLength(0);
  });
});
