/**
 * Skip a sandbox command whose inputs and outputs are unchanged.
 *
 * The key is the command string plus a content hash of the files that
 * command read, and a content hash of the files it wrote. The read set is
 * the workspace paths the process opened, when the operating system can say
 * so. Otherwise it is every file that was already there and that the command
 * did not rewrite. The write set is whatever appeared, changed, or disappeared
 * while the command ran. Nothing in either set is chosen by the file's name,
 * so this does not know about package managers, lockfiles, or tool caches.
 *
 * A file that only a later command reads is not part of an earlier command's
 * key, once that later open has been observed. A seed-only edit then reruns
 * the seed and whatever follows it, and leaves install and build alone when
 * their own files are still on disk.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

/** Steps whose results can be reused. The listen and the empty-directory control are not among them. */
export type CachedStep = "install" | "build" | "seed" | "test";

export interface CachedCommand {
  /** The exact command string that produced this record. */
  readonly command: string;
  /** Workspace-relative paths the command read. A path outside the workspace is not listed. */
  readonly reads: readonly string[];
  /** Content hash of `reads`, in path order. */
  readonly readHash: string;
  /** Workspace-relative paths the command created or rewrote. */
  readonly writes: readonly string[];
  /** Workspace-relative paths the command removed. */
  readonly removed: readonly string[];
  /** Content hash of `writes`, in path order. */
  readonly writeHash: string;
}

export interface CommandCacheFile {
  readonly schema: "sandbox-command-cache/1";
  readonly steps: Partial<Record<CachedStep, CachedCommand>>;
}

/** Directory name, under `.factory/sandbox/`, holding the record and one archive per step. */
export const COMMAND_CACHE_DIR = join(".factory", "sandbox", "command-cache");

const SCHEMA = "sandbox-command-cache/1" as const;

/**
 * Load the cache record, or an empty one when the file is missing or unreadable.
 *
 * @param workspace - Checkout the commands run in.
 * @returns The parsed record. A corrupt file is treated as empty so the trial runs the commands.
 */
export function loadCommandCache(workspace: string): CommandCacheFile {
  const path = join(workspace, COMMAND_CACHE_DIR, "record.json");
  if (!existsSync(path)) return { schema: SCHEMA, steps: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as CommandCacheFile;
    if (parsed.schema !== SCHEMA || parsed.steps === null || typeof parsed.steps !== "object") {
      return { schema: SCHEMA, steps: {} };
    }
    return parsed;
  } catch {
    return { schema: SCHEMA, steps: {} };
  }
}

/**
 * Write the cache record. Archives of outputs live beside it and are not part of this file.
 *
 * @param workspace - Checkout the commands run in.
 * @param cache - The record to store.
 */
export function saveCommandCache(workspace: string, cache: CommandCacheFile): void {
  const dir = join(workspace, COMMAND_CACHE_DIR);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "record.json"), `${JSON.stringify(cache, null, 2)}\n`);
}

/**
 * Content hash of the named workspace files, in sorted path order.
 *
 * A missing file is part of the hash, so a deleted input does not match the
 * recorded one. The hash is of the bytes, not of the name of the tool that wrote them.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param rels - Workspace-relative paths, with forward slashes.
 * @returns Hex sha256 of those paths and their bytes.
 */
export function hashFiles(workspace: string, rels: readonly string[]): string {
  const hash = createHash("sha256");
  for (const rel of [...rels].map(normalizeRel).sort()) {
    hash.update(rel);
    hash.update("\0");
    const abs = join(workspace, rel);
    hash.update(existsSync(abs) ? readFileSync(abs) : "missing");
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Size and modification time of every file under the workspace.
 *
 * Used only to see what a command changed. The cache key itself is a content
 * hash of the read and write sets, not of these stamps. The cache directory
 * and `.git` are skipped so writing the record is not mistaken for a command output.
 *
 * @param workspace - Checkout to walk.
 * @returns Map of workspace-relative path to `size:mtimeMs`.
 */
export function snapshotStamps(workspace: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = join(dir, ent.name);
      const rel = normalizeRel(relative(workspace, abs));
      if (rel === ".git" || rel.startsWith(".git/") || rel === normalizeRel(COMMAND_CACHE_DIR) || rel.startsWith(`${normalizeRel(COMMAND_CACHE_DIR)}/`)) {
        continue;
      }
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile()) {
        try {
          const st = statSync(abs);
          out.set(rel, `${st.size}:${st.mtimeMs}`);
        } catch {
          /* a file that vanished mid-walk is not an input */
        }
      }
    }
  };
  walk(workspace);
  return out;
}

