/**
 * Skip a sandbox command whose inputs and outputs are unchanged.
 *
 * The key is the command string plus a content hash of the files that
 * command read, and a record of every entry it wrote: regular files with
 * their bytes, symbolic links with their targets, and empty directories. The
 * read set is the regular files the process touched by name, as the tracer
 * (`strace`) reports them. With no tracer there is no read set, and nothing
 * is skipped: a broader guess hid edits and let new files go unnoticed.
 * Nothing in either set is chosen by the file's name, so this does not know
 * about package managers, lockfiles, or tool caches.
 *
 * A restore is checked before it is trusted. Every recorded path must exist
 * with the recorded type, links must point where they did, and the files must
 * hash to what was recorded. Anything else means the step runs for real.
 *
 * A file that only a later command reads is not part of an earlier command's
 * key, once that later open has been observed. A seed-only edit then reruns
 * the seed and whatever follows it, and leaves install and build alone when
 * their own files are still on disk.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Steps whose results can be reused. The listen and the empty-directory control are not among them. */
export type CachedStep = "install" | "build" | "seed" | "test";

/** The order the cached steps run in. A later step ran against what an earlier one left. */
export const CACHED_ORDER: readonly CachedStep[] = ["install", "build", "seed", "test"];

/**
 * One path a command left behind.
 *
 * path: workspace-relative with forward slashes, or absolute for a path outside the workspace.
 * type: file, symbolic link, or empty directory.
 * target: for a link, what it points at, exactly as stored.
 */
export interface WrittenEntry {
  readonly path: string;
  readonly type: "file" | "link" | "dir";
  readonly target?: string;
}

export interface CachedCommand {
  /** The exact command string that produced this record. */
  readonly command: string;
  /** Workspace-relative regular files the command read. A path outside the workspace is not listed. */
  readonly reads: readonly string[];
  /** Content hash of `reads`, in path order. */
  readonly readHash: string;
  /** Workspace-relative paths the command created or rewrote, of every entry type. */
  readonly writes: readonly string[];
  /** The type, and a link's target, of every path in `writes` and `outside`. */
  readonly entries?: readonly WrittenEntry[];
  /** Workspace-relative paths the command removed. */
  readonly removed: readonly string[];
  /** Content hash of the regular files among `writes` and `outside`, in path order. */
  readonly writeHash: string;
  /** Absolute paths under the home folder this command wrote and a later step read. Archived with the step. */
  readonly outside?: readonly string[];
  /** Absolute paths this command wrote outside the workspace, kept to match against later reads. */
  readonly outsideWrites?: readonly string[];
  /** Set when the command's effect cannot be carried in the archive: it always runs, and this says why. */
  readonly notCacheable?: string;
}

export interface CommandCacheFile {
  readonly schema: "sandbox-command-cache/2";
  readonly steps: Partial<Record<CachedStep, CachedCommand>>;
}

/** Directory name, under `.factory/sandbox/`, holding the record and one archive per step. */
export const COMMAND_CACHE_DIR = join(".factory", "sandbox", "command-cache");

const SCHEMA = "sandbox-command-cache/2" as const;

/**
 * Load the cache record, or an empty one when the file is missing, unreadable, or from an older version.
 *
 * @param workspace - Checkout the commands run in.
 * @returns The parsed record. A corrupt file is treated as empty so the trial runs the commands.
 */
export function loadCommandCache(workspace: string): CommandCacheFile {
  const path = join(workspace, COMMAND_CACHE_DIR, "record.json");
  if (!existsSync(path)) return { schema: SCHEMA, steps: {} };
  keepOutOfGit(workspace);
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
  const dir = keepOutOfGit(workspace);
  writeFileSync(join(dir, "record.json"), `${JSON.stringify(cache, null, 2)}\n`);
}

/**
 * Make the cache folder, and make it ignore itself in git.
 *
 * The archives hold a whole install (hundreds of megabytes). Run C on the
 * harness: the setup pull-request step restored the cache, committed
 * `.factory`, and GitHub refused the push over the 100 MB file limit. A
 * `.gitignore` of `*` inside the folder keeps every `git add` away from it,
 * whatever the repo's own ignore rules say. It is written on load too, so a
 * cache restored from before this rule gets it.
 *
 * @param workspace - Checkout the cache belongs to.
 * @returns The cache folder.
 */
