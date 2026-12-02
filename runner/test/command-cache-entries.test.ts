/**
 * The command cache keeps every kind of entry a command leaves, checks a
 * restore before trusting it, and can never change a trial's outcome.
 *
 * Boot 1 of the product repo's setup crashed with EISDIR because a traced
 * directory was hashed as a file; boot 9 restored `node_modules` without its
 * links and failed with `next: not found`. These tests fail on the code
 * before the fix for both.
 *
 * Exports:
 *     None. Vitest tests.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMMAND_CACHE_DIR,
  carryOutsideReads,
  changedPaths,
  hasTracer,
  saveCommandCache,
  hashFiles,
  loadCommandCache,
  parseStraceTrace,
  runObserved,
  snapshotStamps,
  usesSudo,
  type CachedStep,
} from "../src/commands/command-cache.js";
import { seedIsCacheable, trialSandbox } from "../src/commands/sandbox.js";

const unix = process.platform !== "win32";

/**
 * A folder with a build_and_test recipe written as `candidate.json`.
 *
 * commands: the recipe's commands.
 */
function recipe(commands: Record<string, string | null>): string {
  const dir = mkdtempSync(join(tmpdir(), "bsf-entries-"));
  writeFileSync(join(dir, "candidate.json"), JSON.stringify({
    schema: "sandbox/1", tier: "build_and_test", tier_reason: null,
    commands: { install: null, build: null, run: null, test: null, ...commands },
    app_url: null, env: [], services: [], egress: [], stubs: [], dropped: [],
    capabilities: { exercised: ["x"], not_exercised: [] },
    episode: [{ attempt: 1, tried: "t", observed: "o", changed: null }],
    frozen_at: "2026-12-01T00:00:00Z",
  }));
  return dir;
}

/** Every entry under a folder with its type and link target, sorted, for comparing two trees. */
function listing(root: string, rel = ""): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, rel)).sort()) {
    const r = rel === "" ? name : `${rel}/${name}`;
    const st = lstatSync(join(root, r));
    if (st.isSymbolicLink()) out.push(`link ${r} -> ${readlinkSync(join(root, r))}`);
    else if (st.isDirectory()) {
      const inner = listing(root, r);
      out.push(inner.length === 0 ? `dir ${r}` : "", ...inner);
    } else out.push(`file ${r} ${readFileSync(join(root, r), "utf8")}`);
  }
  return out.filter((x) => x !== "");
}

/** Install writes a file, a link to it, and an empty folder under `deps/`, as a package manager does. */
const INSTALL = "mkdir -p deps/bin deps/empty && printf 'echo built > out.txt' > deps/tool.sh && ln -sf ../tool.sh deps/bin/tool";
const BUILD = "bash deps/bin/tool && test -d deps/empty";
const reads = (step: CachedStep): readonly string[] => (step === "install" ? ["candidate.json"] : step === "build" ? ["deps/tool.sh", "deps/bin/tool"] : []);

afterEach(() => {
  delete process.env["BSF_TRACER"];
});

