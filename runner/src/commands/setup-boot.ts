/**
 * setup-boot.ts — `bsf setup boot` from the person's machine: one command
 * for one boot.
 *
 * WHY THIS EXISTS
 *
 * In the product repo's setup the agent ran the same nine-step routine by
 * hand for every boot: commit, push, dispatch, find the run, watch it, find
 * the artifacts, download them, open trial.json, and record the result in
 * words of its own choosing. Each step was a place to slip, and the record
 * was the agent's account rather than the run's. This command does all of it
 * and records the boot from the files the run uploaded, so the progress
 * breaker counts what happened.
 *
 * Nothing heavy runs here. The boot, Docker and the secrets stay on GitHub;
 * this machine dispatches, waits and reads files.
 */

import { openNetworkAt } from "../lib/settings.js";
import { spawnSyncPortable } from "../lib/portable-spawn.js";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { checkResearch } from "./research-check.js";
import { formatEgress, readDeniedHostsFile } from "./egress.js";
import { formatPhases, type TrialReport } from "./sandbox.js";
import { manifestEvidence } from "./sandbox-cli.js";
import {
  BOOT_STAGES,
  bootProgress,
  changeOfApproach,
  loadLocalSetupState,
  progressBreaker,
  runSetupRecordBoot,
  saveLocalSetupState,
  type BootRecord,
  type BootStage,
} from "./setup-state.js";
import { loadGuardrails } from "../lib/guardrails.js";
import { checkWalkthroughFile, expectedRuntimeChecks, readRequestLog, type WalkthroughCheckResult } from "./walkthrough.js";

/** The workflow a boot dispatches. */
export const BOOT_WORKFLOW = "factory-setup-boot.yml";

/** Where downloaded boots live, relative to the repo root. Git-excluded. */
export const BOOTS_DIR = ".factory/setup/boots";

/** What a command run by the driver returned. */
export interface Ran {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * The outside world the driver touches, so a test can replay a boot.
 *
 * run: runs a program (git, gh, or this runner) in the repo root.
 * bsf: runs this runner's own CLI with the given arguments.
 * sleep: waits.
 * now: the clock.
 * log: prints one line; err sends it to stderr.
 */
export interface BootWorld {
  run(cmd: string, args: readonly string[]): Ran;
  bsf(args: readonly string[]): Ran;
  sleep(ms: number): Promise<void>;
  now(): Date;
  log(line: string, err?: boolean): void;
}

/**
 * The real world: programs on PATH, this runner by the path it was started from.
 *
 * root: the repository root.
 */
export function realBootWorld(root: string): BootWorld {
  const run = (cmd: string, args: readonly string[]): Ran => {
    const r = spawnSyncPortable(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error?.message ?? "") };
  };
  return {
    run,
    bsf: (args) => run(process.execPath, [process.argv[1] ?? "", ...args]),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date(),
    log: (line, err) => (err === true ? process.stderr : process.stdout).write(`${line}\n`),
  };
}

/**
 * The last walkthrough's verdict on each journey, as the small JSON the next
 * walkthrough is given, or null when no boot has walked through yet. Verdicts
 * used to flip between boots with nothing in the app changed; with the last
 * verdict in hand, the walkthrough has to say what changed when it differs.
 *
 * root: the checkout, whose boot folders keep each run's files.
 * boots: every recorded boot, oldest first.
 */
export function previousVerdicts(root: string, boots: readonly BootRecord[]): string | null {
  for (const b of [...boots].reverse()) {
    if (b.cancelled) continue;
    const journeys = readBootFiles(join(root, BOOTS_DIR, b.runId), root).walkthrough?.report?.journeys;
    if (journeys === undefined || journeys.length === 0) continue;
    const cut = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    return JSON.stringify({
      run: b.runId,
      journeys: journeys.slice(0, 40).map((j) => ({ name: cut(j.name, 120), ok: j.ok, observed: cut(j.ok ? j.observed : (j.error ?? j.observed), 300) })),
    });
  }
  return null;
}

