import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acknowledgement } from "../src/commands/acknowledge.js";
import { runIntake, type IncomingEvent, type IntakeContext } from "../src/commands/intake.js";
import { normalizeEvent, mangledRetry, retryRequested } from "../src/commands/intake-run.js";
import { sayStopped, STOP_DROPPED } from "../src/commands/stop.js";
import { runDoctor } from "../src/commands/doctor.js";
import type { Policy } from "../src/lib/types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");

describe("D: a /retry the shell rewrote into a path is answered, never ignored", () => {
  const mangled = [
    "C:/Program Files/Git/retry",
    "C:\\Program Files\\Git\\retry",
    "/c/Program Files/Git/retry",
    "C:/Program Files/Git/retry because the sandbox is fixed",
  ];
  it("recognises the rewritten forms and not ordinary comments", () => {
    for (const m of mangled) expect(mangledRetry(m), m).toBe(true);
    expect(mangledRetry("/retry")).toBe(false);
    expect(mangledRetry("please see C:/docs/retry notes")).toBe(false);
    expect(mangledRetry("looks good")).toBe(false);
    expect(mangledRetry(null)).toBe(false);
    expect(retryRequested("//retry")).toBe(true);
  });

  const policy = { schema: "policy/1", trust: { associations: ["OWNER", "MEMBER", "COLLABORATOR"], accept_label: "factory:accept", integration_bots: [] } } as unknown as Policy;
  const ctx = (): IntakeContext => ({
    policy, cursor: 0, openItems: [], recentlyMerged: [],
    triggers: { issues: true, comments: true, ci_failure_on_main: true, dashboard_dispatch: true },
    newId: (e) => `wi_${e.id}`,
  });

  it("turns into a reply on the issue that says what happened and how to post it", () => {
    const ev = normalizeEvent("issue_comment", {
      action: "created",
      issue: { number: 7, state: "open", title: "t", body: "b" },
      comment: { body: "C:/Program Files/Git/retry", user: { login: "philip" }, author_association: "OWNER", created_at: "2026-12-06T10:00:00Z" },
    }, "2026-12-06T10:00:00Z") as IncomingEvent;
    expect(ev.kind).toBe("retry_requested");
    expect(ev.mangled_retry).toBe(true);
    const d = runIntake([ev], ctx()).decisions[0]!;
    expect(d.outcome).toBe("retry_refused");
    expect(d.workItem).toBeNull();
    const ack = acknowledgement(d, "factory:accept");
    expect(ack?.issue).toBe(7);
    expect(ack?.body).toMatch(/^From the factory:/);
    for (const hint of ["rewrote", "//retry", "bsf retry", "dashboard", "quoted"]) expect(ack?.body).toContain(hint);
  });
});

describe("E: dropping work leaves the issue open unless asked", () => {
  const fake = () => {
    const sent: { method: string; path: string; body: unknown }[] = [];
    const gh = {
      repo: "o/r",
      get: async () => [],
      send: async (method: string, path: string, body: unknown) => (sent.push({ method, path, body }), { id: 1 }),
    };
    return { gh: gh as never, sent };
  };
  it("comments as the factory and does not close the issue", async () => {
    const { gh, sent } = fake();
    await sayStopped(gh, 9, "dropped", "Why: wrong repo");
    expect(sent.some((s) => s.method === "PATCH")).toBe(false);
    const comment = sent.find((s) => s.method === "POST")!.body as { body: string };
    expect(comment.body.startsWith("From the factory:")).toBe(true);
    expect(comment.body).toContain(STOP_DROPPED);
    expect(comment.body).toContain("still open");
  });
  it("closes it only when asked, and still says it is from the factory", async () => {
    const { gh, sent } = fake();
    await sayStopped(gh, 9, "dropped", undefined, true);
    expect(sent.find((s) => s.method === "PATCH")?.body).toMatchObject({ state: "closed" });
    expect((sent.find((s) => s.method === "POST")!.body as { body: string }).body.startsWith("From the factory:")).toBe(true);
  });
  it("the workflow offers close_issue and the architecture doc says the issue stays open", () => {
    expect(readFileSync(join(REPO, "templates/workflows/factory-drop.yml"), "utf8")).toContain("close_issue");
    expect(readFileSync(join(REPO, "docs/Architecture.md"), "utf8")).toMatch(/issue stays open/);
  });
});

