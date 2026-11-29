#!/usr/bin/env node
/**
 * The one screen, on the person's machine, before any setup cloud job.
 *
 * Purpose:
 *     Find every configuration name the code reads, compare it with the
 *     local env files, and save those files as the GitHub secret
 *     FACTORY_SANDBOX_ENV. It never prints a value. A name that is not in
 *     the files is printed as a name, with the file and line it came from.
 *
 * Key terms:
 *     - Development: every local value is for development. The screen marks
 *       nothing to fake and does not ask. A name that is still missing
 *       blocks the cloud job.
 *     - Use it: the value is already in a local env file, and the whole
 *       file is saved into the secret.
 *     - Ignore this key: the name is not an app setting. That choice is
 *       remembered by `bsf env apply`, not by this script's printout.
 *
 * Non-obvious behavior:
 *     - Example files are not uploaded. They are names the scan reads.
 *       A value lives only in .env, .env.local, .env.development, or
 *       .env.development.local.
 *     - The secret is written from a pipe. The value is not a command
 *       argument, so it does not show up in the process list.
 *     - Prints "Scanning the repo for settings…" on stderr before any
 *       work, so a first-run unpack is not a blank wait.
 *     - A second overlapping copy for the same checkout exits 3 without
 *       scanning. Local env files are still found even when gitignores
 *       them; the code scan is what honors `.gitignore`.
 *
 *     node env-screen.mjs --development --repo owner/name
 *
 * Exits 0 when every name is covered. Exits 2 when names are still waiting.
 * Exits 1 when the secret could not be saved. Exits 3 when another copy
 * is already running for this checkout.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnvBlob } from "./env-blob.mjs";

const SKIP_DIR = new Set(["node_modules", ".git", "dist", "build", "out", "vendor", "target", ".next", ".factory", "coverage", "__pycache__", ".venv", "venv"]);
const ENV_NAMES = new Set([".env", ".env.local", ".env.development", ".env.development.local"]);

/**
 * The runner next to this skill. Windows uses the cmd launcher.
 *
 * Returns the path of the bsf program.
 */
function runnerPath() {
  const here = dirname(fileURLToPath(import.meta.url));
  const name = process.platform === "win32" ? "bsf.cmd" : "bsf";
  return join(here, "..", "runner", name);
}

/**
 * Env files the app loads for local development, shallowest first.
 *
 * root: the checkout. A dependency directory is not walked.
 * Returns the file paths. Example files are not included.
 */
function envFiles(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const name = ent.name;
      if (SKIP_DIR.has(name) || name.startsWith(".")) {
        if (!ENV_NAMES.has(name)) continue;
      }
      const path = join(dir, name);
      if (ent.isDirectory()) {
        if (!SKIP_DIR.has(name) && !name.startsWith(".")) walk(path, depth + 1);
        continue;
      }
      if (ENV_NAMES.has(name) && ent.isFile()) found.push(path);
    }
  };
  walk(root, 0);
  return found.sort();
}

/**
 * Path of the per-checkout lock that stops a second overlapping screen.
 *
 * root: the checkout.
 */
function lockPathFor(root) {
  const id = createHash("sha1").update(root).digest("hex").slice(0, 16);
  return join(tmpdir(), `bsf-env-screen-${id}.lock`);
}

/**
 * True when that process id is still alive on this machine.
 *
 * pid: the id written into the lock file.
 */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Take a per-checkout lock so a second overlapping screen exits instead of
 * scanning again. Returns the lock path when this process owns it, or null
 * when another live screen is already running.
 *
 * root: the checkout.
 */
function takeScreenLock(root) {
  const path = lockPathFor(root);
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
    return path;
  } catch {
    let existing = "";
    try {
      existing = readFileSync(path, "utf8").trim();
    } catch {
      return path;
    }
    const pid = Number(existing);
    if (pidAlive(pid) && pid !== process.pid) return null;
    try {
      writeFileSync(path, String(process.pid));
      return path;
    } catch {
      return null;
    }
  }
}

/**
 * The names in one env file. The values are dropped.
 *
 * text: the file. A line that is not KEY=value is skipped.
 * Returns the names.
 */
function keysOf(text) {
  const keys = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    keys.push(trimmed.slice(0, eq).trim());
  }
  return keys;
}

/**
 * Run bsf and keep its text. The text is names, not values.
 *
 * args: the bsf arguments.
 * Returns the status and the text it wrote.
 */
function bsf(args) {
  const run = spawnSync(runnerPath(), args, {
    encoding: "utf8",
    // Windows only runs the .cmd launcher through a shell. The arguments stay
    // a list, and the output is names, never values.
    shell: process.platform === "win32",
  });
  return { status: run.status ?? 1, out: `${run.stdout ?? ""}${run.stderr ?? ""}` };
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: node env-screen.mjs --development --repo owner/name\nSaves the local env files as FACTORY_SANDBOX_ENV. Prints names only.");
  process.exit(0);
}
const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const development = argv.includes("--development");
const root = at("--root") ?? process.cwd();
let repo = at("--repo");
if (repo === undefined) {
  const viewed = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { encoding: "utf8" });
  repo = (viewed.stdout ?? "").trim();
}

console.error("Scanning the repo for settings…");
const lock = takeScreenLock(root);
if (lock === null) {
  console.error("A settings scan is already running for this checkout. This copy is stopping.");
  process.exit(3);
}

let exitCode = 2;
try {
  const files = envFiles(root);
  const dir = mkdtempSync(join(tmpdir(), "bsf-env-"));
  const namesFile = join(dir, "names.txt");
  const keyLines = [];
  for (const file of files) {
    for (const key of keysOf(readFileSync(file, "utf8"))) {
      if (!keyLines.includes(key)) keyLines.push(key);
    }
  }
  writeFileSync(namesFile, `${keyLines.join("\n")}\n`);

  const scan = bsf(["env", "scan", "--root", root, "--names-file", namesFile]);
  if (scan.status === 0 || development) {
    // Only the setting lines are saved. GitHub hides every line of a secret in
    // every later log and job output, so comment lines would hide every `#`.
    const merged = cleanEnvBlob(files.map((file) => readFileSync(file, "utf8")));
    if (repo !== undefined && repo !== "" && files.length > 0) {
      const set = spawnSync("gh", ["secret", "set", "FACTORY_SANDBOX_ENV", "--repo", repo], {
        input: merged,
        encoding: "utf8",
      });
      if (set.status !== 0) {
        rmSync(dir, { recursive: true, force: true });
        console.error("The development environment could not be saved on GitHub.");
        exitCode = 1;
        process.exitCode = 1;
        throw new Error("secret-save");
      }
    }
  }
  rmSync(dir, { recursive: true, force: true });

  if (scan.status === 0) {
    console.log("Every setting the code reads is in the development environment.");
    exitCode = 0;
  } else {
    console.log("These settings have no decision yet. A value is not shown.");
    for (const line of scan.out.split(/\r?\n/)) {
      if (line.trim() !== "") console.log(line);
    }
    exitCode = 2;
  }
} catch (err) {
  if (exitCode !== 1) throw err;
} finally {
  try {
    unlinkSync(lock);
  } catch {
    // already gone
  }
}
process.exit(exitCode);