describe("the entries a command leaves", () => {
  it.runIf(unix)("snapshots a link as a link and an empty folder as a folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-snap-"));
    const before = snapshotStamps(dir);
    mkdirSync(join(dir, "empty"));
    writeFileSync(join(dir, "f"), "x");
    symlinkSync("f", join(dir, "l"));
    const { writes } = changedPaths(before, snapshotStamps(dir));
    expect(writes).toEqual(["empty", "f", "l"]);
  });

  it("hashes a directory in the list without reading it as a file (the EISDIR crash)", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-hash-"));
    mkdirSync(join(dir, "node_modules"));
    expect(() => hashFiles(dir, ["node_modules"])).not.toThrow();
  });

  it("keeps only regular files in a traced read set, and sees writes outside the workspace", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-trace-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "package-lock.json"), "{}");
    // Not under /tmp, which the parser ignores as scratch space.
    const outside = mkdtempSync(join(homedir(), ".bsf-test-home-"));
    writeFileSync(join(outside, "lib.py"), "x = 1");
    const log = join(dir, "trace.log");
    writeFileSync(log, [
      `101 openat(AT_FDCWD, "${join(dir, "package-lock.json").replace(/\\/g, "/")}", O_RDONLY|O_CLOEXEC) = 3`,
      `101 openat(AT_FDCWD, "${join(dir, "src").replace(/\\/g, "/")}", O_RDONLY|O_DIRECTORY) = 4`,
      `101 openat(AT_FDCWD, "${join(dir, ".git", "HEAD").replace(/\\/g, "/")}", O_RDONLY) = 5`,
      `101 openat(AT_FDCWD, "/home/someone/.local/new.py", O_WRONLY|O_CREAT|O_TRUNC, 0644) = 6`,
      `101 openat(AT_FDCWD, "${join(outside, "lib.py").replace(/\\/g, "/")}", O_RDONLY) = 7`,
      `101 stat("${join(dir, "missing.txt").replace(/\\/g, "/")}", 0x7ffd) = -1 ENOENT (No such file or directory)`,
      `101 mkdir("/proc/self/x", 0755) = -1 EEXIST`,
    ].join("\n"));
    const parsed = parseStraceTrace(log, dir);
    expect(parsed?.reads).toEqual(["package-lock.json"]);
    expect(parsed?.outsideWrites).toContain("/home/someone/.local/new.py");
    expect(parsed?.outsideReads.map((p) => p.replace(/\\/g, "/"))).toContain(join(outside, "lib.py").replace(/\\/g, "/"));
  });

  it("names a command that calls sudo, which loses its privileges under the tracer", () => {
    expect(usesSudo("sudo true && npm ci")).toBe(true);
    expect(usesSudo("echo pseudo && ./sudoers-check")).toBe(false);
  });
});

