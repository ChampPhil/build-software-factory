/**
 * The sandbox corpus: real trials on the ten fixtures, with the real tracer
 * and real package managers, on the runner image users get.
 *
 * The command cache shipped with one test that replaced the tracer, and both
 * of its defects (a directory hashed as a file, a restore without links)
 * reached a real setup within a day. Each fixture here runs cold, warm in the
 * same folder, and restored onto a fresh copy with only the cache carried
 * over, which is what a new runner sees. The fault cases run known-bad
 * recipes and check what the report says.
 *
 * Runs only with BSF_SANDBOX_CORPUS=1 (the `sandbox-on-fixtures` CI job),
 * because it installs real toolchains' packages and starts Docker services.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkRole } from "../src/commands/agent-outputs.js";
import { COMMAND_CACHE_DIR } from "../src/commands/command-cache.js";
import { HTTP_FORWARD_SOURCE } from "../src/commands/http-forward-source.js";
import { trialMet, trialSandbox, type TrialReport } from "../src/commands/sandbox.js";
import { TESTS_STILL_RUN } from "../src/commands/verdict.js";
import { guardrailChecks, parseGuardrails } from "../src/lib/guardrails.js";

const ON = process.env["BSF_SANDBOX_CORPUS"] === "1";
const REPO = resolve(__dirname, "..", "..");
const CORPUS = join(REPO, "tests", "sandbox-corpus");
const FIXTURES = existsSync(CORPUS) ? readdirSync(CORPUS).sort() : [];
const LONG = 40 * 60_000;

/** Folders a fixture copy never takes: build output and installs from a developer's machine. */
const SKIP = new Set(["node_modules", ".next", ".venv", "target", "bin", "obj", "vendor", ".git"]);

/** Folders a fixture holds as its own source even though the name is one of the build folders above. */
const SOURCE_FOLDERS: Readonly<Record<string, readonly string[]>> = { "sh-tool": ["bin"] };

/**
 * Copy a fixture to a new temp folder and lay its recipe over it.
 *
 * fixture: the fixture's name, a folder under fixtures/ and tests/sandbox-corpus/.
 * edit: changes to the recipe's manifest, for a fault case.
 * Returns the workspace path.
 */
function lay(fixture: string, edit: (m: Record<string, unknown>) => void = () => {}): string {
  const ws = mkdtempSync(join(tmpdir(), `bsf-corpus-${fixture}-`));
  cpSync(join(REPO, "fixtures", fixture), ws, { recursive: true, filter: (src) => { const name = src.split(/[\\/]/).pop() ?? ""; return !SKIP.has(name) || (SOURCE_FOLDERS[fixture] ?? []).includes(name); } });
  mkdirSync(join(ws, ".factory", "sandbox"), { recursive: true });
  for (const f of readdirSync(join(CORPUS, fixture))) {
    if (f === "manifest.json") continue;
    cpSync(join(CORPUS, fixture, f), join(ws, ".factory", "sandbox", f));
  }
  const m = JSON.parse(readFileSync(join(CORPUS, fixture, "manifest.json"), "utf8")) as Record<string, unknown>;
  edit(m);
  writeFileSync(join(ws, ".factory", "sandbox", "manifest.json"), `${JSON.stringify(m, null, 2)}\n`);
  return ws;
}

/**
 * Carry one workspace's command cache to another, as the Actions cache does.
 *
 * from: the workspace that ran.
 * to: the fresh copy.
 */
function carryCache(from: string, to: string): void {
  if (existsSync(join(from, COMMAND_CACHE_DIR))) cpSync(join(from, COMMAND_CACHE_DIR), join(to, COMMAND_CACHE_DIR), { recursive: true });
}

/**
 * Run one trial in a workspace and keep its log lines.
 *
 * ws: the workspace.
 * extra: more trial options, for a fault case.
 */
async function trial(ws: string, extra: Partial<Parameters<typeof trialSandbox>[0]> = {}): Promise<TrialReport & { log: string[] }> {
  const log: string[] = [];
  const r = await trialSandbox({
    manifestPath: join(ws, ".factory", "sandbox", "manifest.json"),
    workspace: ws,
    out: join(ws, "..", `${ws.split(/[\\/]/).pop()}-out`, "trial.json"),
    log: (l) => log.push(l),
    ...extra,
  });
  return { ...r, log };
}

