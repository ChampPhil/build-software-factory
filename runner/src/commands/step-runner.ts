/**
 * Run one recipe command the way every sandbox start and trial should: skip
 * it when the command cache can prove its effect is already on disk, run it
 * under the file tracer otherwise, try a failure once more without the
 * tracer, and time every part.
 *
 * WHY THIS EXISTS
 *
 * The trial and `bsf sandbox start` both run install and build. Only the
 * trial used the command cache, so Stage 2 and every role run installed and
 * built again minutes after Stage 1 had. Both now go through this one class,
 * so a fix to how a step is skipped, retried or timed reaches both.
 *
 * The cache can never change an outcome: every call into it is wrapped, and
 * the first error turns it off for the rest of the run with one log line.
 */

import { networkNote, networkTrouble, RETRY_WAITS_SECONDS, sleepSeconds } from "../lib/transient.js";
import { redactValues } from "../lib/redact.js";
import { spawnSync } from "node:child_process";
import {
  CACHED_ORDER,
  cacheHit,
  carryOutsideReads,
  changedPaths,
  forgetFrom,
  hasTracer,
  loadCommandCache,
  recordFor,
  rememberCommand,
  runObserved,
  snapshotStamps,
  usesSudo,
  verifyEntries,
  type CachedStep,
  type CommandCacheFile,
} from "./command-cache.js";

/** One run of a command: its exit, how long it took, its last lines, and whether it was traced. */
export interface StepAttempt {
  readonly exit: number | null;
  readonly seconds: number;
  readonly tail: string;
  readonly traced: boolean;
}

/** The steps a trial records. */
export type StepName = "install" | "build" | "test" | "seed" | "run" | "screenshot" | "control";

export interface StepOutcome {
  readonly step: StepName;
  readonly command: string | null;
  readonly ok: boolean;
  readonly exit: number | null;
  readonly seconds: number;
  /** The last lines of output: what the agent reads to decide what to change. */
  readonly tail: string;
  /** Every run of the command, when it ran: one, or two when the first failed. */
  readonly attempts?: readonly StepAttempt[];
  /** Earlier steps that had failed when this one ran, so a knock-on failure is not read as a second problem. */
  readonly after_failed?: readonly StepName[];
  /** Seconds spent on the command cache for this step: snapshots, hashing, archiving, restoring. */
  readonly cache_seconds?: number;
  /** True when the step was not run because the cache restored its effect. */
  readonly restored?: boolean;
  /** Why this step's effect was not recorded for next time, when it was not. */
  readonly not_cached?: string;
}

/** A named span of a run and how long it took. */
export interface Phase {
  readonly name: string;
  readonly seconds: number;
}

/** Commands longer than this are not tried a second time: the retry would cost more than it tells. */
export const SECOND_ATTEMPT_LIMIT_SECONDS = 300;

/**
 * Seconds since `t0`, to one decimal place.
 *
 * t0: a `Date.now()` value.
 */
export function since(t0: number): number {
  return Math.round((Date.now() - t0) / 100) / 10;
}

/**
 * Runs recipe commands with the cache, the second attempt and the phase clock.
 */
export class StepRunner {
  readonly phases: Phase[] = [];
  /** Steps whose effect came from the cache in this run, in order. */
  readonly restored: CachedStep[] = [];
  /** Steps that failed once and passed on the second attempt. */
  readonly unstable: StepName[] = [];
  /** How a wait between tries is made; a test replaces it with one that returns at once. */
  sleep: (seconds: number) => Promise<void> = sleepSeconds;
  private cache: CommandCacheFile | null;
  private cacheOn: boolean;
  private lastSnapshot: Map<string, string> | null = null;
  private readonly forcedReal = new Set<CachedStep>();