/** What a boot's files say about how far it got. */
export interface BootReading {
  readonly furthest: BootStage | null;
  readonly journeysOk: number;
  readonly failing: readonly { readonly stage: string; readonly tail: string }[];
}

/**
 * How far a trial got: the furthest stage passed with every stage before it passed, and every stage that failed.
 *
 * A stage that does not apply (no command, no sign-in, no probes) passes.
 * With --until, stages after the stop are not counted as passed.
 *
 * t: the trial report.
 */
export function trialReading(t: TrialReport): BootReading {
  const step = (name: string) => t.steps.find((s) => s.step === name);
  const failing: { stage: string; tail: string }[] = [];
  const passed = new Map<BootStage, boolean>();
  for (const name of ["install", "build", "seed"] as const) {
    const s = step(name);
    const ok = s === undefined ? !failing.some((f) => f.stage === "install") : s.ok;
    passed.set(name, ok);
    if (s !== undefined && !s.ok) failing.push({ stage: name, tail: s.tail });
  }
  // A trial that recorded its ways is read by them: at least one ready way is the run stage passed.
  const needsApp = t.ways !== undefined ? t.ways.length > 0 : t.app_url !== null;
  const answered = t.ways !== undefined ? t.ways.some((w) => w.ready) : t.app_status !== null;
  passed.set("run", !needsApp || answered);
  if (needsApp && !answered) failing.push({ stage: "run", tail: step("run")?.tail ?? t.summary });
  const signIn = t.sign_in;
  passed.set("sign_in", signIn === undefined || signIn.ok);
  if (signIn !== undefined && !signIn.ok) failing.push({ stage: "sign_in", tail: signIn.detail });
  const badProbes = (t.probes ?? []).filter((p) => !p.ok);
  passed.set("probes", badProbes.length === 0);
  if (badProbes.length > 0) failing.push({ stage: "probes", tail: badProbes.map((p) => `${p.dependency} ${p.path}: ${p.detail}`).join("\n") });
  const test = step("test");
  passed.set("test", test === undefined ? t.until === undefined : test.ok);
  if (test !== undefined && !test.ok) failing.push({ stage: "test", tail: test.tail });

  const stop = t.until === undefined ? BOOT_STAGES.indexOf("test") : BOOT_STAGES.indexOf(t.until as BootStage);
  let furthest: BootStage | null = null;
  for (const stage of BOOT_STAGES.slice(0, stop + 1)) {
    if (passed.get(stage) !== true) break;
    furthest = stage;
  }
  return { furthest, journeysOk: 0, failing };
}

/**
 * Hash an output tail so the same failure in two boots is recognised, with run-specific numbers removed.
 *
 * tail: the last lines of a failing stage.
 */
export function tailHash(tail: string): string {
  const normalized = tail
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}t[\d:.]+z?/g, "<ts>")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<hex>")
    .replace(/\d+(\.\d+)?\s*(ms|s)\b/g, "<t>")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

/**
 * Every file under a folder whose name is `name`, nearest first.
 *
 * dir: the folder.
 * name: the file name.
 */
export function findFiles(dir: string, name: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      const st = statSync(p);
      if (st.isDirectory() && depth < 6) walk(p, depth + 1);
      else if (e === name) out.push(p);
    }
  };
  walk(dir, 0);
  return out.sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length);
}

/** What the downloaded files of one boot say, read once. */
export interface BootFiles {
  readonly trial: TrialReport | null;
  readonly walkthrough: WalkthroughCheckResult | null;
  readonly egressLines: readonly string[];
}

/**
 * Read a downloaded boot: the trial, and the walkthrough checked again against the recorded requests and the firewall log.
 *
 * dir: the boot's folder.
 * root: the repo root, for the manifest's egress and not_exercised.
 */