export function keepOutOfGit(workspace: string): string {
  const dir = join(workspace, COMMAND_CACHE_DIR);
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, ["# The factory's command cache: archives of installs, never committed.", "*", ""].join("\n"));
  return dir;
}

/**
 * The absolute location of a recorded path: workspace-relative paths are joined, absolute ones kept.
 *
 * @param workspace - Checkout the relative paths belong to.
 * @param path - A recorded path.
 */
function located(workspace: string, path: string): string {
  return isAbsolute(path) ? path : join(workspace, path);
}

/**
 * Content hash of the named regular files, in sorted path order.
 *
 * A missing file is part of the hash, so a deleted input does not match the
 * recorded one. Anything that is not a regular file (a directory, a link, a
 * socket) contributes its name and its kind, never its bytes, so a directory
 * in the list cannot crash the hash.
 *
 * @param workspace - Checkout the relative paths are relative to.
 * @param rels - Workspace-relative paths with forward slashes, or absolute paths.
 * @returns Hex sha256 of those paths and their bytes.
 */
export function hashFiles(workspace: string, rels: readonly string[]): string {
  const hash = createHash("sha256");
  for (const rel of [...rels].map(normalizeRel).sort()) {
    hash.update(rel);
    hash.update("\0");
    const abs = located(workspace, rel);
    let kind = "missing";
    try {
      const st = lstatSync(abs);
      kind = st.isFile() ? "file" : st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : "other";
    } catch {
      /* missing stays missing */
    }
    hash.update(kind === "file" ? readFileSync(abs) : kind);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Size and modification time of every entry under the workspace, without following links.
 *
 * Used only to see what a command changed. Regular files are `f:size:mtime`,
 * links `l:target`, and directories with nothing in them `d`, so a command
 * that creates a link or an empty folder is seen to have written it. The cache
 * directory and `.git` are skipped so writing the record is not mistaken for
 * a command output.
 *
 * @param workspace - Checkout to walk.
 * @returns Map of workspace-relative path to its stamp.
 */
export function snapshotStamps(workspace: string): Map<string, string> {
  const out = new Map<string, string>();
  const cacheRel = normalizeRel(COMMAND_CACHE_DIR);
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
      if (rel === ".git" || rel.startsWith(".git/") || rel === cacheRel || rel.startsWith(`${cacheRel}/`)) continue;
      try {
        if (ent.isSymbolicLink()) {
          out.set(rel, `l:${readlinkSync(abs)}`);
        } else if (ent.isDirectory()) {
          if (readdirSync(abs).length === 0) out.set(rel, "d");
          else walk(abs);
        } else if (ent.isFile()) {
          const st = lstatSync(abs);
          out.set(rel, `f:${st.size}:${st.mtimeMs}`);
        }
      } catch {
        /* an entry that vanished mid-walk is not an output */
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
    // A folder that was empty and now has files is not removed: its files are writes.
    if (!after.has(path) && !(before.get(path) === "d" && [...after.keys()].some((p) => p.startsWith(`${path}/`)))) {
      removed.push(path);
    }
  }
  writes.sort();
  removed.sort();
  return { writes, removed };
}

/**
 * The type, and a link's target, of each path as it is on disk now.
 *
 * @param workspace - Checkout the relative paths belong to.
 * @param paths - Workspace-relative or absolute paths.
 * @returns One entry per path that exists; a path that is gone is left out.
 */
export function describeEntries(workspace: string, paths: readonly string[]): WrittenEntry[] {
  const out: WrittenEntry[] = [];
  for (const path of paths) {
    const abs = located(workspace, path);
    try {
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) out.push({ path, type: "link", target: readlinkSync(abs) });
      else if (st.isDirectory()) out.push({ path, type: "dir" });
      else if (st.isFile()) out.push({ path, type: "file" });
    } catch {
      /* gone */
    }
  }
  return out;
}

/**
 * The regular files among a record's entries. Only these have bytes to hash.
 *
 * @param stored - A cached command.
 */
function fileEntries(stored: CachedCommand): string[] {
  return (stored.entries ?? []).filter((e) => e.type === "file").map((e) => e.path);
}

/**
 * Whether every recorded entry is on disk with its recorded type, link target and bytes.
 *
 * @param workspace - Checkout the relative paths belong to.
 * @param stored - The success being checked.
 * @returns Null when everything matches, otherwise the first mismatch in words.
 */
export function verifyEntries(workspace: string, stored: CachedCommand): string | null {
  for (const e of stored.entries ?? []) {
    const abs = located(workspace, e.path);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      return `${e.path} is missing`;
    }
    const type = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
    if (type !== e.type) return `${e.path} is a ${type}, not a ${e.type}`;
    if (e.type === "link") {
      let target = "";
      try { target = readlinkSync(abs); } catch { /* unreadable link */ }
      if (target !== e.target) return `${e.path} points at ${target}, not ${e.target ?? ""}`;
    }
  }
  if (hashFiles(workspace, fileEntries(stored)) !== stored.writeHash) return "a restored file's bytes differ from the recorded ones";
  for (const rel of stored.removed) {
    if (existsSync(join(workspace, rel))) return `${rel} should have been removed`;
  }
  return null;
}