  /**
   * workspace: the checkout the commands run in.
   * env: the closed environment for the commands.
   * log: where progress lines go.
   * traceReads: a test's stand-in for the tracer; when given, the real tracer is not used.
   * timeoutMs: how long one command may run.
   * cache: false to run every step for real without reading or writing the cache.
   */
  constructor(
    private readonly workspace: string,
    private readonly env: Record<string, string>,
    private readonly log: (line: string) => void,
    private readonly traceReads?: (step: CachedStep, command: string, workspace: string) => readonly string[] | null,
    private readonly timeoutMs = 30 * 60 * 1000,
    cache = true,
    /** Home-folder download caches the sandbox record names, added to the built-in ones. */
    private readonly extraCaches: readonly string[] = [],
    /**
     * Secret values live in this sandbox's environment. A command's own
     * output can echo one (a startup banner, a verbose client), and that
     * output is what the agent reads next to decide what to change. Every
     * tail this runner keeps goes through {@link redactValues} with this list.
     */
    private readonly secrets: readonly string[] = [],
  ) {
    this.cacheOn = cache;
    this.cache = null;
    if (!cache) return;
    if (traceReads === undefined && !hasTracer()) {
      this.cacheOn = false;
      log("no file tracer (strace) on this machine: every step runs, and none is skipped");
      return;
    }
    this.guard(() => {
      this.cache = loadCommandCache(workspace);
    });
  }

  /** Whether the cache is still in use for this run. */
  get cacheActive(): boolean {
    return this.cacheOn && this.cache !== null;
  }

  /**
   * Record a phase that has just ended.
   *
   * name: what the span was.
   * t0: when it started, from `Date.now()`.
   */
  mark(name: string, t0: number): void {
    this.phases.push({ name, seconds: since(t0) });
  }

  /**
   * Time a piece of work as one phase.
   *
   * name: what the span is.
   * work: the work; its result is returned.
   */
  async time<T>(name: string, work: () => Promise<T> | T): Promise<T> {
    const t0 = Date.now();
    try {
      return await work();
    } finally {
      this.mark(name, t0);
    }
  }

  /** Something other than a recipe step may have changed the workspace: take a fresh snapshot next time. */
  invalidateSnapshot(): void {
    this.lastSnapshot = null;
  }

  /** The tail of a command's output, with every secret value in this sandbox replaced. */
  private tail(text: string): string {
    return tailOf(this.secrets.length === 0 ? text : redactValues(text, this.secrets));
  }

  /**
   * Restored steps whose files are no longer what the restore put back, in order.
   *
   * Returns those steps; a step whose check itself fails counts as broken.
   */
  brokenRestores(): CachedStep[] {
    const cache = this.cache;
    if (cache === null) return [];
    return this.restored.filter((s) => {
      const stored = cache.steps[s];
      return stored !== undefined && this.guard(() => verifyEntries(this.workspace, stored)) !== null;
    });
  }

  /**
   * Make the given steps, and every step after them, run for real from now on.
   *
   * steps: the steps whose restored effect is not trusted any more.
   */
  forceReal(steps: readonly CachedStep[]): void {
    if (steps.length === 0) return;
    const first = Math.min(...steps.map((s) => CACHED_ORDER.indexOf(s)));
    for (const s of CACHED_ORDER.slice(first)) this.forcedReal.add(s);
    const cache = this.cache;
    if (cache !== null && this.cacheOn) this.guard(() => forgetFrom(this.workspace, cache, CACHED_ORDER[first] as CachedStep));
    this.lastSnapshot = null;
  }

