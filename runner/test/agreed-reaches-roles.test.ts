import { describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SUMMARY_ON_WORK_ITEM, PROMISE_MAX_CHARS } from "@bsf/shared";
import type { GitHub } from "../src/lib/github.js";
import { FactoryStore, LEDGER, emptyLedger, json, workItemPath } from "../src/lib/store.js";
import { brainstormPath, type Brainstorm } from "../src/commands/brainstorm.js";
import { agree } from "../src/commands/talk-agree.js";
import { fetchWorkItem } from "../src/commands/role-io.js";
import { promiseProblems } from "../src/commands/talk-agent.js";
import { writtenPromiseProblems } from "../src/commands/spec-gate.js";
import { systemPrompt, TALK_TOOLS } from "../src/commands/talk-prompt.js";
import { roleText } from "./helpers/role-text.js";
import { limitsText, sandboxText } from "../src/commands/talk-limits.js";
import { fakeDataGitHub } from "./helpers/fake-data-github.js";
import type { Policy } from "../src/lib/types.js";

const read = (p: string): string => readFileSync(resolve(__dirname, "../..", p), "utf8");
const WI = "wi_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const SAID = "2026-12-04T10:00:00Z";
const NOW = "2026-12-04T10:10:00Z";

interface SchemaNode {
  type?: string | string[];
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
}
const schema = (file: string): SchemaNode => JSON.parse(read(`schema/${file}`)) as SchemaNode;

/** A value for every field of the summary, made from the schema's own types: a new field gets one without anyone listing it. */
function filledSummary(): Record<string, unknown> {
  const props = schema("brainstorm.json").properties!["summaries"]!.items!.properties!;
  const out: Record<string, unknown> = {};
  for (const [key, node] of Object.entries(props)) {
    if (key === "duplicate_of") continue; // closes the request as a duplicate: tested apart
    out[key] =
      key === "at"
        ? SAID
        : node.type === "integer"
          ? 1
          : node.type === "array"
            ? [`a ${key} line`]
            : `a ${key} text`;
  }
  return out;
}

async function seeded(over: Record<string, unknown> = {}) {
  const data = fakeDataGitHub();
  const gh = { ...data.gh, repo: "o/r", get: data.gh.get.bind(data.gh), send: data.gh.send.bind(data.gh) } as unknown as GitHub;
  const summary = { ...filledSummary(), ...over };
  const convo: Brainstorm = { schema: "brainstorm/1", work_item: WI, turns: [], understood: "", open: [], summaries: [summary as never] };
  const item = { schema: "work-item/1", id: WI, created_at: SAID, source: { kind: "issue", ref: "#5", actor: "p", via: null }, trigger_class: "request", pipeline: "product_work", title: "t", body: "b", priority: "normal", fingerprint: `sha256:${"0".repeat(64)}`, status: "in_conversation", runs: [], pr: null, parent: null, related: [], spec: null };
  const store = new FactoryStore(gh);
  await store.put(
    [
      { path: workItemPath(WI), content: json(item) },
      { path: brainstormPath(WI), content: json(convo) },
      { path: LEDGER, content: json({ ...emptyLedger(SAID), open: [{ work_item: WI, pipeline: "product_work", status: "in_conversation", source_ref: "#5" }] }) },
    ],
    "seed",
  );
  return { gh, store, summary };
}

const at = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], o);