/**
 * Paths a command created, rewrote, or removed, from two stamp snapshots.
 *
 * @param before - Stamps taken before the command.
 * @param after - Stamps taken after the command.
 * @returns Writes and removals, each sorted, with forward slashes.
 */
export function changedPaths(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): { writes: string[]; removed: string[] } {
  const writes: string[] = [];
  const removed: string[] = [];
  for (const [path, stamp] of after) {
    if (before.get(path) !== stamp) writes.push(path);
  }
  for (const path of before.keys()) {
    if (!after.has(path)) removed.push(path);
  }
  writes.sort();
  removed.sort();
  return { writes, removed };
}

/**
 * Files that were already in the tree and that the command did not itself rewrite.
 *
 * This is the read set when the operating system cannot say which files the
 * process opened. It is broader than a real trace: any untouched file counts,
 * so an edit to a file the command never opens still reruns it.
 *
 * @param before - Stamps taken before the command.
 * @param writes - Paths the command created or rewrote.
 * @param removed - Paths the command removed.
 * @returns Sorted workspace-relative paths.
 */
export function fallbackReads(
  before: ReadonlyMap<string, string>,
  writes: readonly string[],
  removed: readonly string[],
): string[] {
  const touched = new Set([...writes, ...removed]);
  return [...before.keys()].filter((path) => !touched.has(path)).sort();
}

/**
 * Whether a stored success can stand in for running the command again.
 *
 * The command string, the bytes of every file it read, and the bytes of every
 * file it wrote must all match. A write that is missing is restored from the
 * archive beside the record when that archive is present.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param step - Which command this record belongs to. Selects its archive.
 * @param stored - The last success for this step, or undefined when there is none.
 * @param command - The command the manifest declares now.
 * @returns True when the step can be skipped.
 */
export function cacheHit(workspace: string, step: CachedStep, stored: CachedCommand | undefined, command: string): boolean {
  if (stored === undefined || stored.command !== command) return false;
  if (hashFiles(workspace, stored.reads) !== stored.readHash) return false;
  const missing = stored.writes.some((rel) => !existsSync(join(workspace, rel)));
  const stillThere = stored.removed.some((rel) => existsSync(join(workspace, rel)));
  if (missing || stillThere) {
    if (!restoreStep(workspace, step, stored)) return false;
  }
  return hashFiles(workspace, stored.writes) === stored.writeHash && stored.removed.every((rel) => !existsSync(join(workspace, rel)));
}

/**
 * Store one successful command, replacing whatever was recorded for that step.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param cache - The record loaded for this trial. Mutated, then written.
 * @param step - Which manifest command this was.
 * @param entry - The reads, writes, and hashes from the run that just succeeded.
 */
export function rememberCommand(workspace: string, cache: CommandCacheFile, step: CachedStep, entry: CachedCommand): void {
  cache.steps[step] = entry;
  archiveWrites(workspace, step, entry.writes);
  saveCommandCache(workspace, cache);
}

/**
 * Drop a step and every step after it. A failed command must not be skipped next time,
 * and later commands ran against whatever it left behind.
 *
 * @param workspace - Checkout the record is stored in.
 * @param cache - The record loaded for this trial. Mutated, then written.
 * @param step - The command that failed.
 */
export function forgetFrom(workspace: string, cache: CommandCacheFile, step: CachedStep): void {
  const order: readonly CachedStep[] = ["install", "build", "seed", "test"];
  const from = order.indexOf(step);
  for (const name of order.slice(from)) {
    delete cache.steps[name];
    rmSync(archivePath(workspace, name), { force: true });
  }
  saveCommandCache(workspace, cache);
}

export interface ObservedRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Workspace paths the process opened, or null when no tracer was available. */
  readonly reads: readonly string[] | null;
}

/**
 * Run a command, and report which workspace files it opened when `strace` is installed.
 *
 * `strace` is a property of the runner, not of the repo. When it is absent the
 * command still runs and `reads` is null, so the caller uses the broader fallback.
 *
 * @param workspace - Working directory for the command.
 * @param command - The manifest command, passed to `bash -c`.
 * @param env - The closed environment the sandbox already built.
 * @param timeoutMs - How long the command may run.
 * @param trace - When false, do not try `strace`. Tests that supply their own read set use this.
 * @returns The process result and, when traced, the workspace-relative paths it opened.
 */
