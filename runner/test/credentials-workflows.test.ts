import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOWS = join(ROOT, "templates/workflows");

interface Step {
  name?: string;
  run?: string;
  uses?: string;
}
interface Job {
  uses?: string;
  needs?: string | string[];
  steps?: Step[];
}
interface Workflow {
  jobs: Record<string, Job>;
}

describe("a role whose agent reads the repo picture is handed a read-only copy, never a token", () => {
  const BSF_DIR = join(ROOT, "templates/bsf");
  const roles = readdirSync(WORKFLOWS).filter((f) => /^factory-(role|setup)-.*\.md$/.test(f) && !/-host\.md$/.test(f));
  const front = (file: string): { "pre-agent-steps"?: { name?: string; run?: string; env?: Record<string, string> }[]; engine?: { env?: Record<string, string> } } =>
    parse(readFileSync(join(WORKFLOWS, file), "utf8").replace(/\r\n/g, "\n").split("\n---\n")[0]!.replace(/^---\n/, "")) as ReturnType<typeof front>;
  const readsPicture = (file: string): boolean => {
    const prompt = join(BSF_DIR, file);
    return existsSync(prompt) && /bsf picture show/.test(readFileSync(prompt, "utf8"));
  };
  const asking = roles.filter(readsPicture);

  it("finds the roles that ask for the picture inside the sandbox", () => {
    expect(asking.length).toBeGreaterThan(0);
    for (const r of ["builder", "verifier", "hardener", "spec"]) expect(asking, r).toContain(`factory-role-${r}.md`);
  });

  for (const file of asking) {
    it(`${file} snapshots the picture before the agent, with a token, into a folder the agent can see`, () => {
      const step = (front(file)["pre-agent-steps"] ?? []).find((s) => /bsf picture snapshot/.test(s.run ?? ""));
      expect(step, "no step runs bsf picture snapshot").toBeDefined();
      expect(step?.env?.["GH_TOKEN"]).toMatch(/steps\.read-token\.outputs\.token/);
      expect(step?.run).toContain("--out /tmp/gh-aw/agent/bsf/data");
      // Best effort: a picture that cannot be read never fails the role.
      expect(step?.run).toContain("||");
    });

    it(`${file} gives the agent's own environment no token`, () => {
      const env = Object.keys(front(file).engine?.env ?? {});
      expect(env.filter((k) => /^(GH_TOKEN|GITHUB_TOKEN)$/.test(k))).toEqual([]);
    });
  }
});

describe("missing credentials are caught before a job mints a token or starts a model", () => {
  const files = readdirSync(WORKFLOWS).filter((f) => /^factory-.*\.yml$/.test(f));

  it("every job that mints an App token has already run bsf credentials check", () => {
    const missing: string[] = [];
    for (const file of files) {
      const wf = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
      for (const [name, job] of Object.entries(wf.jobs ?? {})) {
        const steps = job.steps ?? [];
        const mint = steps.findIndex((s) => (s.uses ?? "").includes("actions/create-github-app-token"));
        if (mint < 0) continue;
        const checked = steps.slice(0, mint).some((s) => (s.run ?? "").includes("bsf credentials check"));
        if (!checked) missing.push(`${file}:${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("every job that calls a role or the setup writer needs a job that checked the model key", () => {
    const missing: string[] = [];
    for (const file of files) {
      const wf = parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;
      for (const [name, job] of Object.entries(wf.jobs ?? {})) {
        if (!/factory-(role-|setup-agent)/.test(job.uses ?? "")) continue;
        const needed = ([] as string[]).concat(job.needs ?? []);
        const checked = needed.some((id) => {
          const parent = wf.jobs[id];
          return (parent?.steps ?? []).some((s) => /bsf credentials check --need .*\bmodel\b/.test(s.run ?? ""));
        });
        if (!checked) missing.push(`${file}:${name} (needs ${needed.join(", ") || "nothing"})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("the compiled setup-agent lock still exists for callers", () => {
    expect(existsSync(join(ROOT, "templates/compiled/factory-setup-agent.lock.yml"))).toBe(true);
  });

  it("setup writer round is a YAML number so GitHub can start the workflow", () => {
    // A quoted string here is a workflow_call type: number mismatch. GitHub
    // then reports startup_failure with no jobs, and setup status still says
    // it is waiting on the writer.
    const callers = ["factory-setup-journeys.yml", "factory-setup-rules.yml", "factory-setup-recipe.yml"];
    for (const file of callers) {
      const text = readFileSync(join(WORKFLOWS, file), "utf8");
      expect(text, file).toMatch(/^ {6}round: \d+$/m);
      expect(text, file).not.toMatch(/^ {6}round: "\d+"$/m);
    }
  });

  it("a job that only needs the App does not mention the model key", () => {
    // Reusable workflows may only name secrets they declare. A settle job
    // that only mints an App token cannot read ANTHROPIC_API_KEY.
    const leaked: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(WORKFLOWS, file), "utf8");
      const steps = text.split(/\n(?=      - name:)/);
      for (const step of steps) {
        if (!/bsf credentials check --need app\s*$/m.test(step)) continue;
        if (/bsf credentials check --need app,/.test(step)) continue;
        if (step.includes("ANTHROPIC_API_KEY")) leaked.push(file);
      }
    }
    expect(leaked).toEqual([]);
  });
});
