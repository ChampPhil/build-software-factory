import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { roleText } from "./helpers/role-text.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const skill = readFileSync(join(ROOT, "skill/SKILL.md"), "utf8");
const phase = (n: string) => readFileSync(join(ROOT, `skill/references/${n}`), "utf8");
const WF = join(ROOT, "templates/workflows");

describe("the skill's first message and human steps (fixes 9, 10, 11)", () => {
  it("opens with only the pitch and keeps the dashboard link for the closing message", () => {
    expect(skill).toContain("Your first message is only the pitch.");
    expect(skill).toContain("No checklist of chores.");
    expect(skill).toContain("https://buildsoftwarefactory.com");
    expect(skill).toContain("Would you like to set up your autonomous software factory?");
    expect(skill).toContain("link belongs in the closing message");
  });

  it("asks the pull-request question first, in the agreed words, before any chore", () => {
    const q = skill.indexOf("**The first question, before the first chore.**");
    const firstChore = skill.indexOf("1. **The Anthropic key.**");
    expect(q).toBeGreaterThan(0);
    expect(q).toBeLessThan(firstChore);
    expect(skill).toContain("Setup will make a few changes to your code on GitHub to install the factory.");
    expect(skill).toContain("Each one is a pull request: a proposed change you can read before it joins your");
    expect(skill).toContain("code. Shall I join them myself once their checks pass (recommended), or do you");
    expect(skill).toContain("want to approve and join each one yourself?");
    // It is never a silent assumption, and it is not a fifth chore.
    expect(skill).toContain('Never treat "yes to setup" as the answer.');
    expect(skill).not.toContain("5. **One question.**");
  });

  it("asks the hook question second, in the agreed words, and never turns it on by default", () => {
    const merge = skill.indexOf("want to approve and join each one yourself?");
    const hook = skill.indexOf("**The second question, in the same message as the first.**");
    const firstChore = skill.indexOf("1. **The Anthropic key.**");
    expect(merge).toBeGreaterThan(0);
    expect(hook).toBeGreaterThan(merge);
    expect(hook).toBeLessThan(firstChore);
    for (const words of [
      "Setup can also add a small add-on to the coding assistants you use on this",
      "computer (<agents found>). When you correct an assistant in a session (\"don't",
      "mock the database\"), the add-on sends only that one message, with any secrets",
      "removed, to this repository as a note for the factory. The factory then turns",
      "it into a rule, so assistants stop making that mistake. Nothing else from your",
      "sessions leaves this computer, and it never runs on a public repository.",
      "To spot corrections, it keeps a copy of what you type in a private file on",
      "this computer only; `bsf local-hook --forget` deletes it.",
      "You can see everything it sent with `bsf local-hook --sent`, and turn it",
      "off at any time. Turn it on (recommended), or leave it off?",
    ]) {
      expect(skill).toContain(words);
    }
    expect(skill).toContain("No answer means off");
    expect(skill).toContain("`runner/bsf local-hook --detect`");
    // The pitch and every phase file agree: it is a choice, not a default.
    expect(skill).toContain("if you turn it on");
    expect(phase("phase-3-guardrails.md")).not.toMatch(/on by default, so a correction/);
    expect(phase("phase-5-define.md")).toContain("No answer\n   means no hook");
    expect(phase("phase-6-instrument.md")).toContain("Do not ask again");
    expect(phase("phase-6-instrument.md")).not.toMatch(/Offer, and only with the user/);
  });

  it("names the key, the App, the install and the env file, in that order", () => {
    const a = skill.indexOf("1. **The Anthropic key.**");
    const b = skill.indexOf("2. **Create the GitHub App.**");
    const c = skill.indexOf("3. **Install it on this repository only.**");
    const d = skill.indexOf("4. **The development environment.**");
    expect(a).toBeGreaterThan(0);
    expect(a < b && b < c && c < d).toBe(true);
    expect(skill).toContain("settings/secrets/actions/new");
    expect(skill).toContain("ANTHROPIC_API_KEY");
    expect(skill).toContain("console.anthropic.com/settings/keys");
    expect(skill).toContain("Do not list the later chores in the same message.");
  });

  it("never ends a turn waiting for the person to say something it can see itself", () => {
    // The key and App chores carry the turn with one question, never a bare
    // "tell me when you're done", and skip the question when already done.
    expect(skill).toMatch(/Do not end a turn on a\s+bare "tell me when you're done"/);
    expect(skill).toMatch(/AskQuestion/);
    expect(skill).toMatch(/is in the list, say in one sentence that the key is already set/);
    expect(skill).toContain("scripts/wait-for.mjs");
    expect(skill).toContain("## Setup does not stop");
    expect(skill).toContain("fix it in the same turn");
    expect(skill).not.toContain("Computer 0, Computer A, and Computer B");
  });
});