describe("a restored workspace behaves like a real one", () => {
  it.runIf(unix)("skips install on a fresh copy even when install read back a file it had just written", async () => {
    // What npm does with node_modules/.package-lock.json. The corpus caught it:
    // hashed as an input, that file is missing on a new runner before restore.
    const ownReads = (step: CachedStep): readonly string[] => (step === "install" ? ["candidate.json", "deps/tool.sh"] : reads(step));
    const run = (workspace: string) => trialSandbox({ manifestPath: join(workspace, "candidate.json"), workspace, out: join(workspace, "trial.json"), traceReads: ownReads, log: () => {} });
    const dir = recipe({ install: INSTALL, build: BUILD });
    await run(dir);
    const fresh = recipe({ install: INSTALL, build: BUILD });
    mkdirSync(join(fresh, COMMAND_CACHE_DIR), { recursive: true });
    for (const f of readdirSync(join(dir, COMMAND_CACHE_DIR))) writeFileSync(join(fresh, COMMAND_CACHE_DIR, f), readFileSync(join(dir, COMMAND_CACHE_DIR, f)));
    const restored = await run(fresh);
    expect(restored.steps.find((s) => s.step === "install")?.restored).toBe(true);
  });

  it.runIf(unix)("restores a link, an empty folder and a file onto a fresh copy, so build passes without install", async () => {
    const dir = recipe({ install: INSTALL, build: BUILD });
    const run = (workspace: string) => trialSandbox({ manifestPath: join(workspace, "candidate.json"), workspace, out: join(workspace, "trial.json"), traceReads: reads, log: () => {} });
    const cold = await run(dir);
    expect(cold.steps.every((s) => s.ok)).toBe(true);
    const coldListing = listing(join(dir, "deps"));

    // A new runner: a fresh copy of the checkout with only the cache carried over.
    const fresh = recipe({ install: INSTALL, build: BUILD });
    mkdirSync(join(fresh, COMMAND_CACHE_DIR), { recursive: true });
    for (const f of readdirSync(join(dir, COMMAND_CACHE_DIR))) writeFileSync(join(fresh, COMMAND_CACHE_DIR, f), readFileSync(join(dir, COMMAND_CACHE_DIR, f)));
    const restored = await run(fresh);
    expect(restored.steps.find((s) => s.step === "install")?.restored).toBe(true);
    expect(restored.steps.find((s) => s.step === "build")?.restored).toBe(true);
    expect(listing(join(fresh, "deps"))).toEqual(coldListing);
    expect(readFileSync(join(fresh, "out.txt"), "utf8")).toContain("built");
  });

  it.runIf(unix)("runs a step for real when its restored link points somewhere else", async () => {
    const dir = recipe({ install: INSTALL, build: BUILD });
    const run = () => trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), traceReads: reads, log: () => {} });
    await run();
    rmSync(join(dir, "deps/bin/tool"));
    symlinkSync("../elsewhere.sh", join(dir, "deps/bin/tool"));
    // The archive puts the link back as it was, so the check after restore passes.
    const again = await run();
    expect(readlinkSync(join(dir, "deps/bin/tool"))).toBe("../tool.sh");
    expect(again.steps.find((s) => s.step === "build")?.ok).toBe(true);
  });

  it.runIf(unix)("heals in the same trial: a restored install whose links vanish runs again, and build passes", async () => {
    const dir = recipe({ install: INSTALL, build: BUILD });
    const run = (beforeStep?: (s: string, w: string) => void) => trialSandbox({
      manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), traceReads: reads, log: () => {},
      ...(beforeStep === undefined ? {} : { beforeStep }),
    });
    await run();
    let removed = false;
    // A restore that checked out but whose bin folder is gone before build runs, once.
    const healed = await run((step, workspace) => {
      if (step === "build" && !removed) {
        removed = true;
        rmSync(join(workspace, "deps/bin"), { recursive: true, force: true });
      }
    });
    expect(healed.healed).toEqual(["install"]);
    expect(healed.steps.find((s) => s.step === "install")?.restored).not.toBe(true);
    expect(healed.steps.find((s) => s.step === "build")?.ok).toBe(true);
  });

  it("never skips the seed when the recipe declares a service", () => {
    const base = JSON.parse(readFileSync(join(recipe({}), "candidate.json"), "utf8"));
    expect(seedIsCacheable(base)).toBe(true);
    expect(seedIsCacheable({ ...base, services: [{ name: "db", image: "postgres:16", port: 5432, why: "w" }] })).toBe(false);
  });
});

describe("the cache can never change a trial's outcome", () => {
  /**
   * Run the same recipe with the cache damaged by `damage`, and with no cache, and compare.
   *
   * damage: what to break in the cache folder after a first trial.
   */
  async function compare(damage: (cacheDir: string) => void): Promise<void> {
    const dir = recipe({ install: INSTALL, build: BUILD, test: "test -f out.txt" });
    const run = (cache: boolean) => trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), traceReads: reads, cache, log: () => {} });
    await run(true);
    rmSync(join(dir, "deps"), { recursive: true, force: true });
    rmSync(join(dir, "out.txt"), { force: true });
    damage(join(dir, COMMAND_CACHE_DIR));
    const damaged = await run(true);
    rmSync(join(dir, "deps"), { recursive: true, force: true });
    rmSync(join(dir, "out.txt"), { force: true });
    const none = await run(false);
    expect(damaged.reached).toBe(none.reached);
    expect(damaged.steps.map((s) => [s.step, s.ok])).toEqual(none.steps.map((s) => [s.step, s.ok]));
  }

  it.runIf(unix)("with a corrupt archive", async () => {
    await compare((cache) => writeFileSync(join(cache, "install.tar"), "not a tar file"));
  });

  it.runIf(unix)("with a record that lost a step's entry list", async () => {
    await compare((cache) => {
      const record = JSON.parse(readFileSync(join(cache, "record.json"), "utf8"));
      delete record.steps.install.entries;
      writeFileSync(join(cache, "record.json"), JSON.stringify(record));
    });
  });

  it.runIf(unix && process.getuid?.() !== 0)("with a read-only cache folder", async () => {
    await compare((cache) => {
      rmSync(join(cache, "install.tar"), { force: true });
      chmodSync(cache, 0o500);
    });
  });
});

