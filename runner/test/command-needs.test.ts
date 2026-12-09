import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { COMMAND_NEEDS, needsOf, stepNeedsFor, unmetNeeds } from "../src/lib/command-needs.js";
import { bsfCommands, bsfSteps, workflowFiles } from "./helpers/workflow-bsf-steps.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = join(ROOT, "templates/workflows");
const CLI = readFileSync(join(ROOT, "runner/src/cli.ts"), "utf8");

const none = (): null => null;
const CI = { GITHUB_ACTIONS: "true" };

describe("the picture copy for the agent", () => {
  it("is made on the runner, which needs a token; showing it in the sandbox needs none", () => {
    expect(unmetNeeds(["picture", "snapshot"], {}, CI, none).join(" ")).toContain("GH_TOKEN");
    expect(unmetNeeds(["picture", "snapshot"], {}, { ...CI, GH_TOKEN: "t" }, none)).toEqual([]);
    expect(unmetNeeds(["picture", "show"], {}, CI, none)).toEqual([]);
  });
});

describe("a command whose needs are not met stops and says what is missing", () => {
  it("names the model key and why a step that explains a failure needs it", () => {
    const out = unmetNeeds(["run", "fail-step"], {}, { ...CI, GH_TOKEN: "t" }, none);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("bsf run fail-step cannot run");
    expect(out[0]).toContain("ANTHROPIC_API_KEY");
    expect(out[0]).toContain("It is needed because");
  });

  it("asks a report store for the GitHub token only: it runs where no secret is allowed", () => {
    expect(unmetNeeds(["report", "store"], {}, { ...CI, GH_TOKEN: "t" }, none)).toEqual([]);
    expect(unmetNeeds(["report", "store"], {}, CI, none).join(" ")).not.toContain("ANTHROPIC_API_KEY");
  });

  it("asks for nothing once the step is given both", () => {
    expect(unmetNeeds(["run", "fail-step"], {}, { ...CI, GH_TOKEN: "t", ANTHROPIC_API_KEY: "k" }, none)).toEqual([]);
  });

  it("treats an empty value as not set", () => {
    expect(unmetNeeds(["run", "fail-step"], {}, { ...CI, GH_TOKEN: "t", ANTHROPIC_API_KEY: "" }, none)).toHaveLength(1);
  });

  it("needs a model key everywhere for the commands that have no mode without one", () => {
    expect(unmetNeeds(["run", "fail-step"], {}, { GH_TOKEN: "t" }, none)).toHaveLength(1);
    expect(unmetNeeds(["report", "setup"], {}, {}, none).join(" ")).toContain("ANTHROPIC_API_KEY");
  });

  it("asks for a GitHub token only inside Actions, where nobody is signed in another way", () => {
    expect(unmetNeeds(["fetch-work-item"], {}, {}, none)).toEqual([]);
    const out = unmetNeeds(["fetch-work-item"], {}, CI, none);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("GH_TOKEN");
  });

  it("accepts either name of a token", () => {
    expect(unmetNeeds(["fetch-work-item"], {}, { ...CI, GITHUB_TOKEN: "t" }, none)).toEqual([]);
  });

  it("lets intake go without a key on a developer's machine but not in Actions", () => {
    expect(unmetNeeds(["intake"], {}, {}, none)).toEqual([]);
    expect(unmetNeeds(["intake"], {}, { ...CI, GH_TOKEN: "t" }, none).join(" ")).toContain("ANTHROPIC_API_KEY");
  });

  it("lets talk use the App's key in place of a token", () => {
    expect(unmetNeeds(["talk", "run"], {}, { ...CI, FACTORY_APP_PRIVATE_KEY: "k", ANTHROPIC_API_KEY: "k" }, none)).toEqual([]);
    expect(unmetNeeds(["talk", "run"], {}, { ...CI, ANTHROPIC_API_KEY: "k" }, none)).toHaveLength(1);
  });

  it("skips a need that a flag says the command does not use", () => {
    expect(unmetNeeds(["sandbox", "report"], { trial: "t.json" }, CI, none)).toEqual([]);
    expect(unmetNeeds(["sandbox", "report"], { from: "r.json" }, CI, none)).toHaveLength(1);
  });

  it("says when a file the command reads is not there, or is the wrong kind", () => {
    const out = unmetNeeds(["spec", "check"], { file: "/x/spec.json" }, CI, none);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain("/x/spec.json is not there");
    expect(unmetNeeds(["spec", "check"], { file: "/x" }, CI, () => "dir")[0]).toContain("is a dir, not a file");
    expect(unmetNeeds(["spec", "check"], { file: "/x/spec.json" }, CI, () => "file")).toEqual([]);
  });

  it("asks for nothing from the commands an agent runs in its own sandbox", () => {
    for (const c of [["report", "guide"], ["report", "breakdown-check"], ["picture", "show"], ["evidence", "add"], ["sandbox", "check"]]) {
      expect(unmetNeeds(c, {}, CI, none)).toEqual([]);
    }
  });
});

