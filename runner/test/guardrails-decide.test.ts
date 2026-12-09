import { describe, it, expect } from "vitest";
import { decide, missingForActive, parseRejected, withRejection } from "../src/commands/guardrails-decide.js";
import { occasionsIn, parseGuardrails } from "../src/lib/guardrails.js";
import { guardrailDecision } from "../src/commands/intake-run.js";
import { proposalProblems, requestBody } from "../src/commands/guardrail-finder.js";

const LIST = parseGuardrails(`schema: guardrails/1
guardrails:
  - id: idea
    kind: static
    title: An idea
    rule: Do the thing.
    why: People asked.
    origin: mining
    status: proposed
  - id: ready
    kind: prose
    title: Plain words
    rule: Say members, not users.
    scope: ["src/**"]
    why: |
      - 2026-11-02 first
      - 2026-11-18 second
    origin: hardening
    status: proposed
    bad: users
    good: members
  - id: live
    kind: prose
    title: Live
    rule: Already on.
    scope: ["src/**"]
    why: Because.
    origin: setup
    status: active
    bad: a
    good: b
`);

describe("deciding on a proposed guardrail", () => {
  it("rejecting removes it", () => {
    const r = decide(LIST, "idea", "reject");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.list.guardrails.map((g) => g.id)).not.toContain("idea");
  });

  it("accepting a complete one turns it active", () => {
    const r = decide(LIST, "ready", "accept");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.list.guardrails.find((g) => g.id === "ready")?.status).toBe("active");
  });

  it("accepting an unfinished one asks for it to be built", () => {
    const r = decide(LIST, "idea", "accept");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.needsBuild).toBe(true);
    expect(missingForActive(LIST.guardrails[0]!)).toMatch(/still needs/);
  });

  it("refuses an active or unknown id", () => {
    expect(decide(LIST, "live", "reject").ok).toBe(false);
    expect(decide(LIST, "nope", "accept").ok).toBe(false);
  });

  it("remembers what was rejected", () => {
    const text = withRejection(withRejection(null, "a", "2026-12-01"), "b", "2026-12-02");
    expect([...parseRejected(text)]).toEqual(["a", "b"]);
  });
});

describe("counting the occasions behind a written rule", () => {
  it("counts list lines, and a confirmation as two", () => {
    expect(occasionsIn("- one\n- two")).toBe(2);
    expect(occasionsIn("- Confirmed by a maintainer")).toBe(2);
    expect(occasionsIn("just a sentence")).toBe(0);
  });
});

describe("the dashboard's accept and reject", () => {
  const dispatch = (kind: string, title: string) => ({ inputs: { kind, title }, sender: { login: "pat" } });
  it("reads both kinds, with the id as the title", () => {
    expect(guardrailDecision("workflow_dispatch", dispatch("guardrail_accept", " idea "))).toEqual({ id: "idea", choice: "accept", by: "pat" });
    expect(guardrailDecision("workflow_dispatch", dispatch("guardrail_reject", "idea"))?.choice).toBe("reject");
  });
  it("ignores other kinds, empty ids and other events", () => {
    expect(guardrailDecision("workflow_dispatch", dispatch("guardrail_remove", "idea"))).toBeNull();
    expect(guardrailDecision("workflow_dispatch", dispatch("guardrail_accept", " "))).toBeNull();
    expect(guardrailDecision("issues", dispatch("guardrail_accept", "idea"))).toBeNull();
  });
});

describe("the guardrail finder's proposals", () => {
  const ok = { kind: "static", title: "T", rule: "R", why: "W", scope: ["src/**"] };
  it("accepts a good file and rejects a bad one", () => {
    expect(proposalProblems({ proposals: [ok] })).toEqual([]);
    expect(proposalProblems({ proposals: [] })).toEqual([]);
    expect(proposalProblems({ proposals: [{ ...ok, kind: "magic" }] }).length).toBeGreaterThan(0);
    expect(proposalProblems({ proposals: Array(9).fill(ok) }).join()).toMatch(/one run may file/);
    expect(proposalProblems("x").length).toBe(1);
  });
  it("puts every proposal in one request", () => {
    const body = requestBody([ok, { ...ok, title: "Second" }] as never);
    expect(body).toContain("1. T (static)");
    expect(body).toContain("2. Second (static)");
  });
});