const summary: string[] = [];
afterAll(() => {
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file === undefined || summary.length === 0) return;
  appendFileSync(file, ["### Sandbox corpus: where each trial's time went", "", "| fixture | trial | wall s | phases (s) |", "|---|---|---|---|", ...summary, ""].join("\n"));
});

/**
 * Add a trial's phases to the job summary.
 *
 * fixture: the fixture.
 * kind: cold, warm or restore.
 * t: the trial.
 */
function note(fixture: string, kind: string, t: TrialReport): void {
  const phases = (t.phases ?? []).map((p) => `${p.name} ${Math.round(p.seconds)}`).join(", ");
  const row = `| ${fixture} | ${kind} | ${Math.round(t.wall_seconds ?? 0)} | ${phases} |`;
  summary.push(row);
  // Also in the log: the job summary is not readable through the API, and the proof table cites these.
  console.log(`corpus ${row} unattributed ${t.unattributed_seconds ?? "?"}`);
}

/** Which of install and build a recipe declares; those are what warm and restore must skip. */
function skippable(t: TrialReport): string[] {
  return t.steps.filter((s) => (s.step === "install" || s.step === "build") && s.command !== null).map((s) => s.step);
}

const cold = new Map<string, string>();

describe.runIf(ON)("every fixture: cold, warm and restore agree", () => {
  for (const fixture of FIXTURES) {
    it(fixture, async () => {
      const ws = lay(fixture);
      const first = await trial(ws);
      note(fixture, "cold", first);
      expect(first.steps.filter((s) => !s.ok).map((s) => `${s.step}: ${s.tail}`)).toEqual([]);
      expect(trialMet(first), first.summary).toBe(true);
      cold.set(fixture, ws);

      const warm = await trial(ws);
      note(fixture, "warm", warm);
      expect(warm.reached).toBe(first.reached);
      expect(warm.steps.every((s) => s.ok)).toBe(true);
      // On a miss, say why: each step's tail and the cache's own notes.
      const why = warm.steps.map((s) => `${s.step} restored=${String(s.restored)}: ${(s.tail ?? "").slice(-300)}`).join(" | ");
      expect(warm.steps.filter((s) => s.restored === true).map((s) => s.step), why).toEqual(expect.arrayContaining(skippable(first)));

      if (fixture === "ledgerly") {
        // The proof table's two ledgerly rows: no unnamed time, and a retry
        // after a recipe-only change costing well under the cold trial.
        expect(first.unattributed_seconds ?? Infinity).toBeLessThanOrEqual(5);
        const retry = await trial(ws, { until: "sign_in" });
        note(fixture, "warm --until sign_in", retry);
        expect(retry.sign_in?.ok).toBe(true);
        expect(retry.wall_seconds ?? Infinity).toBeLessThan((first.wall_seconds ?? 0) / 2);
      }

      const fresh = lay(fixture);
      carryCache(ws, fresh);
      const restored = await trial(fresh);
      note(fixture, "restore", restored);
      expect(restored.reached).toBe(first.reached);
      expect(restored.steps.every((s) => s.ok)).toBe(true);
      expect(restored.steps.filter((s) => s.restored === true).map((s) => s.step)).toEqual(expect.arrayContaining(skippable(first)));
    }, LONG);
  }
});

describe.runIf(ON)("a product with no web address (a command-line tool)", () => {
  it("sh-tool reaches the top level through its command line, and its declared ShellCheck check runs", async () => {
    const ws = lay("sh-tool");
    const m = JSON.parse(readFileSync(join(ws, ".factory", "sandbox", "manifest.json"), "utf8")) as { app_url: string | null; tier: string };
    // The recipe has no web address and claims the top level.
    expect(m.app_url).toBeNull();
    expect(m.tier).toBe("renders");
    const t = await trial(ws);
    expect(t.steps.filter((s) => !s.ok).map((s) => `${s.step}: ${s.tail}`)).toEqual([]);
    expect(t.app_url).toBeNull();
    // Depends on the sandbox-record stream (plan part 5b): a way that is ready counts as reaching the top level.
    expect(t.reached, t.summary).toBe("renders");
    expect(trialMet(t), t.summary).toBe(true);
    // Depends on the declared-checks stream: the declared check, run by the trial through its reader.
    const shellcheck = (t.checks ?? []).find((c) => c.kind === "static" && c.name === "shellcheck");
    expect(shellcheck?.ok, shellcheck?.detail).toBe(true);
    expect(existsSync(join(ws, "shellcheck.sarif"))).toBe(true);
  }, LONG);
});