export function readBootFiles(dir: string, root: string): BootFiles {
  const trialPath = findFiles(dir, "trial.json")[0];
  let trial: TrialReport | null = null;
  if (trialPath !== undefined) {
    try {
      trial = JSON.parse(readFileSync(trialPath, "utf8")) as TrialReport;
    } catch {
      trial = null;
    }
  }
  const reportPath = findFiles(dir, "report.json")[0];
  const manifest = manifestEvidence(join(root, ".factory/sandbox/manifest.json"));
  const audit = findFiles(dir, "audit.jsonl")[0];
  const egress = audit === undefined ? null : readDeniedHostsFile(audit);
  let walkthrough: WalkthroughCheckResult | null = null;
  if (reportPath !== undefined) {
    const requestsPath = findFiles(dirname(reportPath), "requests.jsonl")[0];
    const requests = requestsPath === undefined ? null : readRequestLog(requestsPath);
    walkthrough = checkWalkthroughFile(reportPath, dirname(reportPath), {
      ...(requests === null ? {} : { requests }),
      // Open network: the browser is outside the agent's firewall, so its log is not the app's.
      ...(egress === null || openNetworkAt(root) ? {} : { egress, egressAllowed: manifest.egress, egressRefused: manifest.egressRefused }),
      notExercised: manifest.notExercised,
      runtimeChecks: expectedRuntimeChecks(loadGuardrails(root)),
      screenshotRequired: manifest.screenshotRequired,
      hasAddress: manifest.hasAddress,
    });
  }
  return { trial, walkthrough, egressLines: egress === null || openNetworkAt(root) ? [] : formatEgress(egress, manifest.egress) };
}

/**
 * How far a boot got, from its files.
 *
 * files: the boot's files.
 * stage: what was dispatched; a walkthrough-only boot stands on the Stage 1 pass it was dispatched after.
 */
export function bootReading(files: BootFiles, stage: "boot" | "walkthrough"): BootReading {
  const base: BootReading = files.trial !== null ? trialReading(files.trial) : stage === "walkthrough" ? { furthest: "test", journeysOk: 0, failing: [] } : { furthest: null, journeysOk: 0, failing: [{ stage: "install", tail: "the run uploaded no trial.json" }] };
  const w = files.walkthrough;
  if (w === null) return base;
  const journeysOk = w.report?.journeys.filter((j) => j.ok).length ?? 0;
  if (w.ok && base.furthest === "test") return { furthest: "walkthrough", journeysOk, failing: base.failing };
  return { ...base, journeysOk, failing: [...base.failing, { stage: "walkthrough", tail: w.errors.join("\n") }] };
}

/**
 * Choose what to dispatch for `--stage auto`: the walkthrough alone when Stage 1 last passed and nothing but the walkthrough workflow changed since.
 *
 * boots: recorded boots.
 * changedSince: the files changed between a commit and HEAD.
 */
export function autoStage(boots: readonly BootRecord[], changedSince: (head: string) => readonly string[] | null): "boot" | "walkthrough" {
  const lastPass = [...boots].reverse().find((b) => !b.cancelled && b.until === undefined && b.furthest !== null && BOOT_STAGES.indexOf(b.furthest) >= BOOT_STAGES.indexOf("test"));
  if (lastPass === undefined) return "boot";
  const changed = changedSince(lastPass.head);
  if (changed === null) return "boot";
  return changed.every((f) => /^\.github\/workflows\/factory-setup-walkthrough\.(md|lock\.yml)$/.test(f)) ? "walkthrough" : "boot";
}

/**
 * Lines comparing a boot with the one before it: how far each got, failures that are new or gone, and phases that moved.
 *
 * prev: the previous boot's record and trial, or null.
 * cur: this boot's record and trial.
 */