/**
 * Whether a stored success can stand in for running the command again.
 *
 * The command string and the bytes of every file it read must match. Then the
 * outputs are checked; anything missing or different is restored from the
 * step's archive and checked again. A record marked not cacheable never hits.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param step - Which command this record belongs to. Selects its archive.
 * @param stored - The last success for this step, or undefined when there is none.
 * @param command - The command the manifest declares now.
 * @returns True when the step can be skipped.
 */
export function cacheHit(workspace: string, step: CachedStep, stored: CachedCommand | undefined, command: string): boolean {
  if (stored === undefined || stored.command !== command || stored.notCacheable !== undefined) return false;
  if (stored.entries === undefined) return false;
  if (hashFiles(workspace, stored.reads) !== stored.readHash) return false;
  if (verifyEntries(workspace, stored) === null) return true;
  if (!restoreStep(workspace, step, stored)) return false;
  return verifyEntries(workspace, stored) === null;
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
  if (entry.notCacheable === undefined) archiveWrites(workspace, step, [...entry.writes, ...(entry.outside ?? [])]);
  else rmSync(archivePath(workspace, step), { force: true });
  saveCommandCache(workspace, cache);
}

/**
 * Build the record for a command that just succeeded under the tracer.
 *
 * @param workspace - Checkout the command ran in.
 * @param command - The command string.
 * @param reads - Workspace-relative regular files it read.
 * @param writes - Workspace-relative paths it created or rewrote.
 * @param removed - Workspace-relative paths it removed.
 * @param outsideWrites - Absolute paths it wrote outside the workspace.
 * @param home - The home folder; defaults to the current user's.
 * @param extraCaches - Download folders the sandbox record declares (`download_caches`), added to the built-in ones.
 * @returns The record, with entry types and hashes taken from disk now.
 */
export function recordFor(
  workspace: string,
  command: string,
  reads: readonly string[],
  writes: readonly string[],
  removed: readonly string[],
  outsideWrites: readonly string[],
  home: string = homedir(),
  extraCaches: readonly string[] = [],
): CachedCommand {
  // Everything the step installed under the home folder is part of what it
  // did, read later or not: a tool installed to ~/.local and used only by the
  // app's run command, which is not a cached step, was lost on a new runner
  // when the step was skipped. Download caches are left out: they are large,
  // and a tool fills them again when it needs to.
  const kept = homeWritesToKeep(outsideWrites, home, extraCaches).filter((p) => existsSync(p));
  const entries = [...describeEntries(workspace, writes), ...describeEntries(workspace, kept)];
  // A file the step wrote and then read back (a package manager re-reading
  // its own lockfile under node_modules) is the step's effect, checked by its
  // entries. Hashed as an input, it does not exist on a fresh checkout before
  // the restore, so the step could never be skipped on a new runner.
  const own = new Set([...writes, ...removed]);
  const inputs = reads.filter((r) => !own.has(r));
  return {
    command,
    reads: inputs,
    readHash: hashFiles(workspace, inputs),
    writes,
    entries,
    removed,
    writeHash: hashFiles(workspace, entries.filter((e) => e.type === "file").map((e) => e.path)),
    ...(outsideWrites.length === 0 ? {} : { outsideWrites }),
    ...(kept.length === 0 ? {} : { outside: kept }),
  };
}

/**
 * Folders under the home folder that only hold downloads a tool can fetch
 * again. These are the defaults; the sandbox record's `download_caches` adds
 * to them.
 */
