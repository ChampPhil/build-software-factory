import { describe, expect, it } from "vitest";
import { dur, formatCost, statusLabel, workflowName } from "../lib/view";
import { parseGuardrailList, groupByKind } from "../lib/guardrails";
import { storedEnforcement } from "../lib/settings";

describe("v2 frontend fixes", () => {
  it("formats subscription and credits costs consistently (Option A)", () => {
    expect(formatCost(2.35, "subscription")).toBe("Included · ~$2.35 est.");
    expect(formatCost(2.35, "subscription", { compact: true })).toBe("Included (~$2.35)");
    expect(formatCost(0, "subscription")).toBe("Included");
    expect(formatCost(1.5, "credits")).toBe("Copilot credits · ~$1.50 est.");
    expect(formatCost(0, "credits")).toBe("Copilot credits");
    expect(formatCost(2.35, "api_key")).toBe("$2.35");
    expect(formatCost(2.35, undefined)).toBe("$2.35");
  });

  it("does not return 1 s for 0 duration", () => {
    expect(dur(0)).toBe("");
    expect(dur(-5)).toBe("");
    expect(dur(1)).toBe("1 s");
    expect(dur(185)).toBe("3 min");
  });

  it("recognizes v2 Factory-Clear check and v2 workflows", () => {
    expect(
      statusLabel({ status: "pr_open" }, { draft: false }, [{ name: "Factory-Clear", status: "completed", conclusion: "success" }]),
    ).toBe("Ready to merge");
    expect(
      statusLabel({ status: "pr_open" }, { draft: false }, [{ name: "Factory-Clear", status: "in_progress", conclusion: null }]),
    ).toBe("In review: waiting on Factory-Clear");
    expect(workflowName("factory-chat.yml")).toBe("Chief of Staff");
    expect(workflowName("factory-work.yml")).toBe("Build a request");
    expect(workflowName("factory-check.yml")).toBe("Check pull request");
    expect(workflowName("factory-schedule.yml")).toBe("Scheduled maintenance");
  });

  it("parses guardrails/2 disabled status, paths, command, and check", () => {
    const yaml = `
schema: guardrails/2
guardrails:
  - id: r1
    kind: static
    title: Active rule
    rule: Always lint
    status: active
    paths: ["src/**"]
    command: npm run lint
  - id: r2
    kind: prose
    title: Disabled rule
    rule: Old rule
    status: disabled
`;
    const list = parseGuardrailList(yaml)!;
    expect(list).toHaveLength(2);
    expect(list[0]!.scope).toEqual(["src/**"]);
    expect(list[0]!.command).toBe("npm run lint");
    expect(list[1]!.status).toBe("disabled");
    const active = groupByKind(list).flatMap((g) => g.items);
    expect(active.map((g) => g.id)).toEqual(["r1"]);
  });

  it("reads factory/3 enforcement.mode in storedEnforcement", () => {
    expect(storedEnforcement("enforcement:\n  mode: strict\n")).toBe("branch_protection");
    expect(storedEnforcement("enforcement:\n  mode: advisory\n")).toBe("audit");
    expect(storedEnforcement("enforcement:\n  branch_protection: on\n")).toBe("branch_protection");
    expect(storedEnforcement("enforcement:\n  branch_protection: off\n")).toBe("audit");
  });
});
