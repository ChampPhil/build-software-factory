import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { upgradePrReportV1, upgradeStoredReport } from "@bsf/shared";
import type { GitHub } from "../src/lib/github.js";
import { FactoryStore, json, workItemPath } from "../src/lib/store.js";
import { brainstormPath } from "../src/commands/brainstorm.js";
import { loadManifestAt } from "../src/commands/sandbox.js";
import { judged, verifierOutcome } from "../src/commands/verdict.js";
import { readStoredReport, reportPath, type StoredReport } from "../src/commands/pr-report.js";
import { MIGRATIONS } from "../src/commands/migrate.js";
import { validate, validateMajor } from "../src/lib/schema.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";

/**
 * Records the previous release (1.0.2) wrote must still read after an upgrade.
 *
 * Upgrades land on their own, so a request that was part-way through when one
 * arrived is the normal case. A release that cannot read what the last one
 * wrote breaks every such request, so these fixtures are the shapes 1.0.2
 * stored, kept as they were written.
 */

const fixture = <T>(name: string): T => JSON.parse(readFileSync(resolve(__dirname, "fixtures/v1.0.2", name), "utf8")) as T;
const WI = "wi_01JD8Z0000000000000000000A";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

type Doc = Record<string, unknown>;

async function seeded() {
  const data = fakeDataGitHub();
  const gh = { ...data.gh, repo: "o/r", get: data.gh.get.bind(data.gh), send: data.gh.send.bind(data.gh) } as unknown as GitHub;
  const store = new FactoryStore(gh);
  // Written straight to the ref: a new release's own write path would refuse what an old one wrote, which is the point.
  await store.data.commit(
    [
      { path: workItemPath(WI), content: json(fixture("work-item.json")) },
      { path: brainstormPath(WI), content: json(fixture("brainstorm.json")) },
      { path: reportPath(WI, "verifier"), content: json(fixture("verifier-report.json")) },
    ],
    "seed",
  );
  return store;
}

describe("a work item and a conversation written by 1.0.2", () => {
  it("really are the shapes this release writes shorter", () => {
    const item = fixture<{ spec: { plan: string }; promises: string[] }>("work-item.json");
    expect(item.spec.plan.length).toBeGreaterThan(400);
    expect(item.promises.every((p) => p.length > 160)).toBe(true);
  });

  it("are read whole, however long their plan and promises are", async () => {
    const store = await seeded();
    const item = await store.get<{ spec: { plan: string }; promises: string[] }>(workItemPath(WI), "work-item");
    expect(item?.spec.plan.length).toBeGreaterThan(400);
    expect(item?.promises).toHaveLength(2);
    const talk = await store.get<{ summaries: { promises: string[] }[] }>(brainstormPath(WI), "brainstorm");
    expect(talk?.summaries[0]?.promises[0]?.length).toBeGreaterThan(160);
  });
});

describe("a sandbox manifest written by 1.0.2", () => {
  it("still loads, with its stub's capture record and the reports that amended it", () => {
    const path = resolve(__dirname, "fixtures/v1.0.2/sandbox-manifest.json");
    const loaded = loadManifestAt(path);
    expect(loaded).toMatchObject({ kind: "ok" });
  });
});