  /**
   * Run one recipe command.
   *
   * step: which step this is.
   * command: the command, or null when the recipe declares none.
   * opts.cacheable: whether the cache may skip or record this step.
   * opts.retry: whether a failure is tried once more without the tracer.
   * opts.beforeRetry: work to do before the second attempt, such as recreating services.
   * opts.afterFailed: earlier steps that had already failed.
   * Returns the outcome; the caller appends it to its list.
   */
  async run(
    step: StepName,
    command: string | null,
    opts: {
      readonly cacheable: boolean;
      readonly retry: boolean;
      readonly beforeRetry?: () => Promise<void> | void;
      readonly afterFailed?: readonly StepName[];
    },
  ): Promise<StepOutcome> {
    const after = opts.afterFailed !== undefined && opts.afterFailed.length > 0 ? { after_failed: [...opts.afterFailed] } : {};
    if (command === null) return { step, command: null, ok: true, exit: null, seconds: 0, tail: "", ...after };
    const cached = opts.cacheable && (CACHED_ORDER as readonly string[]).includes(step) ? (step as CachedStep) : null;
    let cacheSeconds = 0;
    const cacheTime = <T>(work: () => T): T => {
      const t0 = Date.now();
      try {
        return work();
      } finally {
        cacheSeconds += (Date.now() - t0) / 1000;
      }
    };

    if (cached !== null && this.cacheActive && !this.forcedReal.has(cached)) {
      const cache = this.cache as CommandCacheFile;
      const hit = cacheTime(() => this.guard(() => cacheHit(this.workspace, cached, cache.steps[cached], command)) ?? false);
      if (hit) {
        this.log(`${step}: skipped, the command and the files it read and wrote are unchanged`);
        this.restored.push(cached);
        this.lastSnapshot = null;
        const seconds = Math.round(cacheSeconds * 10) / 10;
        this.phases.push({ name: `${step} (restored from the cache)`, seconds });
        return {
          step, command, ok: true, exit: 0, seconds: 0,
          tail: "skipped: the command and the files it read and wrote are unchanged",
          restored: true, cache_seconds: seconds, ...after,
        };
      }
    }

    const sudo = usesSudo(command);
    const record = cached !== null && this.cacheActive && !sudo;
    const before = record ? cacheTime(() => this.guard(() => this.lastSnapshot ?? snapshotStamps(this.workspace)) ?? null) : null;
    this.log(`${step}: ${command}`);

    const attempts: StepAttempt[] = [];
    const t0 = Date.now();
    const traceFirst = record && before !== null && this.traceReads === undefined;
    const first = runObserved(this.workspace, command, this.env, this.timeoutMs, traceFirst);
    attempts.push({ exit: first.status, seconds: since(t0), tail: this.tail(`${first.stdout}\n${first.stderr}`), traced: first.traced });
    this.mark(step, t0);
    let ok = first.status === 0;
    let lastText = `${first.stdout}\n${first.stderr}`;
    if (!ok && opts.retry && (attempts[0]?.seconds ?? 0) <= SECOND_ATTEMPT_LIMIT_SECONDS) {
      if (opts.beforeRetry !== undefined) await opts.beforeRetry();
      this.log(`${step}: failed (exit ${String(first.status)}); trying once more without the tracer`);
      const t1 = Date.now();
      const second = runObserved(this.workspace, command, this.env, this.timeoutMs, false);
      attempts.push({ exit: second.status, seconds: since(t1), tail: this.tail(`${second.stdout}\n${second.stderr}`), traced: false });
      this.mark(`${step} (second attempt)`, t1);
      ok = second.status === 0;
      lastText = `${second.stdout}\n${second.stderr}`;
      if (ok) this.unstable.push(step);
    }
    // A step that keeps failing with the network's words (a package server, a download host) is tried
    // again after a wait, a few times. Anything else that failed is real and is not run again.
    let trouble: string | null = null;
    if (!ok && opts.retry && networkTrouble(lastText) !== null) {
      for (const wait of RETRY_WAITS_SECONDS) {
        trouble = networkTrouble(lastText);
        if (trouble === null) break;
        this.log(`${step}: failed because ${trouble}. Trying again in ${wait} seconds.`);
        await this.sleep(wait);
        if (opts.beforeRetry !== undefined) await opts.beforeRetry();
        const t2 = Date.now();
        const again = runObserved(this.workspace, command, this.env, this.timeoutMs, false);
        attempts.push({ exit: again.status, seconds: since(t2), tail: this.tail(`${again.stdout}\n${again.stderr}`), traced: false });
        this.mark(`${step} (try ${attempts.length})`, t2);
        lastText = `${again.stdout}\n${again.stderr}`;
        ok = again.status === 0;
        if (ok) {
          this.unstable.push(step);
          trouble = null;
          break;
        }
        trouble = networkTrouble(lastText);
      }
    }

    let notCached: string | undefined;
    if (cached !== null && this.cacheActive) {
      const cache = this.cache as CommandCacheFile;
      if (!ok) {
        cacheTime(() => this.guard(() => forgetFrom(this.workspace, cache, cached)));
        this.lastSnapshot = null;
      } else if (sudo) {
        notCached = "the command calls sudo, which loses its privileges under the tracer, so it ran untraced";
        cacheTime(() => this.guard(() => forgetFrom(this.workspace, cache, cached)));
        this.lastSnapshot = null;
      } else if (attempts.length > 1 || before === null) {
        notCached = "it passed only on the untraced second attempt, so what it read is unknown";
        cacheTime(() => this.guard(() => forgetFrom(this.workspace, cache, cached)));
        this.lastSnapshot = null;
      } else {
        cacheTime(() =>
          this.guard(() => {
            const afterSnap = snapshotStamps(this.workspace);
            const { writes, removed } = changedPaths(before, afterSnap);
            const supplied = this.traceReads?.(cached, command, this.workspace) ?? null;
            const reads = supplied ?? first.reads;
            if (reads === null) {
              notCached = "the tracer did not report what the command read";
              forgetFrom(this.workspace, cache, cached);
            } else {
              rememberCommand(this.workspace, cache, cached, recordFor(this.workspace, command, reads, writes, removed, first.outsideWrites ?? [], undefined, this.extraCaches));
              for (const note of carryOutsideReads(this.workspace, cache, first.outsideReads ?? [], undefined, cached)) this.log(`cache: ${note}`);
            }
            this.lastSnapshot = afterSnap;
          }),
        );
      }
    }
    const seconds = Math.round(cacheSeconds * 10) / 10;
    if (cacheSeconds > 0) this.phases.push({ name: `${step} (cache bookkeeping)`, seconds });
    const last = attempts[attempts.length - 1] as StepAttempt;
    return {
      step,
      command,
      ok,
      exit: last.exit,
      seconds: Math.round(attempts.reduce((n, a) => n + a.seconds, 0)),
      tail: !ok && trouble !== null ? `${last.tail}\n${networkNote(trouble, attempts.length)}` : last.tail,
      attempts,
      ...(cached !== null && this.cacheActive ? { cache_seconds: seconds } : {}),
      ...(notCached === undefined ? {} : { not_cached: notCached }),
      ...after,
    };
  }

