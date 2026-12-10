import { describe, it, expect } from "vitest";
import { parseGuardrails } from "../src/lib/guardrails.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

/**
 * The setup skill's structure and its deterministic scripts.
 *
 * The scripts are where setup's correctness can be pinned down: an agent
 * following SKILL.md makes judgements, but preflight either spots a dirty tree
 * or it does not, and the spend estimate either accounts for Actions minutes
 * or it does not.
 */

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "skill")) && existsSync(join(dir, "runner"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}
const ROOT = repoRoot();
const SKILL = join(ROOT, "skill");
const SCRIPTS = join(SKILL, "scripts");
const REFS = join(SKILL, "references");

const PHASES = [1, 2, 3, 4, 5, 6, 7] as const;

/**
 * `noGh` makes the real `gh` signed out, so a test can prove a script works
 * with no GitHub credentials — the condition CI actually runs under.
 *
 * It does that with the environment rather than a fake `gh` on PATH. A fake is
 * a shell script joined to PATH with ":", which means nothing on Windows (PATH
 * uses ";" there and an extensionless script is not runnable), so the signed-in
 * `gh.exe` ran instead and the tests read this machine's real GitHub activity.
 * An empty config folder holds no login on any OS, and the token variables are
 * removed so none of them can stand in for one.
 *
 * Returns the environment to run the script in.
 */
function signedOutGhEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GH_CONFIG_DIR: mkdtempSync(join(tmpdir(), "bsf-no-gh-")) };
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"]) delete env[name];
  return env;
}

function node(
  script: string,
  args: string[],
  opts: { cwd?: string; noGh?: boolean; env?: NodeJS.ProcessEnv } = {},
): { out: string; code: number } {
  const env = opts.env ?? (opts.noGh === true ? signedOutGhEnv() : process.env);
  try {
    const out = execFileSync("node", [join(SCRIPTS, script), ...args], {
      encoding: "utf8", stdio: "pipe", cwd: opts.cwd ?? ROOT, env,
    });
    return { out, code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; status?: number };
    return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
  }
}