describe("what the person agreed to reaches the work item, field by field", () => {
  const fields = Object.keys(schema("brainstorm.json").properties!["summaries"]!.items!.properties!);

  it("says where every field of the summary's schema goes, so a new field cannot be forgotten", () => {
    for (const f of fields) expect(Object.keys(SUMMARY_ON_WORK_ITEM), `${f} has no home on the work item`).toContain(f);
    for (const k of Object.keys(SUMMARY_ON_WORK_ITEM)) expect(fields, `${k} is not in the summary's schema`).toContain(k);
  });

  it("puts every field that has a home on the work item, with the value that was agreed", async () => {
    const { gh, summary } = await seeded();
    expect((await agree({ gh, workItem: WI, version: 1, by: "p", saidAt: "2026-12-04T10:05:00Z", now: NOW })).kind).toBe("agreed");
    const item = (await new FactoryStore(gh).get<Record<string, unknown>>(workItemPath(WI), "work-item"))!;
    for (const [field, home] of Object.entries(SUMMARY_ON_WORK_ITEM)) {
      if (home === null || field === "duplicate_of") continue;
      const sent = (summary as Record<string, unknown>)[field];
      const got = at(item, home);
      expect(got, `${field} did not reach ${home}`).toEqual(sent);
    }
  });

  it("every home it names is a property the work-item schema allows", () => {
    const props = schema("work-item.json").properties!;
    for (const home of Object.values(SUMMARY_ON_WORK_ITEM)) {
      if (home === null) continue;
      const [top, ...rest] = home.split(".");
      expect(props[top!], `${home} is not in the work-item schema`).toBeDefined();
      if (rest.length > 0) expect(props[top!]!.properties![rest[0]!], `${home} is not in the work-item schema`).toBeDefined();
    }
  });

  it("a duplicate lands on related, and carries no build", async () => {
    const { gh } = await seeded({ duplicate_of: "wi_01ARZ3NDEKTSV4RRFFQ69G5FAW" });
    expect((await agree({ gh, workItem: WI, version: 1, by: "p", saidAt: "2026-12-04T10:05:00Z", now: NOW })).kind).toBe("duplicate");
    const item = (await new FactoryStore(gh).get<Record<string, unknown>>(workItemPath(WI), "work-item"))!;
    expect(item["related"]).toContain("wi_01ARZ3NDEKTSV4RRFFQ69G5FAW");
  });

  it("shows what was left out to the builder and the spec, and to the verifier", async () => {
    const { gh } = await seeded({ left_out: ["The reminder email"] });
    await agree({ gh, workItem: WI, version: 1, by: "p", saidAt: "2026-12-04T10:05:00Z", now: NOW });
    const dir = mkdtempSync(join(tmpdir(), "bsf-fetch-"));
    for (const specOnly of [false, true]) {
      const out = join(dir, `out-${String(specOnly)}.json`);
      await fetchWorkItem({ gh, id: WI, out, specOnly });
      expect((JSON.parse(readFileSync(out, "utf8")) as { left_out?: string[] }).left_out).toEqual(["The reminder email"]);
    }
  });

  it("the builder and verifier prompts say not to offer or promise what was left out", () => {
    expect(roleText("builder")).toContain("Offer or promise nothing in the work item's `left_out`");
    expect(roleText("verifier")).toContain("`left_out`");
  });
});

describe("promises are one outcome, short, and not counted", () => {
  const long = "x".repeat(PROMISE_MAX_CHARS + 1);
  it("refuses a promise past the limit, naming it, and accepts one at the limit", () => {
    expect(promiseProblems(["fine", long])[0]).toContain("Promise 2");
    expect(promiseProblems(["x".repeat(PROMISE_MAX_CHARS)])).toEqual([]);
  });
  it("puts no cap on how many promises there are", () => {
    expect(promiseProblems(Array.from({ length: 40 }, (_, i) => `Promise number ${i}.`))).toEqual([]);
  });
  // The limit is checked where a promise is written, not in the stored record, so records an
  // earlier release wrote still read after an upgrade.
  it("is checked by both writers: the conversation and the spec", () => {
    expect(promiseProblems([long]).length).toBe(1);
    expect(writtenPromiseProblems([long]).length).toBe(1);
    expect(writtenPromiseProblems(["x".repeat(PROMISE_MAX_CHARS)])).toEqual([]);
  });
  it("tells the conversation one promise per outcome, not per way, and offers no split", () => {
    const tool = TALK_TOOLS.find((t) => t.name === "propose_promises")!;
    const text = JSON.stringify(tool);
    expect(text).toContain("one promise per outcome a person can see");
    expect(text).not.toContain("Cover every way");
    expect(text).not.toMatch(/split/i);
  });
});

describe("the conversation is told the factory's limits and what its sandbox can check", () => {
  const policy = {
    paths: { protected: [".github/workflows/**", ".railway/**"] },
    protected_files: { policy: "request-review", exclude: { product_work: [] } },
  } as unknown as Policy;

  it("says what the policy refuses and what it sends for review", () => {
    const t = limitsText(policy);
    expect(t).toContain(".github/workflows/");
    expect(t).toContain("`.railway/**`");
    expect(t).toContain("asks a person to review");
    expect(limitsText({ ...policy, protected_files: { policy: "blocked", exclude: {} } } as unknown as Policy)).toContain("refused");
  });

  it("describes the sandbox from its manifest, and does not claim a running app it does not have", () => {
    const tests = sandboxText({ tier: "build_and_test", capabilities: { exercised: ["unit tests"], not_exercised: [{ what: "email delivery", why: "no mail service here" }] } });
    expect(tests).toContain("cannot start it");
    expect(tests).toContain("email delivery");
    expect(tests).toContain("tests only");
    expect(sandboxText({ tier: "renders" })).toContain("on the running app");
    expect(sandboxText(null)).toContain("Do not say promises are checked on the running app");
  });

  it("is in the system prompt, which no longer claims every promise is tested on the running app", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-talk-"));
    mkdirSync(join(root, ".factory", "sandbox"), { recursive: true });
    writeFileSync(join(root, ".factory", "sandbox", "manifest.json"), JSON.stringify({ tier: "build_and_test", capabilities: { exercised: [], not_exercised: [{ what: "payments", why: "no stand-in" }] } }));
    const p = systemPrompt(root, "o/r", undefined, policy);
    expect(p).toContain("What the factory can and cannot do here");
    expect(p).toContain("payments");
    expect(p).toContain(".railway/**");
    expect(p).not.toContain("A strong checker tests every promise on the running app");
    expect(p).toContain("This repository's own rules win");
  });
});