export function bootDiff(prev: { record: BootRecord; trial: TrialReport | null } | null, cur: { record: BootRecord; trial: TrialReport | null }): string[] {
  if (prev === null) return ["first recorded boot: nothing to compare with"];
  const lines: string[] = [];
  const a = bootProgress(prev.record);
  const b = bootProgress(cur.record);
  const where = (r: BootRecord) => `${r.furthest ?? "nothing"}${r.journeysOk > 0 ? ` (${r.journeysOk} journeys)` : ""}`;
  lines.push(b > a ? `further than run ${prev.record.runId}: ${where(prev.record)} → ${where(cur.record)}` : b < a ? `not as far as run ${prev.record.runId}: ${where(prev.record)} → ${where(cur.record)}` : `as far as run ${prev.record.runId}: ${where(cur.record)}`);
  const key = (f: { stage: string; tailHash: string }) => `${f.stage}:${f.tailHash}`;
  const before = new Set(prev.record.failing.map(key));
  const after = new Set(cur.record.failing.map(key));
  for (const f of cur.record.failing) lines.push(before.has(key(f)) ? `same failure as before at ${f.stage}` : `new failure at ${f.stage}`);
  for (const f of prev.record.failing) if (!after.has(key(f)) && !cur.record.failing.some((g) => g.stage === f.stage)) lines.push(`fixed since: ${f.stage}`);
  const phases = (t: TrialReport | null) => new Map((t?.phases ?? []).map((p) => [p.name, p.seconds]));
  const pa = phases(prev.trial);
  for (const [name, s] of phases(cur.trial)) {
    const old = pa.get(name);
    if (old !== undefined && Math.abs(s - old) >= 10) lines.push(`${name}: ${Math.round(old)} s → ${Math.round(s)} s`);
  }
  return lines;
}

/**
 * Record a boot in the setup state and run both breakers: two identical errors, and three boots without progress.
 *
 * root: the repo root.
 * record: the boot.
 * reading: what its files said, for the Stage 1 and Stage 2 records.
 * now: the clock, as an ISO string.
 * Returns the lines to print and whether the progress breaker tripped.
 */
export function recordLocalBoot(root: string, record: BootRecord, reading: BootReading, now: string): { lines: string[]; tripped: boolean } {
  const lines: string[] = [];
  if (!record.cancelled && record.until === undefined) {
    const stage1Pass = record.furthest !== null && BOOT_STAGES.indexOf(record.furthest) >= BOOT_STAGES.indexOf("test");
    const error = reading.failing.map((f) => `${f.stage}: ${f.tail.split("\n").slice(-3).join(" ")}`).join(" | ");
    if (record.stage === "boot") {
      const firstFailing = reading.failing.find((f) => f.stage !== "walkthrough");
      lines.push(...runSetupRecordBoot(root, { status: stage1Pass ? "pass" : "fail", stage: 1, runId: record.runId, now, ...(stage1Pass || firstFailing === undefined ? {} : { error }) }).lines);
    }
    if (stage1Pass && (record.stage === "walkthrough" || reading.journeysOk > 0 || reading.failing.some((f) => f.stage === "walkthrough") || record.furthest === "walkthrough")) {
      const pass = record.furthest === "walkthrough";
      lines.push(...runSetupRecordBoot(root, { status: pass ? "pass" : "fail", stage: 2, runId: record.runId, now, ...(pass ? {} : { error }) }).lines);
    }
  }
  const state = loadLocalSetupState(root, now);
  const boots = [...(state.boots ?? []), record];
  const breaker = progressBreaker(boots, state.progressResetAt ?? 0);
  saveLocalSetupState(root, {
    ...state,
    updatedAt: now,
    boots,
    ...(breaker.tripped ? { progressTripped: true, progressResetAt: boots.length } : { progressTripped: false }),
  });
  if (breaker.tripped) lines.push(...changeOfApproach({ ...state, boots }));
  return { lines, tripped: breaker.tripped };
}

/**
 * Keep downloaded boots out of git, the way the setup state is.
 *
 * root: the repo root.
 */
function excludeBootsFromGit(root: string): void {
  const exclude = join(root, ".git", "info", "exclude");
  if (!existsSync(dirname(exclude))) return;
  try {
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (current.split(/\r?\n/).some((l) => l.trim() === `${BOOTS_DIR}/`)) return;
    appendFileSync(exclude, `${current.length > 0 && !current.endsWith("\n") ? "\n" : ""}${BOOTS_DIR}/\n`);
  } catch {
    /* read-only .git: the folder only shows as untracked */
  }
}