describe.runIf(ON)("fault cases: each fault is named in one trial", () => {
  it("a seed that exits non-zero is named with its tail, and the tests still ran after it", async () => {
    // A stale value: the seed runs before the tables exist.
    const ws = lay("ledgerly", (m) => { (m["commands"] as Record<string, unknown>)["seed"] = "npm run db:seed"; });
    if (cold.has("ledgerly")) carryCache(cold.get("ledgerly") ?? "", ws);
    const t = await trial(ws);
    const seed = t.steps.find((s) => s.step === "seed");
    expect(seed?.ok).toBe(false);
    expect(seed?.tail.length).toBeGreaterThan(0);
    expect(t.steps.find((s) => s.step === "test")?.after_failed).toEqual(["seed"]);
  }, LONG);

  it("a sign-in that waits for a URL that never loads arrives with the final URL, the visible text and a screenshot", async () => {
    const ws = lay("ledgerly", (m) => {
      m["sign_in"] = { command: "node -e \"setTimeout(() => { console.error('waited 5 s for /dashboard; it never loaded'); process.exit(1); }, 5000)\"", why: "fault case" };
    });
    if (cold.has("ledgerly")) carryCache(cold.get("ledgerly") ?? "", ws);
    const t = await trial(ws);
    expect(t.sign_in?.ok).toBe(false);
    const look = t.sign_in?.diagnosis?.find((d) => d.url.endsWith("/dashboard"));
    expect(look?.final_url).toMatch(/\/login/);
    expect(look?.text).toMatch(/Sign in/);
    expect(look?.screenshot !== null && existsSync(look?.screenshot ?? "")).toBe(true);
    // The installed browser took the screenshot: nothing was downloaded.
    expect(t.log.join("\n")).not.toMatch(/Downloading Chromium|playwright install/i);
  }, LONG);

  it("a build that fails once and then passes is ok, unstable, with both attempts kept", async () => {
    const ws = lay("go-cli", (m) => { (m["commands"] as Record<string, unknown>)["build"] = "if [ -f .tried ]; then go build ./...; else touch .tried; echo flaky; exit 1; fi"; });
    const t = await trial(ws);
    const build = t.steps.find((s) => s.step === "build");
    expect(build?.ok).toBe(true);
    expect(build?.attempts?.map((a) => a.exit)).toEqual([1, 0]);
    expect(t.unstable).toEqual(["build"]);
  }, LONG);

  it("a build that always fails keeps both tails, and the seed and tests still ran", async () => {
    const ws = lay("go-cli", (m) => {
      const c = m["commands"] as Record<string, unknown>;
      c["build"] = "go build ./does-not-exist";
      c["seed"] = "true";
    });
    const t = await trial(ws);
    const build = t.steps.find((s) => s.step === "build");
    expect(build?.attempts).toHaveLength(2);
    expect(build?.attempts?.every((a) => a.tail.length > 0)).toBe(true);
    expect(t.steps.find((s) => s.step === "seed")?.after_failed).toEqual(["build"]);
    expect(t.steps.find((s) => s.step === "test")?.after_failed).toEqual(["build"]);
  }, LONG);

  it("a corrupt archive or a read-only cache folder gives the outcome of no cache, and one line says the cache was off", async () => {
    const source = cold.get("ts-webapp") ?? lay("ts-webapp");
    if (!cold.has("ts-webapp")) await trial(source);
    const corrupt = lay("ts-webapp");
    carryCache(source, corrupt);
    writeFileSync(join(corrupt, COMMAND_CACHE_DIR, "install.tar"), "not an archive");
    const a = await trial(corrupt);
    const plain = await trial(lay("ts-webapp"), { cache: false });
    expect(a.reached).toBe(plain.reached);
    expect(a.steps.map((s) => [s.step, s.ok])).toEqual(plain.steps.map((s) => [s.step, s.ok]));
    expect(a.log.filter((l) => l.includes("the command cache failed"))).toHaveLength(1);

    // Root ignores a folder's mode, so the read-only half only means something
    // as an ordinary user, which is how ubuntu-latest runs the job.
    if (process.getuid?.() === 0) return;
    const readOnly = lay("ts-webapp");
    mkdirSync(join(readOnly, COMMAND_CACHE_DIR), { recursive: true });
    chmodSync(join(readOnly, COMMAND_CACHE_DIR), 0o500);
    const b = await trial(readOnly);
    chmodSync(join(readOnly, COMMAND_CACHE_DIR), 0o700);
    expect(b.reached).toBe(plain.reached);
    expect(b.log.filter((l) => l.includes("the command cache failed"))).toHaveLength(1);
  }, LONG);

  it("a restored node_modules/.bin deleted before build runs install again in the same trial", async () => {
    const source = cold.get("ts-webapp") ?? lay("ts-webapp");
    if (!cold.has("ts-webapp")) await trial(source);
    const ws = lay("ts-webapp");
    carryCache(source, ws);
    let removed = false;
    const t = await trial(ws, {
      beforeStep: (step, workspace) => {
        if (step === "build" && !removed) {
          removed = true;
          rmSync(join(workspace, "node_modules", ".bin"), { recursive: true, force: true });
        }
      },
    });
    expect(t.healed).toEqual(["install"]);
    expect(t.steps.every((s) => s.ok)).toBe(true);
  }, LONG);
});