export const HOME_DOWNLOAD_CACHES: readonly string[] = [
  ".npm/_cacache",
  ".npm/_logs",
  ".npm/_npx",
  ".cache/pip",
  ".cache/yarn",
  ".cache/pnpm",
  ".yarn/berry/cache",
  ".cache/go-build",
  ".cargo/registry/cache",
  ".gradle/caches/build-cache-1",
  ".cache/node-gyp",
];

/**
 * The paths a step wrote under the home folder that restoring the step must put back.
 *
 * @param outsideWrites - Absolute paths it wrote outside the workspace.
 * @param home - The home folder.
 * @param extraCaches - Download folders the sandbox record declares, relative to the home folder.
 */
export function homeWritesToKeep(outsideWrites: readonly string[], home: string = homedir(), extraCaches: readonly string[] = []): string[] {
  const caches = [...HOME_DOWNLOAD_CACHES, ...extraCaches.map((c) => c.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter((c) => c !== "" && !c.startsWith(".."))];
  const root = resolve(home);
  const out: string[] = [];
  for (const p of outsideWrites) {
    const abs = resolve(p);
    const rel = relative(root, abs).split(sep).join("/");
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
    if (caches.some((c) => rel === c || rel.startsWith(`${c}/`))) continue;
    out.push(p);
  }
  return [...new Set(out)].sort();
}

/**
 * Carry an earlier step's outside writes that a later step read.
 *
 * A path under the home folder is archived with the earlier step, so a new
 * runner gets it back. Anything else (a system folder) cannot be put back by
 * an unprivileged restore, so that step is marked not cacheable and always runs.
 *
 * @param workspace - Checkout the record is stored in.
 * @param cache - The record loaded for this trial. Mutated, then written.
 * @param laterReads - Absolute paths outside the workspace that the later step read.
 * @param home - The home folder; defaults to the current user's.
 * @param reader - The step that did the reading. Only steps before it are matched, so a step never carries its own effects.
 * @returns The steps that changed, with what happened to each.
 */
export function carryOutsideReads(
  workspace: string,
  cache: CommandCacheFile,
  laterReads: readonly string[],
  home: string = homedir(),
  reader?: CachedStep,
): string[] {
  const notes: string[] = [];
  if (laterReads.length === 0) return notes;
  const read = new Set(laterReads);
  const homeRoot = resolve(home);
  const earlier = reader === undefined ? CACHED_ORDER : CACHED_ORDER.slice(0, CACHED_ORDER.indexOf(reader));
  for (const step of earlier) {
    const stored = cache.steps[step];
    if (stored === undefined || stored.notCacheable !== undefined) continue;
    const hits = (stored.outsideWrites ?? []).filter((p) => read.has(p));
    if (hits.length === 0) continue;
    const system = hits.filter((p) => !(resolve(p) === homeRoot || resolve(p).startsWith(`${homeRoot}${sep}`) || resolve(p).startsWith(`${homeRoot}/`)));
    if (system.length > 0) {
      const updated: CachedCommand = { ...stored, notCacheable: `it wrote ${system[0]} outside the workspace and the home folder, and a later step read it` };
      rememberCommand(workspace, cache, step, updated);
      notes.push(`${step}: not cacheable, ${updated.notCacheable}`);
      continue;
    }
    const outside = [...new Set([...(stored.outside ?? []), ...hits])].sort();
    const outsideEntries = describeEntries(workspace, outside);
    const entries = [...(stored.entries ?? []).filter((e) => !isAbsolute(e.path)), ...outsideEntries];
    const updated: CachedCommand = {
      ...stored,
      outside,
      entries,
      writeHash: hashFiles(workspace, entries.filter((e) => e.type === "file").map((e) => e.path)),
    };
    rememberCommand(workspace, cache, step, updated);
    notes.push(`${step}: archived ${hits.length} file(s) it wrote under the home folder that a later step read`);
  }
  return notes;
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
  const from = CACHED_ORDER.indexOf(step);
  for (const name of CACHED_ORDER.slice(from)) {
    delete cache.steps[name];
    rmSync(archivePath(workspace, name), { force: true });
  }
  saveCommandCache(workspace, cache);
}

export interface ObservedRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Workspace regular files the process read, or null when no tracer ran. */
  readonly reads: readonly string[] | null;
  /** Absolute paths outside the workspace the process read, or null when no tracer ran. */
  readonly outsideReads?: readonly string[] | null;
  /** Absolute paths outside the workspace the process wrote, or null when no tracer ran. */
  readonly outsideWrites?: readonly string[] | null;
  /** Whether the command ran under the tracer. */
  readonly traced: boolean;
}

