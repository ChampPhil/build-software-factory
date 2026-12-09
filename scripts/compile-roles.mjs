#!/usr/bin/env node
/**
 * compile-roles.mjs — compile the role templates into templates/compiled, as CI does.
 *
 *   node scripts/compile-roles.mjs           Compile and write the lock files.
 *   node scripts/compile-roles.mjs --check   Compile and exit 1 if a committed lock differs.
 *
 * CI (`.github/workflows/ghaw-compile.yml`) compiles in a scratch repository,
 * because `gh aw compile` works on `.github/workflows` of the repository it
 * runs in. This does the same locally, so a change to a role's settings
 * block can be compiled before it is pushed instead of being fetched from a
 * CI artifact afterwards.
 *
 * Line endings: the scratch repository is created with `core.autocrlf=false`
 * and the sources are copied byte for byte, so a Windows checkout produces the
 * same LF lock files Linux does. A CRLF source is converted to LF first, the
 * form the repository stores (`.gitattributes`), so the hashes in the locks
 * match what a fresh clone computes.
 *
 * Needs the gh-aw extension at the version CI pins (`gh extension install
 * github/gh-aw --pin vX`). It refuses to run with another version, because
 * lock files from another compiler are not the ones CI will accept.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");

/** The gh-aw version CI pins, read from the compile workflow so there is one place to change it. */
function pinnedVersion() {
  const wf = readFileSync(join(repo, ".github", "workflows", "ghaw-compile.yml"), "utf8");
  const m = /gh extension install github\/gh-aw --pin (v[\d.]+)/.exec(wf);
  if (m === null) throw new Error("could not find the pinned gh-aw version in ghaw-compile.yml");
  return m[1];
}

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const want = pinnedVersion();
const have = /v[\d.]+/.exec(run("gh", ["aw", "version"], repo))?.[0];
if (have !== want) {
  process.stderr.write(`gh-aw ${have ?? "is not installed"}; CI compiles with ${want}. Run: gh extension install github/gh-aw --pin ${want} --force\n`);
  process.exit(2);
}

const scratch = mkdtempSync(join(tmpdir(), "bsf-compile-"));
try {
  const wfDir = join(scratch, ".github", "workflows");
  mkdirSync(wfDir, { recursive: true });
  const sources = join(repo, "templates", "workflows");
  // The prompts the role workflows import when a run starts.
  const bsfDir = join(scratch, ".github", "bsf");
  mkdirSync(bsfDir, { recursive: true });
  for (const f of readdirSync(join(repo, "templates", "bsf")).filter((n) => n.endsWith(".md"))) {
    writeFileSync(join(bsfDir, f), readFileSync(join(repo, "templates", "bsf", f), "utf8").replace(/\r\n/g, "\n"));
  }
  for (const f of readdirSync(sources).filter((n) => n.endsWith(".md"))) {
    writeFileSync(join(wfDir, f), readFileSync(join(sources, f), "utf8").replace(/\r\n/g, "\n"));
  }
  run("git", ["init", "-q"], scratch);
  run("git", ["config", "core.autocrlf", "false"], scratch);
  run("git", ["config", "user.email", "ci@example.com"], scratch);
  run("git", ["config", "user.name", "ci"], scratch);
  run("git", ["add", "-A"], scratch);
  run("git", ["commit", "-qm", "scratch"], scratch);
  run("gh", ["aw", "compile", "--strict", "--approve"], scratch);

  const out = join(repo, "templates", "compiled");
  let stale = 0;
  for (const f of readdirSync(wfDir).filter((n) => n.endsWith(".lock.yml"))) {
    const fresh = readFileSync(join(wfDir, f), "utf8");
    let committed = "";
    try {
      committed = readFileSync(join(out, f), "utf8");
    } catch {
      // a new role
    }
    if (fresh === committed) continue;
    stale++;
    if (check) process.stdout.write(`stale: templates/compiled/${f}\n`);
    else {
      copyFileSync(join(wfDir, f), join(out, f));
      process.stdout.write(`wrote templates/compiled/${f}\n`);
    }
  }
  // gh-aw pins the actions it resolves in .github/aw/actions-lock.json. The
  // installer ships this copy beside the locks, so a repository's own
  // recompile resolves the same SHAs instead of re-resolving them (or an agent
  // deleting the file it found lying untracked, as a leftover).
  const keptLock = join(repo, "templates", "aw", "actions-lock.json");
  let keptText = "";
  try {
    keptText = readFileSync(keptLock, "utf8");
  } catch {
    // not kept yet
  }
  const freshLock = readFileSync(join(scratch, ".github", "aw", "actions-lock.json"), "utf8");
  if (freshLock !== keptText) {
    stale++;
    if (check) process.stdout.write("stale: templates/aw/actions-lock.json\n");
    else {
      mkdirSync(dirname(keptLock), { recursive: true });
      writeFileSync(keptLock, freshLock);
      process.stdout.write("wrote templates/aw/actions-lock.json\n");
    }
  }
  if (stale === 0) process.stdout.write("every lock file is what the compiler produces\n");
  else if (!check) process.stdout.write("Then run: npm run bundle:skill (the skill carries a copy).\n");
  process.exit(check && stale > 0 ? 1 : 0);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