describe.runIf(ON)("fault cases: the walkthrough gate, through the shipped CLI", () => {
  let app: Server | null = null;
  let forwarder: ChildProcess | null = null;
  afterAll(() => {
    forwarder?.kill();
    app?.close();
  });

  /**
   * Record real traffic through the pass-through, write a report, and run `bsf sandbox walkthrough-check` on it.
   *
   * report: the report the agent wrote.
   * audit: the firewall's log lines.
   * draft: run with --draft.
   */
  async function gate(report: Record<string, unknown>, audit: string, draft = false, openNetwork = true): Promise<{ code: number; out: string }> {
    const dir = mkdtempSync(join(tmpdir(), "bsf-gate-"));
    // The check reads the network setting from the checkout it runs in.
    if (!openNetwork) {
      mkdirSync(join(dir, ".factory", "definition"), { recursive: true });
      writeFileSync(join(dir, ".factory", "definition", "factory.yaml"), "sandbox:\n  open_network: false\n");
    }
    mkdirSync(join(dir, "screenshots"));
    writeFileSync(join(dir, "screenshots", "home.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    const log = join(dir, "requests.jsonl");
    writeFileSync(log, "");
    app = createServer((req, res) => {
      res.writeHead(req.url === "/api/invoices" ? 500 : 200);
      res.end("ok");
    });
    await new Promise<void>((r) => app?.listen(0, "127.0.0.1", () => r()));
    const target = (app.address() as { port: number }).port;
    const listen = 47000 + Math.floor(Math.random() * 1000);
    forwarder = spawn(process.execPath, ["--input-type=module", "-e", HTTP_FORWARD_SOURCE, String(listen), String(target), log, "", "bsf-port-forward"], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 500));
    for (const [method, path] of [["GET", "/"], ["POST", "/api/invoices"]] as const) {
      await new Promise<void>((resolve2) => {
        const req = request({ host: "127.0.0.1", port: listen, path, method }, (res) => { res.resume(); res.on("end", () => resolve2()); });
        req.on("error", () => resolve2());
        req.end();
      });
    }
    await new Promise((r) => setTimeout(r, 300));
    forwarder.kill();
    app.close();
    writeFileSync(join(dir, "report.json"), JSON.stringify(report));
    writeFileSync(join(dir, "audit.jsonl"), audit);
    const manifest = join(dir, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ egress: [], capabilities: { not_exercised: [] } }));
    const r = spawnSync(process.execPath, [join(REPO, "runner", "dist", "cli.js"), "sandbox", "walkthrough-check", "--file", join(dir, "report.json"), "--dir", dir, "--requests", log, "--firewall", join(dir, "audit.jsonl"), "--manifest", manifest, ...(draft ? ["--draft"] : [])], { encoding: "utf8", cwd: dir });
    return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
  }

  const good = {
    schema: "setup-walkthrough/1", verdict: "pass", summary: "s", console_errors: [], failed_requests: [],
    journeys: [{ name: "Home", signed_in: false, ok: true, steps_taken: ["opened /"], observed: "rendered", screenshot: "screenshots/home.png", error: null }],
  };

  it("--draft rejects an object inside failed_requests with the gate's own message", async () => {
    const r = await gate({ ...good, failed_requests: [{ url: "/api/invoices", status: 500 }] }, "", true);
    expect(r.code).toBe(1);
    expect(r.out).toContain("failed_requests must be an array of strings");
  }, LONG);

  it("a route that answers 500 fails the gate, named from the host's log, whatever the report says", async () => {
    const r = await gate({ ...good, accounted: [{ what: "POST /api/invoices 500", seen_by_person: "nothing" }] }, "");
    expect(r.code).toBe(1);
    expect(r.out).toContain("POST /api/invoices 500");
  }, LONG);

  it("with the open network off, a host the page asked for that is not in egress is listed as unaccounted", async () => {
    const r = await gate(good, `${JSON.stringify({ host: "cdn.assets.example:443", decision: "TCP_DENIED" })}\n`, false, false);
    expect(r.code).toBe(1);
    expect(r.out).toContain("denied host cdn.assets.example");
  }, LONG);

  it("with the open network (the default), refusals in the agent's firewall are not the app's and do not fail the walkthrough", async () => {
    const r = await gate(good, `${JSON.stringify({ host: "cdn.assets.example:443", decision: "TCP_DENIED" })}\n`);
    // The fixture's app answers 500 on /api/invoices, so the gate still fails,
    // for that and nothing else.
    expect(r.out).not.toContain("cdn.assets.example");
    expect(r.out).toContain("POST /api/invoices 500");
  }, LONG);
});