describe("a report stored by 1.0.2", () => {
  const old = fixture<StoredReport>("verifier-report.json");

  it("is in the old shape, which the kept schema accepts and the current one does not", () => {
    expect(validateMajor("pr-report", 1, old.report).ok).toBe(true);
    expect(validate("pr-report", old.report).ok).toBe(false);
  });

  it("is upgraded by the registered migration to a report the current schema accepts", () => {
    const step = MIGRATIONS.find((m) => m.schema === "pr-report" && m.from === 1);
    expect(step?.to).toBe(2);
    expect(step?.up).toBe(upgradePrReportV1);
    const up = step!.up(old.report as unknown as Doc);
    const checked = validate("pr-report", up);
    expect(checked.ok, JSON.stringify(checked.ok ? [] : checked.errors)).toBe(true);
    expect(up["schema"]).toBe("pr-report/2");
  });

  it("keeps every answer, in the new words", () => {
    const up = upgradePrReportV1(old.report as unknown as Doc) as { answers: Doc[] };
    expect(up.answers.map((a) => a["answer"])).toEqual(["holds", "broken", "not_checked"]);
    // The old shape did not say how it was seen, and nothing can tell now: the weaker claim.
    expect(up.answers[0]).toMatchObject({ seen: "tests", evidence: "Opened /invoices, pressed Export and read the file: five rows." });
    expect(up.answers[1]).toMatchObject({ why: "The file had one row of data in it." });
    expect(up.answers[2]).toMatchObject({ why: "The sandbox has no customer without an email address." });
  });

  it("keeps what the old verdict and lists said, as problems that stop a change it rejected", () => {
    const up = upgradePrReportV1(old.report as unknown as Doc) as { problems: { what: string; blocks: boolean; next: string }[] };
    expect(up.problems.map((p) => p.what)).toEqual(["Export lists every invoice", "The page title says undefined", "The help page was not updated"]);
    expect(up.problems.every((p) => p.blocks && p.next === "retry")).toBe(true);
  });

  it("does not stop a change the old verdict did not reject, except for what was left not done", () => {
    const passed = { ...old.report, verdict: "pass" } as unknown as Doc;
    const up = upgradePrReportV1(passed) as { problems: { what: string; blocks: boolean }[] };
    expect(up.problems.map((p) => [p.what, p.blocks])).toEqual([
      ["Export lists every invoice", false],
      ["The page title says undefined", false],
      ["The help page was not updated", true],
    ]);
  });

  it("falls back to the old reason, then to a plain note, when a fulfilled answer carried no evidence", () => {
    const bare = { schema: "pr-report/1", summary: ["s"], blocks: [], answers: [{ promise: "p", answer: "fulfilled" }] };
    const up = upgradePrReportV1(bare) as { answers: { evidence: string }[] };
    expect(up.answers[0]?.evidence).toBe("recorded by an earlier release");
    expect(validate("pr-report", upgradePrReportV1(bare)).ok).toBe(true);
  });

  it("keeps a failed verdict that gave no reason from reading as a clean change", () => {
    const up = upgradePrReportV1({ schema: "pr-report/1", summary: ["s"], blocks: [], verdict: "fail" }) as { problems: { blocks: boolean }[] };
    expect(up.problems).toHaveLength(1);
    expect(up.problems[0]?.blocks).toBe(true);
    expect(validate("pr-report", upgradePrReportV1({ schema: "pr-report/1", summary: ["s"], blocks: [], verdict: "fail" })).ok).toBe(true);
  });

  it("leaves a report of today's shape, and null, alone", () => {
    const now = { report: { schema: "pr-report/2", summary: ["s"], blocks: [] } };
    expect(upgradeStoredReport(now)).toBe(now);
    expect(upgradeStoredReport(null)).toBeNull();
  });

  it("is read upgraded, and what is stored is not rewritten", async () => {
    const store = await seeded();
    const read = await readStoredReport(store, WI, "verifier");
    expect(read?.report.schema).toBe("pr-report/2");
    expect(read?.report.answers?.[0]?.answer).toBe("holds");
    const raw = await store.data.readJson<StoredReport>(reportPath(WI, "verifier"));
    expect((raw?.report as { schema: string }).schema).toBe("pr-report/1");
  });

  it("decides the way the old release's verdict said: the change failed", () => {
    const stored = upgradeStoredReport(old);
    const promises = old.report.answers!.map((a) => (a as { promise: string }).promise);
    const outcome = judged(stored, promises, []);
    expect(outcome.verdict).toBe("fail");
    expect(outcome.decision.failed.map((f) => f.what)).toEqual(
      expect.arrayContaining([promises[1], "Export lists every invoice", "The page title says undefined", "The help page was not updated"]),
    );
    expect(outcome.decision.needs.join(" ")).toContain("The sandbox has no customer without an email address.");
  });

  it("decides a change whose old answers were all fulfilled and verdict was pass as a pass", () => {
    const clean = upgradeStoredReport({
      ...old,
      report: {
        schema: "pr-report/1",
        summary: ["All good."],
        blocks: [],
        verdict: "pass",
        answers: [{ promise: "It works", answer: "fulfilled", evidence: "Used it." }],
      },
    } as unknown as StoredReport);
    expect(judged(clean, ["It works"], []).verdict).toBe("pass");
  });

  it("is what the verifier's verdict is read from after the upgrade", async () => {
    const store = await seeded();
    const outcome = await verifierOutcome(store, WI, COMMIT);
    expect(outcome.verdict).toBe("fail");
    expect(outcome.findings.map((f) => f.check)).toEqual(
      expect.arrayContaining(["Export lists every invoice", "The page title says undefined", "The help page was not updated"]),
    );
    expect(outcome.stored?.report.schema).toBe("pr-report/2");
  });
});