describe("one setup, no baselines (fixes 12, 14, 15)", () => {
  it("no skill document tells the agent to baseline", () => {
    for (const text of [skill, phase("phase-3-guardrails.md"), phase("phase-4-clean.md")]) {
      expect(/baseline everything|Baseline everything|else is baselined|rest is baselined|baselined and\s+seeded/.test(text)).toBe(false);
    }
    // The counts are a record of what is left, never permission to leave it.
    expect(phase("phase-4-clean.md")).toMatch(/Keep going until every\s+count is zero/);
    expect(phase("phase-3-guardrails.md")).toMatch(/Setup ends with it empty/);
  });

  it("builds one list of four kinds in one sequence, and makes the code comply before switch-on", () => {
    const p3 = phase("phase-3-guardrails.md");
    const p4 = phase("phase-4-clean.md");
    // Read, static, formal, runtime, prose, in that order, in the list that holds all four.
    const order = ["## 1. Read", "## 2. Static", "## 3. Formal", "## 4. Runtime", "## 5. Prose"].map((h) => p3.indexOf(h));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(p3).toContain(".factory/guardrails/guardrails.yaml");
    expect(p3).toContain("bsf guardrails prove");
    expect(p3).toContain("clash");
    // The estimate, then compliance of each kind by its own means, then the audit record.
    expect(p4).toContain("estimate-spend.mjs --repo <owner/name> --compliance");
    expect(p4).toContain("bsf garden record-audit");
    expect(p4).toMatch(/not finished until every runtime check holds/);
    expect(skill).toContain("bsf garden record-audit");
    expect(skill).toContain("**Show the estimate**");
    expect(skill).toContain("Only then do phases 5 to 7 switch the factory on.");
  });

  it("no setup document sends the guardrails to a cloud run, and the standard-rules run is gone", () => {
    for (const text of [skill, phase("phase-2-sandbox.md"), phase("phase-3-guardrails.md"), phase("phase-4-clean.md")]) {
      expect(text).not.toContain("factory-setup-rules");
      expect(text).not.toMatch(/standard rule pack|standard pack only/);
    }
    expect(skill).toContain("There is no cloud run for the guardrails at all.");
  });

  it("uses git rather than asking the person, and keeps the run that still has work to do", () => {
    expect(skill).toContain("Do with `gh` and `git` anything that can be done with them.");
    expect(skill).toContain("gh pr view N --json state");
    expect(skill).toContain("Do not close that one as a duplicate.");
  });

  it("keeps the person's words as their own and speaks as one setup", () => {
    expect(skill).toMatch(/Write their answers into the product intent in their own words/);
    expect(skill).toContain('You speak as one "setup"');
  });

  it("the setup workflow merges the intent block and reuses an open setup PR", () => {
    const src = readFileSync(join(ROOT, "runner/src/commands/setup-pr.ts"), "utf8");
    expect(src).toContain('context", "merge-intent"');
    expect(src).toContain("factory/setup-");
    expect(src).toContain('sandbox", "dry-run"');
    expect(src).toContain('sandbox", "secrets"');
  });
});

describe("closing the setup (fix 18)", () => {
  it("has the formal closing message", () => {
    const p7 = phase("phase-7-switch-on.md");
    expect(p7).toContain("Setup is done. Your factory is running.");
    expect(p7).toContain("/practice");
    expect(p7).toContain("/retry");
    expect(p7).toContain("No loose ends");
  });
});

describe("launchers are executable wherever a workflow copies them (fix 13)", () => {
  it("every workflow and role prompt chmods the copied launchers before first running one", () => {
    const bad: string[] = [];
    for (const f of readdirSync(WF).filter((n) => n.endsWith(".yml") || n.endsWith(".md"))) {
      const lines = readFileSync(join(WF, f), "utf8").split("\n");
      lines.forEach((l, i) => {
        if (l.includes('"$RUNNER_TEMP/bsf/bsf" --version') && !(lines[i - 1] ?? "").includes('chmod +x "$RUNNER_TEMP/bsf/"*')) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe("the triage role always ends its run with a noop (fix 22)", () => {
  it("tells the agent to call noop after writing its outcome file", () => {
    const text = roleText("triage");
    expect(text).toContain("`noop` safe output");
  });
});

describe("only the first attempt may open a pull request (fix 19)", () => {
  it("factory-run hands the builder the existing PR number, and the builder pushes to it", () => {
    const run = readFileSync(join(WF, "factory-run.yml"), "utf8");
    expect(run).toContain("pr_number: ${{ fromJSON(inputs.reason == 'conflict' && '0' || inputs.pr_number) }}");
    const builder = roleText("builder");
    expect(builder).toContain("Attempt 1 opens the draft PR; later attempts push to its branch.");
    expect(builder).toContain("target: ${{ inputs.pr_number }}");
  });
});