/** Options for one local boot. */
export interface LocalBootOptions {
  readonly until?: string;
  readonly stage: "auto" | "boot" | "walkthrough";
  /** How long to wait for the run to finish. */
  readonly timeoutMs?: number;
  /** How often to look at the run. */
  readonly pollMs?: number;
}

/**
 * Run one boot from this machine and record it from what the run uploaded.
 *
 * root: the repo root.
 * opts: --until and --stage.
 * world: the outside world.
 * Returns 0 when the boot reached what it was asked to, 1 when it did not or was refused, 2 on a wrong command line.
 */
/**
 * Files bsf writes under .factory/ that the cloud boot never reads: local
 * state, downloaded boots, and records for the person (the bootstrap PR body,
 * the mining report, rule proofs). Their being uncommitted cannot make the run
 * boot something other than what is on disk.
 */
const NOT_BOOTED = [
  /(^|\/)setup-state\.json$/,
  /^\.factory\/setup\//,
  /^\.factory\/bootstrap-pr\.md$/,
  /^\.factory\/guardrails\/(mining-report|proofs)\.json$/,
];

/** The path a `git status --porcelain` line names (the new one, for a rename). */
function porcelainPath(line: string): string {
  return (line.slice(3).split(" -> ").pop() ?? "").replace(/^"|"$/g, "");
}

/** The `git status --porcelain` lines under .factory/ that would change what the cloud boot runs. */
export function uncommittedForBoot(porcelain: string): string[] {
  return porcelain
    .split("\n")
    .filter((l) => l.trim() !== "")
    .filter((l) => !NOT_BOOTED.some((re) => re.test(porcelainPath(l))));
}

/** The one command that commits and pushes the files a boot refused over. */
export function commitCommand(lines: readonly string[]): string {
  // A rename stages both sides, so the old path is not left behind.
  const paths = lines.flatMap((l) => l.slice(3).split(" -> ").map((p) => p.replace(/^"|"$/g, ""))).filter((p) => p !== "");
  const quoted = paths.map((p) => (/[^\w./-]/.test(p) ? `"${p}"` : p));
  return `git add -A -- ${quoted.join(" ")} && git commit -m "Update the factory's sandbox files" && git push`;
}