describe.runIf(ON)("a runtime check the verifier must answer", () => {
  // The repository's list says what to do in the running app. The verifier is handed it as a promise,
  // and the check that runs before the verifier may finish sends back a report that leaves it out.
  const list = (): ReturnType<typeof parseGuardrails> => parseGuardrails(readFileSync(join(REPO, "tests", "guardrail-fixtures", "ts-webapp.yaml"), "utf8"));
  const write = (dir: string, rel: string, doc: unknown): void => {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), JSON.stringify(doc));
  };

  it("is a promise on the web app's touched part, and an unanswered one is named", async () => {
    const ws = lay("ts-webapp");
    const checks = guardrailChecks(list(), ["web app"]);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toContain("Open the home page in the running app");
    const dir = join(ws, "agent");
    write(dir, "spec.json", { promises: ["The home page lists invoices", TESTS_STILL_RUN, ...checks] });
    const report = (answers: unknown[]): unknown => ({ schema: "pr-report/2", summary: ["checked"], blocks: [], answers });
    const answer = (promise: string, a: object): object => ({ promise, ...a });
    const held = { answer: "holds", seen: "directly", evidence: "opened it and saw the heading" };
    const rest = [answer("The home page lists invoices", held), answer(TESTS_STILL_RUN, { answer: "holds", seen: "tests", evidence: "no test was touched" })];
    write(dir, "media/report.json", report(rest));
    const said = (await checkRole("verifier", dir)).map((f) => f.what).join("\n");
    expect(said).toContain("Guardrail check: The home page loads");
    expect(said).toContain("has no answer");
    write(dir, "media/report.json", report([...rest, answer(checks[0]!, held)]));
    expect((await checkRole("verifier", dir)).map((f) => f.what).join("\n")).not.toContain("has no answer");
  });
});
