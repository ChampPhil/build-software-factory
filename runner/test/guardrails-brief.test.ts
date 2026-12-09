import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { briefingSelection, guardrailsListCommand } from "../src/commands/guardrails-command.js";
import { GUARDRAILS_MD_PATH, GUARDRAILS_PATH } from "../src/lib/guardrails.js";

const LIST = `schema: guardrails/1
guardrails:
  - id: servers-validate
    kind: prose
    title: Servers validate
    rule: Server code rejects bad input.
    scope: ["server/**"]
    why: Clients lie.
    origin: hardening
    status: active
    bad: trust
    good: check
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
`;

const PICTURE = {
  schema: "picture/1",
  built_at: "2026-12-01T08:00:00Z",
  commit: "abc1234567",
  surfaces: [
    { kind: "web_page", name: "web app", paths: ["web/**"], start: "npm run dev", sizes: null, evidence: "web/page.tsx is a page", proof: { started: true, command: "npm run dev" } },
    { kind: "web_page", name: "admin pages", paths: ["admin/**"], start: "npm run dev", sizes: null, evidence: "admin/page.tsx is a page", proof: { started: true, command: "npm run dev" } },
  ],
};

let root: string;
const put = (rel: string, text: string): string => {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  return abs;
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bsf-brief-"));
  put(GUARDRAILS_PATH, LIST);
  put("snap/context/picture.json", JSON.stringify(PICTURE));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const deps = (changed: string[] | null) => ({ root, changed: () => changed, snapshotDir: join(root, "snap") });

describe("what a briefing is about", () => {
  it("is the files the plan names and the files already changed, with the parts of the product they belong to", async () => {
    const workItem = put("work-item.json", JSON.stringify({ spec: { files: ["server/api.ts"] } }));
    const sel = await briefingSelection({ "work-item": workItem }, deps(["web/page.tsx"]));
    expect(sel.files).toEqual(["server/api.ts", "web/page.tsx"]);
    expect(sel.surfaces).toEqual(["web app"]);
  });

  it("holds every guardrail when the files or the picture are not known", async () => {
    expect(await briefingSelection({}, deps([]))).toEqual({});
    expect(await briefingSelection({}, deps(null))).toEqual({});
    expect(await briefingSelection({}, { root, changed: () => ["web/page.tsx"], snapshotDir: join(root, "nowhere") })).toEqual({});
  });

  it("lets named files and parts win", async () => {
    expect(await briefingSelection({ files: "a.ts, b.ts", surfaces: "admin pages" }, deps(["web/page.tsx"]))).toEqual({ files: ["a.ts", "b.ts"], surfaces: ["admin pages"] });
  });
});

describe("bsf guardrails brief --role", () => {
  const brief = async (args: Record<string, string>): Promise<string> => {
    const out = join(root, "out", "guardrails.md");
    const rc = await guardrailsListCommand("brief", { role: "builder", out, ...args }, { root, complete: null });
    expect(rc).toBe(0);
    return readFileSync(out, "utf8");
  };

  it("writes only the briefing, and leaves the checkout's own copy alone", async () => {
    await brief({ files: "web/page.tsx", surfaces: "web app" });
    expect(() => readFileSync(join(root, GUARDRAILS_MD_PATH), "utf8")).toThrow();
  });

  it("names the checks for the touched part only", async () => {
    const text = await brief({ files: "web/page.tsx", surfaces: "web app" });
    expect(text).toContain("Sign-up works");
    expect(text).not.toContain("Export works");
    expect(text).not.toContain("Servers validate");
  });

  it("without a role, writes the people's copy", async () => {
    expect(await guardrailsListCommand("brief", {}, { root, complete: null })).toBe(0);
    expect(readFileSync(join(root, GUARDRAILS_MD_PATH), "utf8")).toContain("Servers validate");
  });
});