export async function runLocalBoot(root: string, opts: LocalBootOptions, world: BootWorld): Promise<number> {
  const git = (...args: string[]) => world.run("git", args);
  const dirty = uncommittedForBoot(git("status", "--porcelain", "--", ".factory").stdout);
  if (dirty.length > 0) {
    world.log(
      `refusing to boot: .factory/ has changes that are not committed, so the run would not boot what is on disk:\n${dirty.join("\n")}\n` +
        `Commit and push them first:\n  ${commitCommand(dirty)}`,
      true,
    );
    return 1;
  }
  const branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.trim();
  const head = git("rev-parse", "HEAD").stdout.trim();
  git("fetch", "--quiet", "origin", branch);
  const remote = git("rev-parse", `origin/${branch}`);
  if (remote.status !== 0 || remote.stdout.trim() !== head) {
    world.log(`refusing to boot: ${branch} at ${head.slice(0, 7)} is not what origin has; push it first (git push origin ${branch}).`, true);
    return 1;
  }
  // No boot starts on research nobody has read: the sandbox record must answer each finding.
  const unread = checkResearch(join(root, ".factory/sandbox/research.md"), join(root, ".factory/sandbox/manifest.json"));
  if (unread.problems.length > 0) {
    world.log(`refusing to boot: the research is not ready to build on, so no boot was dispatched:\n${unread.problems.map((p) => `- ${p}`).join("\n")}`, true);
    return 1;
  }
  for (const args of [["sandbox", "check"], ["sandbox", "secrets", "--file", ".factory/sandbox/manifest.json"]]) {
    const r = world.bsf(args);
    if (r.status !== 0) {
      world.log(`bsf ${args.join(" ")} failed, so no boot was dispatched:\n${(r.stdout + r.stderr).trim()}`, true);
      return 1;
    }
  }

  const state = loadLocalSetupState(root);
  const stage = opts.stage === "auto"
    ? autoStage(state.boots ?? [], (from) => {
        const r = git("diff", "--name-only", from, "HEAD");
        return r.status === 0 ? r.stdout.split("\n").map((l) => l.trim()).filter((l) => l !== "") : null;
      })
    : opts.stage;
  const dispatchedAt = world.now();
  const lastVerdicts = previousVerdicts(root, state.boots ?? []);
  const inputs = [
    "-f", `ref=${branch}`, "-f", `stage=${stage}`,
    ...(opts.until === undefined ? [] : ["-f", `until=${opts.until}`]),
    ...(lastVerdicts === null ? [] : ["-f", `previous=${lastVerdicts}`]),
  ];
  const dispatched = world.run("gh", ["workflow", "run", BOOT_WORKFLOW, "--ref", branch, ...inputs]);
  if (dispatched.status !== 0) {
    world.log(`could not dispatch ${BOOT_WORKFLOW}: ${dispatched.stderr.trim()}`, true);
    return 1;
  }
  world.log(`dispatched ${BOOT_WORKFLOW} (${stage}${opts.until === undefined ? "" : `, until ${opts.until}`}) on ${branch} at ${head.slice(0, 7)}`);

  const poll = opts.pollMs ?? 15_000;
  let runId: string | null = null;
  for (let i = 0; i < 40 && runId === null; i++) {
    const listed = world.run("gh", ["run", "list", "--workflow", BOOT_WORKFLOW, "--branch", branch, "--event", "workflow_dispatch", "--limit", "20", "--json", "databaseId,headSha,createdAt"]);
    try {
      const runs = JSON.parse(listed.stdout || "[]") as { databaseId: number; headSha: string; createdAt: string }[];
      const mine = runs.filter((r) => r.headSha === head && Date.parse(r.createdAt) >= dispatchedAt.getTime() - 60_000).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      if (mine !== undefined) runId = String(mine.databaseId);
    } catch {
      /* not JSON yet: look again */
    }
    if (runId === null) await world.sleep(Math.min(poll, 5_000));
  }
  if (runId === null) {
    world.log(`dispatched, but no run of ${BOOT_WORKFLOW} for ${head.slice(0, 7)} appeared; look at the Actions tab`, true);
    return 1;
  }
  world.log(`run ${runId}: waiting for it to finish`);

  const deadline = world.now().getTime() + (opts.timeoutMs ?? 120 * 60_000);
  let conclusion = "";
  while (world.now().getTime() < deadline) {
    const viewed = world.run("gh", ["run", "view", runId, "--json", "status,conclusion"]);
    try {
      const v = JSON.parse(viewed.stdout) as { status: string; conclusion: string };
      if (v.status === "completed") {
        conclusion = v.conclusion;
        break;
      }
    } catch {
      /* look again */
    }
    await world.sleep(poll);
  }
  if (conclusion === "") {
    world.log(`run ${runId} did not finish within the wait; nothing was recorded. Run bsf setup boot again once it has, or look at it on GitHub.`, true);
    return 1;
  }

  excludeBootsFromGit(root);
  const dir = join(root, BOOTS_DIR, runId);
  mkdirSync(dir, { recursive: true });
  const downloaded = world.run("gh", ["run", "download", runId, "--dir", dir]);
  if (downloaded.status !== 0) world.log(`some artifacts did not download: ${downloaded.stderr.trim()}`, true);

  const files = readBootFiles(dir, root);
  const reading = bootReading(files, stage);
  const record: BootRecord = {
    runId,
    head,
    stage,
    furthest: reading.furthest,
    journeysOk: reading.journeysOk,
    failing: reading.failing.map((f) => ({ stage: f.stage, tailHash: tailHash(f.tail) })),
    cancelled: conclusion === "cancelled",
    at: world.now().toISOString(),
    ...(opts.until === undefined ? {} : { until: opts.until }),
  };
  const previous = [...(state.boots ?? [])].reverse().find((b) => !b.cancelled) ?? null;
  const prevTrial = previous === null ? null : readBootFiles(join(root, BOOTS_DIR, previous.runId), root).trial;

  for (const line of formatBoot(runId, conclusion, files, reading)) world.log(line);
  world.log("compared with the last boot:");
  for (const line of bootDiff(previous === null ? null : { record: previous, trial: prevTrial }, { record, trial: files.trial })) world.log(`  ${line}`);
  const recorded = recordLocalBoot(root, record, reading, world.now().toISOString());
  for (const line of recorded.lines) world.log(line);
  world.log(`files: ${join(BOOTS_DIR, runId)}`);

  const wanted: BootStage = opts.until !== undefined ? (opts.until as BootStage) : stage === "walkthrough" || files.walkthrough !== null ? "walkthrough" : "test";
  return reading.furthest !== null && BOOT_STAGES.indexOf(reading.furthest) >= BOOT_STAGES.indexOf(wanted) ? 0 : 1;
}