describe("SKILL.md", () => {
  const text = readFileSync(join(SKILL, "SKILL.md"), "utf8");

  it("has frontmatter with a name and a description that says when to use it", () => {
    const m = /^---\n([\s\S]*?)\n---/.exec(text);
    expect(m).not.toBeNull();
    const fm = m?.[1] ?? "";
    expect(fm).toContain("name: build-software-factory");
    expect(/description: .{40,}/.test(fm)).toBe(true);
  });

  it("covers all seven phases, in order", () => {
    const order = PHASES.map((p) => text.indexOf(`\n## ${p} — `));
    for (const [i, idx] of order.entries()) {
      expect(idx, `phase ${i + 1} is missing`).toBeGreaterThan(-1);
    }
    expect([...order]).toEqual([...order].sort((a, b) => a - b));
  });

  it("points at a reference file for every phase", () => {
    for (const p of PHASES) {
      const refs = readdirSync(REFS).filter((f) => f.startsWith(`phase-${p}-`));
      expect(refs.length, `no reference for phase ${p}`).toBe(1);
      expect(text).toContain(`references/${refs[0]}`);
    }
  });

  it("names the scripts it tells the agent to run", () => {
    for (const s of ["preflight.mjs", "create-app.mjs", "init-data-refs.mjs", "estimate-spend.mjs"]) {
      expect(text, `SKILL.md never mentions ${s}`).toContain(s);
    }
  });

  it("says a private copy that fails is repaired and rerun, never shipped thinner", () => {
    // A factory that cannot verify produces confident unverified PRs, so
    // continuing past a failed private copy is the worst available outcome.
    expect(text).toMatch(/A failed lock-in is\s+repaired by `references\/repair\.md`/);
    expect(text).toMatch(/re-run the boot/);
    expect(text).toMatch(/Do not freeze a partial trial/);
    expect(text).toMatch(/Do not\s+ship a private-copy-only pull request/);
  });

  it("tells the agent not to let the sandbox inherit real credentials", () => {
    expect(text).toMatch(/never let it inherit real\s+credentials/i);
  });

  it("says every pipeline switch starts off", () => {
    expect(text).toMatch(/The pipeline switches stay off/);
    expect(text).toMatch(/Leave\s+those switches off/);
  });

  it("runs the env screen once, in the foreground, unless a local env file changed", () => {
    expect(text).toContain("Scanning the repo for settings…");
    expect(text).toMatch(/Do\s+not start a second copy/);
    expect(text).toMatch(/Do not wait minutes on\s+it/);
    expect(text).toMatch(/Do not run it again when\s+`FACTORY_SANDBOX_ENV` is already on the repo/);
    expect(text).not.toMatch(/env-screen\.mjs[`\s]*\n\s*in the background/);
  });

  it("surfaces human chores in visible chat text and waits in the same turn instead of ending the turn", () => {
    // Users do not read hidden chain-of-thought or collapsed tool output, and
    // ending a turn puts many agent harnesses to sleep instead of waking them
    // when the watch script exits.
    expect(text).toMatch(/visible chat text/i);
    expect(text).toMatch(/cannot see your internal thinking|never\s+reads your chain-of-thought/i);
    expect(text).toMatch(/wait[\s\S]{0,60}in the same turn/i);
    expect(text).toMatch(/do\s+\*\*not\*\*\s+end your turn|do not end your turn/i);
    // The key and App chores are confirmed with a blocking question, not left
    // to a backgrounded watch that may never surface the link.
    expect(text).toMatch(/AskQuestion/);
    expect(text).toMatch(/start\s+`node scripts\/create-app\.mjs[^`]*`\s+\*\*in the background\*\*/);
    expect(text).not.toMatch(/immediately end your turn/i);
  });

  it("lists what the user does, and keeps it short", () => {
    const table = text.slice(text.indexOf("| They do"), text.indexOf("Nothing else is theirs"));
    const rows = table.split("\n").filter((l) => l.startsWith("|") && !l.includes("---"));
    // Doc 05's overview table: six user actions, plus the header.
    expect(rows.length).toBeLessThanOrEqual(8);
  });
});

describe("the phase references", () => {
  for (const p of PHASES) {
    it(`phase ${p} has a reference with a "what to watch for" section`, () => {
      const file = readdirSync(REFS).find((f) => f.startsWith(`phase-${p}-`));
      expect(file).toBeDefined();
      const text = readFileSync(join(REFS, file!), "utf8");
      expect(text.length, `phase ${p} reference is too thin`).toBeGreaterThan(900);
      expect(text).toMatch(/## What to watch for|## The thing that will bite you/);
    });
  }

  it("there is a reference for re-running and repair", () => {
    expect(existsSync(join(REFS, "re-running.md"))).toBe(true);
  });

  it("phase 2's reference spells out the credential hazard concretely", () => {
    const text = readFileSync(join(REFS, "phase-2-sandbox.md"), "utf8");
    expect(text).toMatch(/database URL points at a hosted database/);
    expect(text).toMatch(/The closed environment is a positive list/);
    expect(text).toMatch(/forgotten production value is absent, not inherited/);
  });

  it("phase 5's reference lists what gh aw compile rejects", () => {
    const text = readFileSync(join(REFS, "phase-5-define.md"), "utf8");
    expect(text).toContain("workflow_call");
    expect(text).toContain("allowed-files");
    expect(text).toContain("sandbox.agent.runtime");
  });
});

describe("preflight.mjs", () => {
  it("reports its checks as JSON", () => {
    const { out } = node("preflight.mjs", ["--json", "--skip-docker"]);
    const parsed = JSON.parse(out) as { checks: { id: string }[]; repo: string | null };
    const ids = parsed.checks.map((c) => c.id);
    for (const id of ["git-repo", "clean-tree", "gh-auth", "language", "existing-factory"]) {
      expect(ids, `no ${id} check`).toContain(id);
    }
  }, 30_000); // it shells out to gh, which can be slow on a shared runner

  it("detects the repo from the origin remote", () => {
    const { out } = node("preflight.mjs", ["--json", "--skip-docker"]);
    const parsed = JSON.parse(out) as { repo: string | null };
    expect(parsed.repo).toBe("ChampPhil/build-software-factory");
  });

  it("detects the repo's languages", () => {
    const { out } = node("preflight.mjs", ["--json", "--skip-docker"]);
    const parsed = JSON.parse(out) as { languages: string[] };
    expect(parsed.languages).toContain("typescript");
  });

  it("blocks, with a fix, when the working tree is dirty", () => {
    // This repo's tree is dirty while these tests run, which makes it the
    // honest fixture for the blocking path.
    const { out } = node("preflight.mjs", ["--json", "--skip-docker"]);
    const parsed = JSON.parse(out) as { checks: { id: string; ok: boolean; fix?: string }[] };
    const tree = parsed.checks.find((c) => c.id === "clean-tree");
    expect(tree).toBeDefined();
    if (tree?.ok === false) expect(tree.fix).toBeTruthy();
  });

  it("exits non-zero when something blocks setup", () => {
    const { code, out } = node("preflight.mjs", ["--json", "--skip-docker"]);
    const parsed = JSON.parse(out) as { ok: boolean };
    expect(code === 0).toBe(parsed.ok);
  });

  it("refuses an unknown argument rather than ignoring it", () => {
    expect(node("preflight.mjs", ["--nonsense"]).code).toBe(2);
  });
});

/**
 * Visibility and plan stated on the command line, so the estimate needs no
 * API call and no `gh` login. Without this these tests passed only on a
 * machine signed in to GitHub — they failed the first time CI ran them.
 */
const FIXED_REPO = ["--repo", "ChampPhil/trinsports", "--private", "--plan", "free"];

describe("estimate-spend.mjs", () => {
  it("needs no credentials when told the visibility and plan", () => {
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--json"], { noGh: true });
    const r = JSON.parse(out) as { actions_minutes_limit: number | null; activity: { source: string } };
    // A private Free repo is the case where minutes bind before dollars.
    expect(r.actions_minutes_limit).toBe(2000);
    expect(r.activity.source).toContain("unavailable");
  });

  it("calls an unreadable repo unavailable rather than reporting zero activity", () => {
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--json"], { noGh: true });
    const r = JSON.parse(out) as { notes: string[] };
    // "0 issues" would read as a quiet repo rather than as no measurement.
    expect(r.notes.join(" ")).toContain("could not be read");
    expect(r.notes.join(" ")).toContain("not a measurement of a quiet repo");
  });


  it("sizes the compliance pass kind by kind, and gives no boot cost nobody measured", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-compliance-"));
    const summary = join(dir, "summary.json");
    writeFileSync(summary, JSON.stringify({
      guardrails: { static: 3, formal: 1, runtime: 2, prose: 4 },
      formal: [{ id: "claims", time_limit_s: 300 }],
      formal_ceiling_minutes: 5,
      prose: { rules: 4, files: 20, reads: 55 },
      runtime: { checks: 2, parts: ["web"], answers: 2 },
    }));
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--compliance", "--summary", summary, "--root", dir, "--json"], { noGh: true });
    const c = (JSON.parse(out) as { compliance: {
      static_and_formal: { actions_minutes_ceiling: number; model_usd: number };
      prose: { files_to_read: number; reads: number; factory_budget_usd: number };
      runtime: { answers_owed_per_boot: number; boots_planned: number; usd: number | null; seconds_per_boot_at_least: number | null };
    } }).compliance;
    expect(c.static_and_formal).toMatchObject({ actions_minutes_ceiling: 5, model_usd: 0 });
    expect(c.prose).toMatchObject({ files_to_read: 20, reads: 55, factory_budget_usd: 0 });
    expect(c.runtime).toMatchObject({ answers_owed_per_boot: 2, boots_planned: 3, usd: null, seconds_per_boot_at_least: null });
    const measured = node("estimate-spend.mjs", [...FIXED_REPO, "--compliance", "--summary", summary, "--root", dir, "--boot-usd", "0.5", "--json"], { noGh: true });
    expect((JSON.parse(measured.out) as { compliance: { runtime: { usd: number } } }).compliance.runtime.usd).toBe(1.5);
    // The most a boot may spend is the cap its own workflow declares: 200 credits is two dollars.
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    writeFileSync(join(dir, ".github", "workflows", "factory-setup-walkthrough.md"), "timeout-minutes: 30\nmax-ai-credits: 200\n");
    const capped = node("estimate-spend.mjs", [...FIXED_REPO, "--compliance", "--summary", summary, "--root", dir, "--json"], { noGh: true });
    expect((JSON.parse(capped.out) as { compliance: { runtime: { usd_at_most: number } } }).compliance.runtime.usd_at_most).toBe(6);
  });

  it("gives no cost figure before the first run, rather than a guess", () => {
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--json"], { noGh: true });
    const r = JSON.parse(out) as { model_usd_per_month: number | null; actions_minutes_per_month: number | null; notes: string[] };
    expect(r.model_usd_per_month).toBeNull();
    expect(r.actions_minutes_per_month).toBeNull();
    expect(r.notes.join(" ")).toContain("No runs yet");
  });

  it("measures money and minutes from the runs made here, and says how many gardening nights the budget covers rather than overrunning minutes", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-index-"));
    const index = join(dir, "index.json");
    writeFileSync(index, JSON.stringify({ daily: [{ date: "2026-12-01", runs: 4, spend_usd: 2, actions_minutes: 300 }, { date: "2026-12-02", runs: 1, spend_usd: 1, actions_minutes: 75 }] }));
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--index", index, "--json"], { noGh: true });
    const r = JSON.parse(out) as {
      measured: { runs: number; usd_per_run: number; minutes_per_run: number };
      runs_per_month: { product: number; gardening: number; reviews: number };
      model_usd_per_month: number;
      actions_minutes_per_month: number;
      suggested: { gardening_nights_covered: number };
      notes: string[];
    };
    const total = r.runs_per_month.product + r.runs_per_month.gardening + r.runs_per_month.reviews;
    expect(r.measured).toMatchObject({ runs: 5, usd_per_run: 0.6 });
    expect(r.model_usd_per_month).toBeCloseTo(total * 0.6, 2);
    expect(r.actions_minutes_per_month).toBe(total * 75);
    expect(r.suggested.gardening_nights_covered).toBeLessThan(30);
    expect(r.notes.join(" ")).toMatch(/over the 2000 this plan includes/);
  });


  it("says so when there is no recent activity, rather than implying the budget is complete", () => {
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--json"]);
    const r = JSON.parse(out) as { activity: { issues: number; source: string }; notes: string[] };
    if (r.activity.issues > 0) return;
    const notes = r.notes.join(" ");
    // Two honest readings of zero, and the note has to distinguish them: no
    // issues were filed, or nothing could be measured. Either way the figure
    // must not read as a finished budget.
    expect(notes).toMatch(/will need raising|not a measurement of a quiet repo/);
    if (r.activity.source.startsWith("unavailable")) {
      expect(notes).toContain("could not be read");
    } else {
      expect(notes).toContain("No issues in the window");
    }
  });

  it("suggests shares that add up to 100", () => {
    const { out } = node("estimate-spend.mjs", [...FIXED_REPO, "--json"]);
    const s = (JSON.parse(out) as { suggested: { shares: Record<string, number> } }).suggested.shares;
    expect(s["product_work"]! + s["gardening"]! + s["review_and_benchmarks"]!).toBe(100);
  });
});

describe("init-data-refs.mjs", () => {
  it("dry-runs without touching anything", () => {
    const { out, code } = node("init-data-refs.mjs", ["--repo", "owner/name", "--dry-run"]);
    expect(code).toBe(0);
    expect(out).toContain("refs/factory/data");
    expect(out).toContain("refs/factory/media");
  });

  it("writes a valid empty index and ledger", () => {
    const { out } = node("init-data-refs.mjs", ["--repo", "owner/name", "--dry-run"]);
    const start = out.indexOf("{");
    const doc = JSON.parse(out.slice(start, out.lastIndexOf("}") + 1)) as { schema: string };
    expect(doc.schema).toBe("index/1");
  });

  it("puts the refs outside refs/heads, so they start no workflow", () => {
    const text = readFileSync(join(SCRIPTS, "init-data-refs.mjs"), "utf8");
    expect(text).toContain('"refs/factory/data"');
    expect(text).not.toContain("refs/heads/factory");
  });

  it("creates the commit with no parents, so the records are their own history", () => {
    const text = readFileSync(join(SCRIPTS, "init-data-refs.mjs"), "utf8");
    expect(text).toContain("parents: []");
  });
});

describe("every script", () => {
  const scripts = readdirSync(SCRIPTS).filter((f) => f.endsWith(".mjs"));

  it("there is at least one for each deterministic part of setup", () => {
    expect(scripts).toContain("preflight.mjs");
    expect(scripts).toContain("create-app.mjs");
    expect(scripts).toContain("init-data-refs.mjs");
    expect(scripts).toContain("estimate-spend.mjs");
  });

  for (const s of readdirSync(SCRIPTS).filter((f) => f.endsWith(".mjs"))) {
    it(`${s} parses, and has a --help`, () => {
      execFileSync("node", ["--check", join(SCRIPTS, s)], { stdio: "pipe" });
      const { out, code } = node(s, ["--help"]);
      expect(code).toBe(0);
      expect(out.length).toBeGreaterThan(80);
    });
  }
});

describe("preflight's prerequisite checks", () => {
  const src = readFileSync(join(ROOT, "skill/scripts/preflight.mjs"), "utf8");

  it("checks Node's version, because the runner needs a current one", () => {
    expect(src).toContain("MIN_NODE_MAJOR");
    expect(src).toMatch(/record\(\s*"node"/);
  });

  it("checks for a browser, because the App flow redirects to localhost", () => {
    // GitHub's manifest flow sends the private key to a localhost redirect, so
    // a browser on another machine cannot complete it. Finding that out at
    // phase 6 wastes the five phases before it.
    expect(src).toMatch(/record\(\s*"browser"/);
    expect(src).toContain("DISPLAY");
    expect(src).toContain("localhost");
  });

  it("asks nothing of the user's machine beyond git, gh and node", () => {
    // Phase 2 runs on GitHub's runners. A Docker check here blocked setup on
    // every laptop without Docker, for a step that no longer happens locally.
    expect(src).not.toMatch(/checkDocker|"docker"/);
  });
});

describe("the App script does not open a browser", () => {
  const src = readFileSync(join(ROOT, "skill/scripts/create-app.mjs"), "utf8");

  it("prints the link and leaves the tab to the person", () => {
    // Opening the start page from the script and from the chat at once is
    // what produced the extra tab. GitHub answers the second submit with
    // "could not find the manifest."
    expect(src).not.toContain("openBrowser");
    expect(src).not.toContain("xdg-open");
    expect(src).not.toMatch(/spawn\(\s*"cmd"/);
    expect(src).not.toMatch(/spawn\(\s*"open"/);
    expect(src).toContain("This script does not open a tab");
  });
});

describe("mine-corrections (the skill's update mode)", () => {
  /** A repo with rule-like prose and a revert, so mining finds something. */
  function repoWithCorrections(): string {
    const dir = mkdtempSync(join(tmpdir(), "bsf-remine-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, stdio: "pipe", encoding: "utf8" });
    git("init", "--quiet", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    writeFileSync(
      join(dir, "CONTRIBUTING.md"),
      [
        "# Contributing",
        "",
        "Always route network calls through the apiClient wrapper rather than calling fetch directly.",
        "",
        "Never store money amounts as floating point numbers; use integer cents everywhere.",
        "",
      ].join("\n"),
    );
    git("add", "-A");
    git("commit", "--quiet", "-m", "Add contributing guide");
    return dir;
  }

  /**
   * Run `bsf mine-corrections` and keep its exit code, which is 2 while a
   * finding still needs a label.
   *
   * args: the flags after `mine-corrections`.
   */
  function mine(args: string[]): { out: string; code: number } {
    try {
      const out = execFileSync("node", [join(SCRIPTS, "../../runner/dist/cli.js"), "mine-corrections", ...args], {
        encoding: "utf8",
        stdio: "pipe",
        // No key: the labels come from the classes file below, never a model.
        env: { ...process.env, ANTHROPIC_API_KEY: "" },
      });
      return { out, code: 0 };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; status?: number };
      return { out: `${err.stdout ?? ""}${err.stderr ?? ""}`, code: err.status ?? 1 };
    }
  }

  it("adds what is new and leaves a rejected proposal rejected", () => {
    const dir = repoWithCorrections();
    const list = join(dir, ".factory/guardrails/guardrails.yaml");
    const classes = join(dir, "classes.json");

    // A sentence in a conventions file is evidence, not a rule, until it has a
    // label. The first pass therefore stops and lists what needs one.
    const unlabelled = mine(["--repo-path", dir, "--out", list]);
    expect(unlabelled.code).toBe(2);
    const report = JSON.parse(readFileSync(join(dir, ".factory/guardrails/mining-report.json"), "utf8")) as {
      classified: boolean;
      pending: { id: string; text: string }[];
    };
    expect(report.classified).toBe(false);
    expect(report.pending.length).toBeGreaterThan(0);
    writeFileSync(
      classes,
      JSON.stringify({
        labels: report.pending.map((p) => ({ id: p.id, kind: "rule", enforcement: "static_rule", quote: p.text })),
      }),
    );

    // Labelled: whatever the repo's own prose yields.
    const labelled = mine(["--repo-path", dir, "--out", list, "--classes", classes]);
    expect(labelled.code).toBe(0);
    const first = labelled.out;
    expect(first).toContain("new");
    const after = parseGuardrails(readFileSync(list, "utf8")).guardrails;
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((g) => g.status === "proposed")).toBe(true);

    // Reject them all, as `bsf guardrails decide --reject` does: the entries
    // go and their ids are remembered. Then re-mine the same repo.
    writeFileSync(join(dir, ".factory/guardrails/rejected.txt"), after.map((g) => `${g.id}\t2026-12-01\n`).join(""));
    writeFileSync(list, "schema: guardrails/1\nguardrails: []\n");
    const remined = mine(["--repo-path", dir, "--out", list, "--classes", classes]);
    expect(remined.code).toBe(0);

    // The whole point of update mode: nothing the user turned down comes back.
    expect(remined.out).toContain("already decided and not offered again");
    expect(parseGuardrails(readFileSync(list, "utf8")).guardrails).toHaveLength(0);
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);
});

describe("env-screen.mjs", () => {
  it("prints Scanning immediately and refuses a second overlapping copy", () => {
    const src = readFileSync(join(SCRIPTS, "env-screen.mjs"), "utf8");
    expect(src).toContain('console.error("Scanning the repo for settings…")');
    expect(src).toContain("A settings scan is already running for this checkout");
  });

  it("exits 3 when another env-screen is already running for the same checkout", () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-env-lock-"));
    const id = createHash("sha1").update(root).digest("hex").slice(0, 16);
    const lock = join(tmpdir(), `bsf-env-screen-${id}.lock`);
    writeFileSync(lock, String(process.pid));
    try {
      const { code, out } = node("env-screen.mjs", [
        "--development",
        "--root",
        root,
        "--repo",
        "owner/name",
      ]);
      expect(code).toBe(3);
      expect(out).toMatch(/already running/);
      expect(out).toContain("Scanning the repo for settings");
    } finally {
      rmSync(lock, { force: true });
    }
  });

  it("exits 2 and names what is missing when code reads a setting the env file lacks", () => {
    // Run C on the harness: the scan said "2 settings are waiting" (its exit 1)
    // and the screen called that a failure, so the env file was never saved.
    const root = mkdtempSync(join(tmpdir(), "bsf-env-wait-"));
    try {
      mkdirSync(join(root, "src"), { recursive: true });
      writeFileSync(join(root, "src", "app.ts"), ["export const a = process.env.PRESENT_NAME;", "export const b = process.env.ABSENT_NAME;", ""].join("\n"));
      writeFileSync(join(root, ".env"), "PRESENT_NAME=x\n");
      // As on a person's machine: no GITHUB_REPOSITORY, so the scan keeps its list locally.
      const local: NodeJS.ProcessEnv = { ...process.env };
      delete local["GITHUB_REPOSITORY"];
      const { code, out } = node("env-screen.mjs", ["--development", "--list-only", "--root", root], { env: local });
      expect(out).not.toContain("failed unexpectedly");
      expect(out).toContain("ABSENT_NAME");
      expect(code).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("the research step in the setup skill", () => {
  const skill = readFileSync(join(REFS, "..", "SKILL.md"), "utf8");
  it("sits between reading the repository and the private copy, and names the file and the check", () => {
    const order = ["## 1 — Read the repository", "## 1b — Research how the product already runs", "## 2 — Private copy of the app"].map((h) => skill.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(skill).toContain(".factory/sandbox/research.md");
    expect(skill).toContain("bsf setup research-check");
    expect(skill).not.toMatch(/bsf consistency/);
  });
  it("writes a check nobody could do here as proposed, and says a product with no server is still used", () => {
    expect(readFileSync(join(REFS, "phase-4-clean.md"), "utf8")).toMatch(/`status: proposed`, not `active`/);
    expect(readFileSync(join(REFS, "phase-2-sandbox.md"), "utf8")).toMatch(/no server is\s+still used by someone/);
    expect(readFileSync(join(REFS, "repair.md"), "utf8")).toMatch(/no server is still used by\s+someone/);
  });
});
