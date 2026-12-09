import { describe, expect, it } from "vitest";
import { GUARDRAIL_CHECK_PREFIX, isGuardrailCheck } from "@bsf/shared";
import { TESTS_STILL_RUN, auditPromises, promisesOf } from "../src/commands/verdict.js";
import { parseGuardrails } from "../src/lib/guardrails.js";
import type { FactoryStore } from "../src/lib/store.js";

const LIST = `schema: guardrails/1
guardrails:
  - id: signup-works
    kind: runtime
    title: Sign-up works
    rule: A new person can sign up.
    scope: [web app]
    why: Core journey.
    origin: setup
    status: active
    steps: [Open sign-up]
    must_be_true: [Welcome page shows]
  - id: export-works
    kind: runtime
    title: Export works
    rule: Export gives a file.
    scope: [admin pages]
    why: Money.
    origin: setup
    status: active
    steps: [Press export]
    must_be_true: [A file is saved]
  - id: not-yet
    kind: runtime
    title: Proposed only
    rule: Waits for a person.
    scope: [web app]
    why: x
    origin: hardening
    status: proposed
    steps: [Do a thing]
    must_be_true: [It is done]
`;

const PICTURE = {
  schema: "picture/1",
  built_at: "2026-12-01T08:00:00Z",
  commit: "abc1234567",
  top_dirs: ["web", "admin"],
  surfaces: [
    { kind: "web_page", name: "web app", paths: ["web/**"], start: "npm run dev", sizes: null, evidence: "web/page.tsx is a page", proof: { started: true, command: "npm run dev" } },
    { kind: "web_page", name: "admin pages", paths: ["admin/**"], start: "npm run dev", sizes: null, evidence: "admin/page.tsx is a page", proof: { started: true, command: "npm run dev" } },
  ],
};

/** Only what promisesOf reads: the repository's default branch, a file there, a pull request's files, and the data ref. */
function store(o: { list?: string | null; changed?: string[]; broken?: boolean } = {}): FactoryStore {
  const gh = {
    defaultBranch: async () => "main",
    fileAtRef: async (path: string) => (path.endsWith("guardrails.yaml") ? (o.list === undefined ? LIST : o.list) : null),
    pullFiles: async () => {
      if (o.broken === true) throw new Error("rate limited");
      return (o.changed ?? []).map((filename) => ({ filename }));
    },
  };
  return {
    gh,
    data: { read: async (p: string) => (p === "context/picture.json" ? JSON.stringify(PICTURE) : null) },
  } as unknown as FactoryStore;
}

const item = { id: "wi_1", pr: 7, promises: ["Export downloads a CSV"] };

describe("promisesOf with guardrail checks", () => {
  it("adds the runtime checks of each part the pull request touches, after the standing promise", async () => {
    const p = await promisesOf(store({ changed: ["web/page.tsx"] }), item);
    expect(p.slice(0, 2)).toEqual(["Export downloads a CSV", TESTS_STILL_RUN]);
    expect(p).toHaveLength(3);
    expect(isGuardrailCheck(p[2]!)).toBe(true);
    expect(p[2]).toContain("Sign-up works");
    expect(p[2]).toContain("Open sign-up");
    expect(p[2]).toContain("Welcome page shows");
  });

  it("adds the checks of every part touched, and none of a part left alone, and never a proposed one", async () => {
    const both = await promisesOf(store({ changed: ["web/page.tsx", "admin/page.tsx"] }), item);
    expect(both.filter(isGuardrailCheck)).toHaveLength(2);
    const admin = await promisesOf(store({ changed: ["admin/page.tsx"] }), item);
    expect(admin.filter(isGuardrailCheck)).toHaveLength(1);
    expect(admin.join("\n")).toContain("Export works");
    expect(admin.join("\n")).not.toContain("Proposed only");
    expect((await promisesOf(store({ changed: ["README.md"] }), item)).filter(isGuardrailCheck)).toEqual([]);
  });

  it("still owes a check worded differently from the picture's names, so a pull request cannot slip past it", async () => {
    const odd = LIST.replace("scope: [web app]", "scope: [home page]");
    const p = await promisesOf(store({ list: odd, changed: ["web/page.tsx"] }), item);
    expect(p.filter(isGuardrailCheck).join("\n")).toContain("Sign-up works");
  });

  it("adds none when the repository has no list, no runtime check, no pull request yet, or no promises at all", async () => {
    expect(await promisesOf(store({ list: null, changed: ["web/page.tsx"] }), item)).toEqual([...item.promises, TESTS_STILL_RUN]);
    expect(await promisesOf(store({ changed: ["web/page.tsx"] }), { ...item, pr: null })).toEqual([...item.promises, TESTS_STILL_RUN]);
    expect(await promisesOf(store({ changed: ["web/page.tsx"] }), { id: "wi_1", pr: 7 })).toEqual([]);
  });

  it("holds the change to its other promises when the pull request's files cannot be read", async () => {
    const p = await promisesOf(store({ broken: true }), item);
    expect(p).toEqual([...item.promises, TESTS_STILL_RUN]);
  });
});

describe("audit mode", () => {
  const list = parseGuardrails(LIST);

  it("builds the checks for named parts from the list alone, with no promise about tests", () => {
    const p = auditPromises(list, ["web app"]);
    expect(p).toHaveLength(1);
    expect(p[0]!.startsWith(GUARDRAIL_CHECK_PREFIX)).toBe(true);
    expect(p).not.toContain(TESTS_STILL_RUN);
  });

  it("covers every part a runtime check names when no parts are given", () => {
    const p = auditPromises(list);
    expect(p).toHaveLength(2);
    expect(p.join("\n")).toContain("Sign-up works");
    expect(p.join("\n")).toContain("Export works");
  });
});
