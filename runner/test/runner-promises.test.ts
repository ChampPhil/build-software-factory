import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import YAML from "yaml";
import type { GuardrailList, PolicyConfig } from "@bsf/shared";
import { withRequestedPipeline, parseChiefReply } from "../src/chat/chief-of-staff.js";
import { PIPELINE_BY_LABEL, readIssueEvent } from "../src/chat/issue-event.js";
import { runStaticGuardrails } from "../src/guardrails/engine.js";
import { handlePrReviewRevision } from "../src/commands/check-pr.js";
import { activeRunCount, SLOT_WAIT_NOTE } from "../src/work/dispatch.js";
import { assertValid } from "../src/lib/schema.js";
import type { GitHub } from "../src/lib/github.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const template = (name: string): unknown => YAML.parse(readFileSync(join(ROOT, "templates", "definition", name), "utf8"));

describe("the shipped settings carry only what the factory reads", () => {
  it("the shipped files are valid, and an older file with the removed keys is still valid", () => {
    expect(() => assertValid("factory", template("factory.yaml"))).not.toThrow();
    expect(() => assertValid("policy", template("policy.yaml"))).not.toThrow();
    const policy = template("policy.yaml") as PolicyConfig;
    expect(JSON.stringify(policy)).not.toContain("accept_label");
    expect(JSON.stringify(policy)).not.toContain("requires");
    const old = { ...policy, trust: { ...policy.trust, accept_label: "factory:accepted", require_write_access: true } };
    expect(() => assertValid("policy", old)).not.toThrow();
  });
});

describe("a request's labels choose its pipeline in code", () => {
  const run = (labels: string[], body = "Please look at this", association = "OWNER") => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-issue-"));
    try {
      const file = join(dir, "event.json");
      writeFileSync(file, JSON.stringify({ action: "opened", issue: { title: "Money rounding bug", body, labels: labels.map((name) => ({ name })), author_association: association, user: { type: "User" } } }));
      return readIssueEvent({ GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: file }, template("policy.yaml") as PolicyConfig);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("maps the harden and tidy labels to pipelines, and passes the title and labels on", () => {
    expect(PIPELINE_BY_LABEL).toEqual({ "factory:harden": "hardening", "factory:tidy": "gardening" });
    const harden = run(["factory:harden"]);
    expect(harden).toMatchObject({ pipeline: "hardening" });
    expect(harden).toHaveProperty("message", expect.stringContaining("Issue title: Money rounding bug"));
    expect(harden).toHaveProperty("message", expect.stringContaining("factory:harden"));
    expect(run(["factory:tidy"])).toMatchObject({ pipeline: "gardening" });
  });

  it("leaves an unlabelled request to the chief, and still ignores strangers", () => {
    expect(run([])).not.toHaveProperty("pipeline");
    expect(run(["factory:harden"], "x", "NONE")).toHaveProperty("skip");
  });

  it("makes the label win over the chief's own choice", () => {
    const parsed = parseChiefReply('```json\n{"action":"start_product_work","title":"t","spec_markdown":"s","reply":"ok"}\n```');
    expect(withRequestedPipeline(parsed, "hardening").launch?.pipeline).toBe("hardening");
    expect(withRequestedPipeline(parsed, undefined).launch?.pipeline).toBe("product_work");
  });
});

describe("static guardrails say how many rules ran", () => {
  const list = (rules: number): GuardrailList => ({
    schema: "guardrails/2",
    guardrails: Array.from({ length: rules }, (_, i) => ({
      id: `rule-${i}`, kind: "static" as const, status: "active" as const, title: `Rule ${i}`, why: "Keeps it right", paths: ["src/**"], command: "node -e \"process.exit(0)\"",
    })),
  } as unknown as GuardrailList);

  it("returns the count of rules that matched, zero when none applied", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-static-"));
    try {
      mkdirSync(join(dir, "src"));
      expect((await runStaticGuardrails(dir, ["src/a.ts"], list(2))).ran).toBe(2);
      expect((await runStaticGuardrails(dir, ["docs/a.md"], list(2))).ran).toBe(0);
      expect((await runStaticGuardrails(dir, ["src/a.ts"], list(0))).ran).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("only trusted reviewers start a paid rebuild", () => {
  it("turns a reviewer the policy does not trust away before touching anything", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-review-"));
    try {
      mkdirSync(join(dir, ".factory", "definition"), { recursive: true });
      writeFileSync(join(dir, ".factory", "definition", "policy.yaml"), readFileSync(join(ROOT, "templates", "definition", "policy.yaml"), "utf8"));
      const untouched = new Proxy({}, { get: () => { throw new Error("GitHub must not be called for an untrusted reviewer."); } }) as unknown as GitHub;
      for (const association of ["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR"]) {
        const r = await handlePrReviewRevision({ gh: untouched, repoDir: dir, prNumber: 1, reviewer: "stranger", association, reviewBody: "rebuild it", defaultBranch: "main" });
        expect(r.dispatched).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("run slots", () => {
  const item = (status: "running" | "queued" | "pr_open", waiting: string | null, ageMin: number, id = "wi_x") => ({
    id, status, waiting, updated_at: new Date(Date.now() - ageMin * 60_000).toISOString(),
  }) as never;

  it("counts runs that are going or just sent to start, and ignores held, finished and long-dead ones", () => {
    const now = new Date();
    const items = [
      item("running", null, 5, "a"), item("queued", null, 1, "b"),
      item("queued", SLOT_WAIT_NOTE, 1, "c"), item("pr_open", null, 1, "d"),
      item("running", null, 400, "e"), item("queued", null, 60, "f"),
    ];
    expect(activeRunCount(items, now)).toBe(2);
    expect(activeRunCount(items, now, "a")).toBe(1);
  });
});