describe("with no tracer nothing is skipped", () => {
  it.runIf(unix)("runs every step again on a second trial and records nothing to skip", async () => {
    process.env["BSF_TRACER"] = "off";
    const dir = recipe({ install: INSTALL, build: BUILD });
    const run = () => trialSandbox({ manifestPath: join(dir, "candidate.json"), workspace: dir, out: join(dir, "trial.json"), log: () => {} });
    await run();
    const second = await run();
    expect(second.steps.some((s) => s.restored === true)).toBe(false);
    expect(existsSync(join(dir, COMMAND_CACHE_DIR, "record.json"))).toBe(false);
  });
});

describe("effects outside the workspace", () => {
  it("archives a home-folder file a later step read, and marks a step with a system-folder effect not cacheable", () => {
    const dir = mkdtempSync(join(tmpdir(), "bsf-outside-"));
    const home = mkdtempSync(join(tmpdir(), "bsf-fakehome-"));
    writeFileSync(join(home, "site.py"), "x");
    const cache = loadCommandCache(dir);
    cache.steps.install = {
      command: "pip install --user .", reads: [], readHash: hashFiles(dir, []), writes: [], entries: [], removed: [],
      writeHash: hashFiles(dir, []), outsideWrites: [join(home, "site.py"), "/usr/lib/thing.so"],
    };
    const notes = carryOutsideReads(dir, cache, [join(home, "site.py")], home, "build");
    expect(notes[0]).toMatch(/archived 1 file/);
    expect(cache.steps.install?.outside).toEqual([join(home, "site.py")]);
    const system = carryOutsideReads(dir, cache, ["/usr/lib/thing.so"], home, "build");
    expect(system[0]).toMatch(/not cacheable/);
    expect(cache.steps.install?.notCacheable).toMatch(/\/usr\/lib\/thing\.so/);
  });
});

describe("a traced command that leaves a server running", () => {
  // csharp-api in the corpus: dotnet build and test leave MSBuild and compiler
  // servers idling, and a tracer that waited for every process it followed
  // waited them out, near the step's 30-minute limit, three times over.
  it.runIf(unix && hasTracer())("returns when the command exits, with its status and its reads, and ends the server it left", () => {
    const ws = mkdtempSync(join(tmpdir(), "bsf-linger-"));
    writeFileSync(join(ws, "input.txt"), "x");
    const marker = join(ws, "server-still-ran");
    const started = Date.now();
    const out = runObserved(ws, `cat input.txt; (sleep 4; touch ${marker}) >/dev/null 2>&1 < /dev/null & exit 3`, process.env, 60_000, true);
    expect(Date.now() - started).toBeLessThan(3_500);
    expect(out.status).toBe(3);
    expect(out.traced).toBe(true);
    expect(out.reads).toContain("input.txt");
    // A detached server would keep the seccomp filter and fail every file call, so it is ended.
    spawnSync("sleep", ["5"]);
    expect(existsSync(marker)).toBe(false);
  }, 20_000);
});

describe("the cache folder in git", () => {
  // Run C: the setup pull-request step committed .factory with a 558 MB install.tar in it,
  // and GitHub refused the push. Nothing under the cache may ever be staged.
  it("is never staged by git add -A, whatever the repo ignores", () => {
    const ws = mkdtempSync(join(tmpdir(), "bsf-cache-git-"));
    spawnSync("git", ["init", "-q"], { cwd: ws });
    writeFileSync(join(ws, "app.txt"), "x");
    saveCommandCache(ws, loadCommandCache(ws));
    writeFileSync(join(ws, COMMAND_CACHE_DIR, "install.tar"), "big");
    spawnSync("git", ["add", "-A"], { cwd: ws });
    const staged = spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: ws, encoding: "utf8" }).stdout.split(/\s+/).filter(Boolean);
    expect(staged).toEqual(["app.txt"]);
  });
});