export function runObserved(
  workspace: string,
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  trace: boolean,
): ObservedRun {
  const common = { cwd: workspace, env, encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs };
  if (trace) {
    const traceFile = join(tmpdir(), `bsf-strace-${process.pid}-${Date.now()}.log`);
    const traced = spawnSync("strace", ["-f", "-e", "trace=openat", "-o", traceFile, "bash", "-c", command], common);
    const missing = traced.error !== undefined && (traced.error as NodeJS.ErrnoException).code === "ENOENT";
    if (!missing) {
      const reads = parseStraceReads(traceFile, workspace);
      rmSync(traceFile, { force: true });
      return {
        status: traced.status,
        stdout: traced.stdout ?? "",
        stderr: traced.stderr ?? "",
        reads,
      };
    }
  }
  const plain = spawnSync("bash", ["-c", command], common);
  return { status: plain.status, stdout: plain.stdout ?? "", stderr: plain.stderr ?? "", reads: null };
}

/**
 * Workspace-relative paths mentioned by an `strace -e trace=openat` log.
 *
 * A log that is missing or empty means the tracer did not run, and the result
 * is null so the caller does not treat "traced nothing" as a real empty read set.
 * A log that ran and named no file inside the workspace is an empty list: the
 * command did not read this repo.
 *
 * @param traceFile - The file `strace -o` wrote.
 * @param workspace - Checkout. Opens outside it are ignored.
 * @returns Relative paths, or null when there is no trace to read.
 */
export function parseStraceReads(traceFile: string, workspace: string): string[] | null {
  if (!existsSync(traceFile)) return null;
  let text = "";
  try {
    text = readFileSync(traceFile, "utf8");
  } catch {
    return null;
  }
  if (text.trim() === "") return null;
  const root = resolve(workspace);
  const found = new Set<string>();
  for (const match of text.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
    const raw = (match[1] ?? "").replace(/\\(.)/g, "$1");
    if (raw === "") continue;
    const abs = resolve(workspace, raw);
    const rel = normalizeRel(relative(root, abs));
    if (rel.startsWith("..") || isAbsolute(rel) || rel === "") continue;
    if (!existsSync(abs)) continue;
    found.add(rel);
  }
  return [...found].sort();
}

function normalizeRel(rel: string): string {
  return rel.replace(/\\/g, "/");
}

function archivePath(workspace: string, step: CachedStep): string {
  return join(workspace, COMMAND_CACHE_DIR, `${step}.tar`);
}

/**
 * Restore one step's outputs from its archive.
 *
 * @param workspace - Checkout to restore into.
 * @param step - Which command's archive to unpack.
 * @param stored - The success being restored. Its removed paths are deleted.
 * @returns True when every recorded write exists afterwards.
 */
export function restoreStep(workspace: string, step: CachedStep, stored: CachedCommand): boolean {
  const archive = archivePath(workspace, step);
  for (const rel of stored.removed) {
    const abs = join(workspace, rel);
    if (!existsSync(abs)) continue;
    try {
      unlinkSync(abs);
    } catch {
      rmSync(abs, { force: true, recursive: true });
    }
  }
  if (stored.writes.length === 0) return true;
  if (!existsSync(archive)) return false;
  const unpacked = spawnSync("tar", ["-xf", archive, "-C", workspace], { encoding: "utf8" });
  if (unpacked.status !== 0) return false;
  return stored.writes.every((rel) => existsSync(join(workspace, rel)));
}

/**
 * Pack the files a command wrote so a later trial on an empty checkout can put them back.
 *
 * The archive is an effect of the command, not a layout chosen for one package manager.
 * An empty write set writes no archive.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param step - Which command's outputs these are.
 * @param writes - Workspace-relative paths to pack.
 */
function archiveWrites(workspace: string, step: CachedStep, writes: readonly string[]): void {
  const archive = archivePath(workspace, step);
  mkdirSync(join(workspace, COMMAND_CACHE_DIR), { recursive: true });
  rmSync(archive, { force: true });
  if (writes.length === 0) return;
  const list = join(workspace, COMMAND_CACHE_DIR, `${step}.list`);
  writeFileSync(list, `${writes.join("\n")}\n`);
  const packed = spawnSync("tar", ["-cf", archive, "-C", workspace, "-T", list], { encoding: "utf8" });
  rmSync(list, { force: true });
  if (packed.status !== 0) rmSync(archive, { force: true });
}
