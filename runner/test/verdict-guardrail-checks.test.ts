import { describe, expect, it } from "vitest";
import { GUARDRAIL_CHECK_PREFIX, NEW_GUARDRAIL_CHECK_PREFIX, isGuardrailCheck, isNewGuardrailCheck } from "@bsf/shared";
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

/**
 * Only what promisesOf reads: the default branch, a file at a ref, the pull request and its branch point, and the data ref.
 * `head` is the list on the pull request; `list` is the list on the default branch and at the branch point.
 */
function store(o: { list?: string | null; head?: string | null; broken?: boolean; noPull?: boolean } = {}): FactoryStore {
  const base = o.list === undefined ? LIST : o.list;
  const gh = {
    repo: "o/r",
    defaultBranch: async () => "main",
    fileAtRef: async (path: string, ref: string) => {
      if (!path.endsWith("guardrails.yaml")) return null;
      if (ref === "headsha") return o.head === undefined ? base : o.head;
      return base;
    },
    pull: async () => {
      if (o.broken === true || o.noPull === true) throw new Error("rate limited");
      return { number: 7, head: { sha: "headsha" }, base: { ref: "main", sha: "basesha" } };
    },
    pullFiles: async () => [{ filename: "src/api.ts", status: "modified" }, { filename: "src/old.ts", status: "removed" }, { filename: "README.md", status: "modified" }],
    get: async () => ({ merge_base_commit: { sha: "branchpoint" } }),
  };
  return { gh, data: { read: async () => null } } as unknown as FactoryStore;
}

const item = { id: "wi_1", pr: 7, promises: ["Export downloads a CSV"] };
const checks = (p: readonly string[]): string[] => p.filter(isGuardrailCheck);
const fresh = (p: readonly string[]): string[] => p.filter(isNewGuardrailCheck);

describe("promisesOf with guardrail checks", () => {
  it("owes every active runtime check on every pull request, after the standing promise, whatever files it changed", async () => {
    const p = await promisesOf(store(), item);
    expect(p.slice(0, 2)).toEqual(["Export downloads a CSV", TESTS_STILL_RUN]);
    expect(checks(p)).toHaveLength(2);
    expect(p.join("\n")).toContain("Sign-up works");
    expect(p.join("\n")).toContain("Open sign-up");
    expect(p.join("\n")).toContain("Welcome page shows");
    expect(p.join("\n")).toContain("Export works");
    expect(p.join("\n")).not.toContain("Proposed only");
    expect(fresh(p)).toEqual([]);
  });

  it("keeps the scope in the promise as a hint for the verifier", async () => {
    const p = await promisesOf(store(), item);
    expect(checks(p)[0]).toContain("Hint: this check was written for web app");
  });

  it("still owes a check worded differently from the picture's names", async () => {
    const odd = LIST.replace("scope: [web app]", "scope: [home page]");
    expect(checks(await promisesOf(store({ list: odd }), item)).join("\n")).toContain("Sign-up works");
  });

  it("adds none when the repository has no list, no pull request yet, or no promises at all", async () => {
    expect(await promisesOf(store({ list: null }), item)).toEqual([...item.promises, TESTS_STILL_RUN]);
    expect(await promisesOf(store(), { ...item, pr: null })).toEqual([...item.promises, TESTS_STILL_RUN]);
    expect(await promisesOf(store(), { id: "wi_1", pr: 7 })).toEqual([]);
  });

  it("asks for a check the pull request adds as a new check, and for the rest as before", async () => {
    const added = `${LIST}  - id: refund-works
    kind: runtime
    title: Refund works
    rule: A refund returns money.
    scope: [web app]
    why: Money.
    origin: hardening
    status: active
    steps: [Press refund]
    must_be_true: [Money is returned]
`;
    const p = await promisesOf(store({ head: added }), item);
    expect(fresh(p)).toHaveLength(1);
    expect(fresh(p)[0]).toContain("Refund works");
    expect(fresh(p)[0]!.startsWith(NEW_GUARDRAIL_CHECK_PREFIX)).toBe(true);
    expect(checks(p)).toHaveLength(2);
    expect(checks(p).join("\n")).not.toContain("Refund works");
  });

  it("asks for a changed check as a new check, and not also as an old one; leaves an untouched check alone", async () => {
    const changed = LIST.replace("steps: [Open sign-up]", "steps: [Open sign-up, Fill the form]");
    const p = await promisesOf(store({ head: changed }), item);
    expect(fresh(p)).toHaveLength(1);
    expect(fresh(p)[0]).toContain("Fill the form");
    expect(checks(p)).toHaveLength(1);
    expect(checks(p)[0]).toContain("Export works");
  });

  it("cannot judge the change when its guardrail obligations cannot be read", async () => {
    await expect(promisesOf(store({ noPull: true }), item)).rejects.toThrow("rate limited");
  });

  it("checks each changed file against the written rules from base and head", async () => {
    const rule = [
      "  - id: public-client",
      "    kind: prose",
      "    title: Use the public client",
      "    rule: Use the public client for requests.",
      '    scope: ["src/**"]',
      "    why: Keep request handling consistent.",
      "    bad: Make a direct request.",
      "    good: Use the public client.",
      "    origin: hardening",
      "    status: active",
      "",
    ].join("\n");
    const p = await promisesOf(store({ list: LIST + rule, head: LIST + rule.replace("public-client", "updated-client") }), {
      id: "wi_2", pr: 7, pipeline: "hardening",
    });
    expect(p).toContain(TESTS_STILL_RUN);
    expect(p.filter((promise) => promise.startsWith("Written rule: "))).toEqual([
      "Written rule: src/api.ts must follow public-client. Use the public client for requests.",
      "Written rule: src/api.ts must follow updated-client. Use the public client for requests.",
    ]);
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