describe("the table covers every command", () => {
  const cases = [...(CLI.slice(CLI.indexOf("switch (first) {"), CLI.indexOf("    default:\n      die(`unknown command")).matchAll(/^    case "([^"]+)"/gm))].map((m) => m[1]!);

  it("finds the dispatcher's commands", () => {
    expect(cases.length).toBeGreaterThan(60);
  });

  it("has an entry for each one, so a new command cannot skip saying what it needs", () => {
    expect(cases.filter((c) => needsOf([c]) === null)).toEqual([]);
  });

  it("has no entry for a command that does not exist", () => {
    const stray = Object.keys(COMMAND_NEEDS).filter((k) => !cases.includes(k.split(" ")[0]!));
    expect(stray).toEqual([]);
  });

  it("gives every command that needs nothing a reason", () => {
    const bare = Object.entries(COMMAND_NEEDS).filter(([, e]) => e.needs.length === 0 && (e.nothing ?? "") === "");
    expect(bare.map(([k]) => k)).toEqual([]);
  });
});

describe("every workflow step gives its bsf command what the command needs", () => {
  const steps = bsfSteps(WORKFLOWS);

  it("finds the steps", () => {
    expect(workflowFiles(WORKFLOWS).length).toBeGreaterThan(20);
    expect(steps.length).toBeGreaterThan(100);
    // The two steps that once lacked the model key must be among those read.
    expect(steps.some((s) => s.command.join(" ") === "report store" && s.file === "factory-role-builder.md")).toBe(true);
    expect(steps.some((s) => s.command.join(" ") === "report store" && s.file === "factory-role-verifier.md")).toBe(true);
  });

  it("reads commands out of a script the way a shell would", () => {
    const found = bsfCommands('# bsf comment line\nbsf report store --role x \\\n  --dir "$D"\nif bsf run status "$X"; then echo "see bsf docs"; fi\n"$RUNNER_TEMP/bsf/bsf" --version');
    expect(found.map((c) => c.command.join(" "))).toEqual(["report store", "run status"]);
    expect([...found[0]!.flags]).toEqual(["role", "dir"]);
  });

  it("has no step that runs a command without what it needs", () => {
    const lacking: string[] = [];
    for (const s of steps) {
      for (const need of stepNeedsFor(s.command)) {
        if (need.unlessFlag !== undefined && s.flags.has(need.unlessFlag)) continue;
        if (!need.names.some((n) => s.env.has(n))) {
          lacking.push(`${s.file}: step "${s.stepName}" runs \`bsf ${s.command.join(" ")}\` without ${need.names.join(" or ")}, which it needs because ${need.why}`);
        }
      }
    }
    expect(lacking).toEqual([]);
  });

  it("gives no secret to a report store: it runs in an agent job's post-steps", () => {
    const stores = steps.filter((s) => s.command.join(" ") === "report store");
    expect(stores.length).toBeGreaterThanOrEqual(4);
    for (const s of stores) expect(s.env.has("ANTHROPIC_API_KEY"), `${s.file}: ${s.stepName}`).toBe(false);
  });
});

describe("no post-step of an agent job references a secret (GitHub's workflow compiler refuses it)", () => {
  /** The `post-steps` of a role prompt's front matter: each step's name and the text of its `env` section. */
  const postSteps = (file: string): { name: string; env: string }[] => {
    const raw = readFileSync(join(WORKFLOWS, file), "utf8").replace(/\r\n/g, "\n");
    const front = /^---\n([\s\S]*?)\n---/.exec(raw)?.[1] ?? "";
    const doc = parse(front) as { "post-steps"?: unknown };
    const list = Array.isArray(doc["post-steps"]) ? (doc["post-steps"] as { name?: string; env?: unknown }[]) : [];
    return list.map((s) => ({ name: s.name ?? "(unnamed step)", env: JSON.stringify(s.env ?? {}) }));
  };
  const roles = workflowFiles(WORKFLOWS).filter((f) => /^factory-role-.*\.md$/.test(f));

  it("finds the role workflows and some post-steps", () => {
    expect(roles.length).toBeGreaterThan(5);
    expect(roles.flatMap(postSteps).length).toBeGreaterThan(3);
  });

  it("has no secrets. reference in the env section of any of them", () => {
    const bad = roles.flatMap((f) => postSteps(f).filter((s) => /secrets\./.test(s.env)).map((s) => `${f}: ${s.name}`));
    expect(bad).toEqual([]);
  });
});

describe("the briefing runs whether the gates passed or failed", () => {
  const gates = parse(readFileSync(join(WORKFLOWS, "factory-gates.yml"), "utf8")) as { jobs: Record<string, { if?: string; needs?: string | string[] }> };

  it("starts once `record` has finished, passed or failed, and not before or if it was skipped", () => {
    const cond = gates.jobs["briefer"]!.if!;
    expect(cond).toMatch(/^always\(\) && \(needs\.record\.result == 'success' \|\| needs\.record\.result == 'failure'\)/);
    expect(cond).not.toMatch(/needs\.record\.result == 'success'\s*&&/);
    expect(cond).toContain("needs.plan.outputs.judge != 'false'");
    expect(cond).toContain("needs.plan.outputs.agent_verification == 'true'");
    expect(cond).toContain("github.event_name == 'pull_request'");
  });

  it("is waited for by the decision, which already runs after a failed verdict", () => {
    const needs = gates.jobs["decide"]!.needs as string[];
    expect(needs).toContain("briefer");
    expect(needs).toContain("briefing-check-3");
    expect(gates.jobs["decide"]!.if).toContain("needs.record.result == 'failure'");
  });

  it("writes again only from a briefing that was written, and only while it falls short", () => {
    for (const n of [1, 2, 3]) {
      const check = gates.jobs[`briefing-check-${n}`]!.if!;
      expect(check).toContain(n === 1 ? "needs.briefer.result == 'success'" : `needs.briefer-retry-${n - 1}.result == 'success'`);
      expect(gates.jobs[`briefer-retry-${n}`]!.if).toContain(`needs.briefing-check-${n}.outputs.short == 'true'`);
    }
  });
});