/** Whether `strace` is on this machine, asked once per process. */
let tracerPresent: boolean | null = null;

/**
 * Whether the file tracer is installed here.
 *
 * `BSF_TRACER=off` makes this machine behave as one without a tracer, which
 * is how a test checks that nothing is skipped there.
 *
 * @returns True when `strace -V` runs.
 */
export function hasTracer(): boolean {
  if (process.env["BSF_TRACER"] === "off") return false;
  if (tracerPresent === null) {
    const r = spawnSync("strace", ["-V"], { encoding: "utf8" });
    tracerPresent = r.error === undefined && r.status === 0;
  }
  return tracerPresent;
}

/**
 * Whether a command calls `sudo`. Programs that rely on the setuid bit lose
 * their privileges while traced (strace(1)), so such a command runs untraced
 * and its step is not cached.
 *
 * @param command - The manifest command.
 */
export function usesSudo(command: string): boolean {
  return /(^|[\s;&|(`])sudo(\s|$)/.test(command);
}

/**
 * The traced run, as a bash script reading its inputs from the environment.
 *
 * `strace -f` follows every process the command starts and exits only when
 * the last of them does. Build tools leave servers running after the command
 * itself is done (MSBuild and the C# compiler server for minutes, Gradle's
 * daemon for hours), so waiting for strace waited out those servers or the
 * step's timeout. Instead the command's own exit status is written to a file
 * by an EXIT trap; once it is there, the processes strace still follows are
 * ended and strace is stopped. The trace then holds everything the command
 * did, which is all the cache needs. Ending them rather than detaching is
 * deliberate: `--seccomp-bpf` leaves its filter on a process after strace
 * lets go, and from then on every file system call it makes fails, so a
 * detached server would be broken rather than idle. The next build starts a
 * fresh one. They are found by `TracerPid` in /proc, which also catches a
 * server that left its parent's process group. `-I 2` matters too: with
 * `-o FILE PROG` strace otherwise blocks fatal signals until its tracees exit.
 *
 * Inputs: BSF_TRACE_FILE (strace's log), BSF_TRACE_STATUS (the status file),
 * BSF_TRACE_INNER (the traced shell, below),
 * BSF_TRACE_COMMAND (the manifest command). They are removed from the
 * command's own environment. Exits with the command's status, or strace's
 * when the command never started.
 */
const TRACED_RUN = String.raw`
bsf_status="$BSF_TRACE_STATUS"; bsf_trace="$BSF_TRACE_FILE"
unset BSF_TRACE_STATUS BSF_TRACE_FILE
BSF_TRACE_STATUS_INNER="$bsf_status" strace -I 2 -f --seccomp-bpf -e trace=%file -o "$bsf_trace" bash -c "$BSF_TRACE_INNER" &
bsf_pid=$!
trap 'kill -TERM "$bsf_pid" 2>/dev/null' TERM INT
while kill -0 "$bsf_pid" 2>/dev/null; do
  if [ -s "$bsf_status" ]; then
    sleep 1
    for bsf_st in /proc/[0-9]*/status; do
      if [ "$(sed -n 's/^TracerPid:[[:space:]]*//p' "$bsf_st" 2>/dev/null)" = "$bsf_pid" ]; then
        kill -KILL "$(basename "$(dirname "$bsf_st")")" 2>/dev/null
      fi
    done
    kill -TERM "$bsf_pid" 2>/dev/null
    break
  fi
  sleep 0.1
done
wait "$bsf_pid"; bsf_rc=$?
if [ -s "$bsf_status" ]; then exit "$(cat "$bsf_status")"; fi
exit "$bsf_rc"
`;

/** The traced shell: runs the command with an EXIT trap that writes its status, after dropping the tracer's variables. */
const TRACED_INNER = String.raw`
bsf_s="$BSF_TRACE_STATUS_INNER"; bsf_c="$BSF_TRACE_COMMAND"
unset BSF_TRACE_STATUS_INNER BSF_TRACE_COMMAND BSF_TRACE_INNER
trap 'echo $? > "$bsf_s"' EXIT
eval "$bsf_c"
`;

/**
 * Run a command, and report which files it touched by name when `strace` is installed.
 *
 * The trace covers every system call that takes a file name (strace's `%file`
 * class), and `--seccomp-bpf` stops the command only on those calls, so the
 * trace costs little. `strace` is a property of the runner, not of the repo.
 * When it is absent the command still runs and the read set is null.
 *
 * @param workspace - Working directory for the command.
 * @param command - The manifest command, passed to `bash -c`.
 * @param env - The closed environment the sandbox already built.
 * @param timeoutMs - How long the command may run.
 * @param trace - When false, do not try `strace`.
 * @returns The process result and, when traced, the paths it read and wrote.
 */
export function runObserved(
  workspace: string,
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  trace: boolean,
): ObservedRun {
  const common = { cwd: workspace, env, encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs };
  if (trace && hasTracer()) {
    const traceFile = join(tmpdir(), `bsf-strace-${process.pid}-${Date.now()}.log`);
    const statusFile = `${traceFile}.status`;
    const traced = spawnSync("bash", ["-c", TRACED_RUN], {
      ...common,
      env: { ...env, BSF_TRACE_FILE: traceFile, BSF_TRACE_STATUS: statusFile, BSF_TRACE_COMMAND: command, BSF_TRACE_INNER: TRACED_INNER },
    });
    const parsed = parseStraceTrace(traceFile, workspace);
    rmSync(traceFile, { force: true });
    rmSync(statusFile, { force: true });
    return {
      status: traced.status,
      stdout: traced.stdout ?? "",
      stderr: traced.stderr ?? "",
      reads: parsed?.reads ?? null,
      outsideReads: parsed?.outsideReads ?? null,
      outsideWrites: parsed?.outsideWrites ?? null,
      traced: parsed !== null,
    };
  }
  const plain = spawnSync("bash", ["-c", command], common);
  return { status: plain.status, stdout: plain.stdout ?? "", stderr: plain.stderr ?? "", reads: null, traced: false };
}

/** System calls in strace's `%file` class that change what is at a name. */
const WRITING_CALLS = new Set([
  "creat", "mkdir", "mkdirat", "rename", "renameat", "renameat2", "unlink", "unlinkat", "rmdir",
  "symlink", "symlinkat", "link", "linkat", "truncate", "chmod", "fchmodat", "chown", "lchown", "fchownat",
  "utime", "utimes", "utimensat", "futimesat", "mknod", "mknodat", "setxattr", "lsetxattr", "removexattr", "lremovexattr",
]);

/** Folders whose contents are never an effect worth carrying: the kernel's views and scratch space. */
const OUTSIDE_IGNORED = ["/proc", "/sys", "/dev", "/tmp", "/run", "/var/tmp"];

/**
 * What an `strace -f -e trace=%file` log says the command read and wrote.
 *
 * Reads inside the workspace keep regular files only: a directory, a socket
 * or a device is never an input, nor is anything under `.git/` or the cache's
 * own folder. Writes and reads outside the workspace are kept as absolute
 * paths, so a later step can be matched against an earlier one's effects.
 * A missing or empty log means the tracer did not run, and the result is null.
 *
 * @param traceFile - The file `strace -o` wrote.
 * @param workspace - Checkout. Relative names in the log are resolved against it.
 * @returns The three sets, or null when there is no trace to read.
 */
export function parseStraceTrace(
  traceFile: string,
  workspace: string,
): { reads: string[]; outsideReads: string[]; outsideWrites: string[] } | null {
  if (!existsSync(traceFile)) return null;
  let text = "";
  try {
    text = readFileSync(traceFile, "utf8");
  } catch {
    return null;
  }
  if (text.trim() === "") return null;
  const root = resolve(workspace);
  const cacheRel = normalizeRel(COMMAND_CACHE_DIR);
  const reads = new Set<string>();
  const outsideReads = new Set<string>();
  const outsideWrites = new Set<string>();
  for (const line of text.split("\n")) {
    const call = /^(?:\[pid\s+)?\d*\]?\s*(?:<\.\.\.\s+)?([a-z0-9_]+)[( ]/.exec(line.trim());
    if (call === null) continue;
    const name = call[1] ?? "";
    // A failed call changed nothing and read nothing.
    if (/\)\s+=\s+-1\b/.test(line)) continue;
    const writing =
      WRITING_CALLS.has(name) ||
      ((name === "open" || name === "openat" || name === "openat2") && /O_(WRONLY|RDWR|CREAT|TRUNC)/.test(line));
    for (const match of line.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
      const raw = (match[1] ?? "").replace(/\\(.)/g, "$1");
      if (raw === "") continue;
      const abs = resolve(workspace, raw);
      const rel = normalizeRel(relative(root, abs));
      const inside = !(rel.startsWith("..") || isAbsolute(rel) || rel === "");
      if (inside) {
        if (writing) continue;
        if (rel === ".git" || rel.startsWith(".git/") || rel === cacheRel || rel.startsWith(`${cacheRel}/`)) continue;
        try {
          if (lstatSync(abs).isFile()) reads.add(rel);
        } catch {
          /* gone or never there */
        }
        continue;
      }
      const posix = normalizeRel(abs);
      if (OUTSIDE_IGNORED.some((d) => posix === d || posix.startsWith(`${d}/`))) continue;
      if (writing) outsideWrites.add(abs);
      else {
        try {
          if (lstatSync(abs).isFile()) outsideReads.add(abs);
        } catch {
          /* gone */
        }
      }
    }
  }
  return { reads: [...reads].sort(), outsideReads: [...outsideReads].sort(), outsideWrites: [...outsideWrites].sort() };
}

/**
 * Workspace-relative regular files a trace says were read. Kept for callers that only need reads.
 *
 * @param traceFile - The file `strace -o` wrote.
 * @param workspace - Checkout. Opens outside it are ignored.
 * @returns Relative paths, or null when there is no trace to read.
 */
export function parseStraceReads(traceFile: string, workspace: string): string[] | null {
  return parseStraceTrace(traceFile, workspace)?.reads ?? null;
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
 * Whatever is at a recorded path is removed first, so a stale file or a
 * dangling link cannot stop `tar` from putting the recorded entry back.
 *
 * @param workspace - Checkout to restore into.
 * @param step - Which command's archive to unpack.
 * @param stored - The success being restored. Its removed paths are deleted.
 * @returns True when the archive unpacked; the caller verifies the result.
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
  const all = [...stored.writes, ...(stored.outside ?? [])];
  if (all.length === 0) return true;
  if (!existsSync(archive)) return false;
  for (const e of stored.entries ?? []) {
    if (e.type === "dir") continue;
    try {
      lstatSync(located(workspace, e.path));
      rmSync(located(workspace, e.path), { force: true, recursive: true });
    } catch {
      /* nothing there */
    }
  }
  const unpacked = spawnSync("tar", ["-xpPf", archive, "-C", workspace], { encoding: "utf8" });
  // A damaged archive is the cache failing, not a miss: the caller turns the
  // cache off for the run and says so, and the step runs for real.
  if (unpacked.status !== 0) throw new Error(`the archive for ${step} could not be unpacked: ${(unpacked.stderr ?? "").trim().split("\n")[0] ?? ""}`);
  return true;
}

/**
 * Pack what a command wrote so a later trial on an empty checkout can put it back.
 *
 * `tar` keeps links as links, empty folders as folders, and file modes. Paths
 * outside the workspace are stored absolute (`-P`). The archive is not
 * compressed: the Actions cache compresses it on save, and compressing twice
 * only costs time. An empty write set writes no archive.
 *
 * @param workspace - Checkout the paths are relative to.
 * @param step - Which command's outputs these are.
 * @param writes - Workspace-relative or absolute paths to pack.
 */
function archiveWrites(workspace: string, step: CachedStep, writes: readonly string[]): void {
  const archive = archivePath(workspace, step);
  keepOutOfGit(workspace);
  rmSync(archive, { force: true });
  if (writes.length === 0) return;
  const list = join(workspace, COMMAND_CACHE_DIR, `${step}.list`);
  writeFileSync(list, `${writes.join("\n")}\n`);
  const packed = spawnSync("tar", ["--no-recursion", "-cPf", archive, "-C", workspace, "-T", list], { encoding: "utf8" });
  rmSync(list, { force: true });
  if (packed.status !== 0) {
    rmSync(archive, { force: true });
    throw new Error(`could not archive the ${step} step's outputs: ${(packed.stderr ?? "").trim().split("\n").slice(-1)[0] ?? ""}`);
  }
}