/**
 * The boot, for a person and an agent: phases, failures with both attempts, unstable and healed steps, the sign-in diagnosis, unaccounted items and refused hosts.
 *
 * runId: the run.
 * conclusion: how GitHub says it ended.
 * files: what it uploaded.
 * reading: how far it got.
 */
export function formatBoot(runId: string, conclusion: string, files: BootFiles, reading: BootReading): string[] {
  const lines = [`run ${runId} ${conclusion}: furthest stage passed: ${reading.furthest ?? "none"}${reading.journeysOk > 0 ? `, ${reading.journeysOk} journey(s) ok` : ""}`];
  const t = files.trial;
  if (t !== null) {
    lines.push(t.summary, "where the time went:", ...formatPhases(t).map((l) => `  ${l}`));
    for (const s of t.steps.filter((x) => !x.ok)) {
      lines.push(`${s.step} failed (exit ${s.exit ?? "none"})${s.after_failed !== undefined ? ` after ${s.after_failed.join(", ")} failed` : ""}:`);
      const attempts = s.attempts ?? [{ exit: s.exit, seconds: s.seconds, tail: s.tail, traced: false }];
      attempts.forEach((a, i) => lines.push(`  attempt ${i + 1} (exit ${a.exit ?? "none"}, ${a.seconds} s):`, ...a.tail.split("\n").slice(-12).map((l) => `    ${l}`)));
    }
    if ((t.unstable ?? []).length > 0) lines.push(`unstable (failed once, then passed): ${(t.unstable ?? []).join(", ")}`);
    if ((t.healed ?? []).length > 0) lines.push(`healed (restored from the cache, then run for real): ${(t.healed ?? []).join(", ")}`);
    if (t.sign_in !== undefined && !t.sign_in.ok) {
      lines.push(`sign-in failed: ${t.sign_in.detail}`);
      for (const d of t.sign_in.diagnosis ?? []) lines.push(`  ${d.url} → ${d.status ?? "no answer"} at ${d.final_url ?? "?"} "${d.title}": ${d.text.slice(0, 200)}`);
    }
    for (const p of (t.probes ?? []).filter((x) => !x.ok)) lines.push(`probe ${p.dependency} ${p.path} failed: ${p.detail}`);
  }
  const w = files.walkthrough;
  if (w !== null) {
    if (w.ok) lines.push(`walkthrough passed: ${w.report?.journeys.length ?? 0} journey(s)`);
    else lines.push("walkthrough failed:", ...w.errors.map((e) => `  ${e}`));
    for (const a of w.advisories ?? []) lines.push(`walkthrough noticed (does not decide the verdict): ${a}`);
    // A runtime check nobody could do here must not become a rule: setup writes it as proposed, not active.
    if ((w.advisories ?? []).some((x) => / was not checked: the recipe declares /.test(x))) {
      lines.push("A check that could not be done here is written to the guardrails list as status: proposed, not active. A rule nobody can test is not switched on.");
    }
  }
  lines.push(...files.egressLines);
  return lines;
}