describe("F1: doctor names the action for a missing shipped file", () => {
  it("says to run the update install, not to re-run setup", async () => {
    const root = mkdtempSync(join(tmpdir(), "bsf-doctor-f1-"));
    try {
      mkdirSync(join(root, ".factory"), { recursive: true });
      cpSync(join(REPO, "templates/definition"), join(root, ".factory/definition"), { recursive: true });
      rmSync(join(root, ".factory/definition/context/runbook.md"));
      rmSync(join(root, ".factory/definition/roles/builder.yaml"));
      const r = await runDoctor({ root });
      const fixes = r.findings.map((f) => f.repair).filter((x): x is string => typeof x === "string");
      expect(fixes.length).toBeGreaterThan(0);
      expect(fixes.some((x) => /update install/.test(x))).toBe(true);
      expect(fixes.some((x) => /re-run setup/i.test(x))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("F2: the installer never writes to the default branch", () => {
  const skillScript = join(REPO, "skill/scripts/install-factory.mjs");
  const made: string[] = [];
  const repo = (branch: string) => {
    const d = mkdtempSync(join(tmpdir(), "bsf-branch-"));
    made.push(d);
    const g = (...a: string[]) => execFileSync("git", a, { cwd: d, stdio: "ignore" });
    g("init", "-q", "-b", branch);
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    g("commit", "-q", "--allow-empty", "-m", "i");
    return d;
  };
  const head = (d: string) => execFileSync("git", ["symbolic-ref", "--short", "HEAD"], { cwd: d, encoding: "utf8" }).trim();
  const install = (...a: string[]) => spawnSync("node", [skillScript, "--into", ...a], { encoding: "utf8" });

  it("moves to factory/install from the default branch", () => {
    const d = repo("main");
    const r = install(d);
    expect(r.status, r.stderr).toBe(0);
    expect(head(d)).toBe("factory/install");
  }, 60_000);
  it("stays on a branch that is not the default, and with --no-branch", () => {
    const d = repo("feature-x");
    expect(install(d).status).toBe(0);
    expect(head(d)).toBe("feature-x");
    const e = repo("main");
    expect(install(e, "--no-branch").status).toBe(0);
    expect(head(e)).toBe("main");
  }, 60_000);
  it("does not reuse a branch name the remote still has, even from a shallow clone", () => {
    const src = repo("main");
    execFileSync("git", ["branch", "factory/install"], { cwd: src, stdio: "ignore" });
    const bare = mkdtempSync(join(tmpdir(), "bsf-bare-"));
    made.push(bare);
    execFileSync("git", ["clone", "-q", "--bare", src, join(bare, "r.git")], { stdio: "ignore" });
    const d = join(mkdtempSync(join(tmpdir(), "bsf-shallow-")), "c");
    made.push(dirname(d));
    execFileSync("git", ["clone", "-q", "--depth=1", `file://${join(bare, "r.git").replace(/\\/g, "/")}`, d], { stdio: "ignore" });
    const r = install(d);
    expect(r.status, r.stderr).toBe(0);
    expect(head(d)).toBe("factory/install-2");
  }, 60_000);
  it("does not switch on a dry run", () => {
    const d = repo("main");
    expect(install(d, "--dry-run").status).toBe(0);
    expect(head(d)).toBe("main");
    for (const m of made) rmSync(m, { recursive: true, force: true });
  });
});

describe("F3: no copy still says one question at a time", () => {
  it.each(["runner/src/commands/acknowledge.ts", "dashboard/app/page.tsx", "dashboard/components/landing.tsx", "dashboard/components/sign-in.tsx", "docs/Triggers.md"])("%s", (f) => {
    expect(readFileSync(join(REPO, f), "utf8")).not.toMatch(/one question at a time|ask one question here/i);
  });
});

describe("F9: the repository is inferred from the checkout's origin", () => {
  const cli = join(REPO, "runner/dist/cli.js");
  it("the CLI reads origin when GITHUB_REPOSITORY is not set", () => {
    const src = readFileSync(join(REPO, "runner/src/cli.ts"), "utf8");
    expect(src).toContain('["remote", "get-url", "origin"]');
  });
  it.skipIf(!existsSync(cli))("and says what to do when there is no origin either", () => {
    const d = mkdtempSync(join(tmpdir(), "bsf-f9-"));
    try {
      const r = spawnSync(process.execPath, [cli, "run", "drop", "--items", "wi_x", "--why", "y"], { cwd: d, encoding: "utf8", env: { ...process.env, GITHUB_REPOSITORY: "" } });
      expect(r.stderr).toMatch(/could not tell which repository/);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