  /**
   * Run a cache operation; on any error, log one line and turn the cache off for the rest of the run.
   *
   * work: the cache operation.
   * Returns its result, or undefined when it threw.
   */
  private guard<T>(work: () => T): T | undefined {
    if (!this.cacheOn) return undefined;
    try {
      return work();
    } catch (e) {
      this.cacheOn = false;
      this.cache = null;
      this.log(`the command cache failed (${(e as Error).message}); it is off for the rest of this run, and every step runs`);
      return undefined;
    }
  }
}

/**
 * Extract a diagnostic head+tail excerpt from command output so neither the
 * top error header (e.g. pytest collection crash / Webpack error) nor the
 * bottom summary is lost behind large trailing dumps.
 *
 * @param buf - Raw stdout/stderr buffer or string.
 * @param tailLines - Number of trailing lines to retain (default 40).
 * @param headLines - Number of leading lines to retain when output exceeds head+tail (default 25).
 * @returns Combined excerpt bounded to 14,000 characters.
 */
export function tailOf(
  buf: Buffer | string | null | undefined,
  tailLines = 40,
  headLines = 25,
): string {
  const text = (buf ?? "").toString().trim();
  if (text === "") return "";
  const all = text.split(/\r?\n/);
  if (all.length <= headLines + tailLines) {
    if (text.length <= 14_000) return text;
    return `${text.slice(0, 5_000)}\n... [truncated ${text.length - 13_000} chars] ...\n${text.slice(-8_000)}`;
  }
  const head = all.slice(0, headLines).join("\n").slice(0, 5_000);
  const tail = all.slice(-tailLines).join("\n").slice(-8_000);
  const omitted = all.length - headLines - tailLines;
  return `${head}\n... [${omitted} line(s) omitted] ...\n${tail}`;
}

/**
 * Run a shell command with no cache and no tracer, timing it as one phase.
 *
 * runner: the step runner whose clock records it.
 * name: the phase name.
 * command: the command.
 * cwd: where it runs.
 * env: its environment.
 * timeoutMs: how long it may run.
 */
export function plainRun(
  runner: StepRunner,
  name: string,
  command: string,
  cwd: string,
  env: Record<string, string>,
  timeoutMs: number,
  /** Secret values to replace in the output before the caller can read it. */
  secrets: readonly string[] = [],
): { status: number | null; output: string } {
  const t0 = Date.now();
  const r = spawnSync("bash", ["-c", command], { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  runner.mark(name, t0);
  const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  return { status: r.status, output: secrets.length === 0 ? output : redactValues(output, secrets) };
}
