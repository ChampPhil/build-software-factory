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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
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
 * text: the file. Leading `export ` is stripped, and continuation lines inside
 *   multi-line quoted values are skipped so private keys do not pollute names.
 * Returns the names.
 */
function keysOf(text) {
  const keys = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(trimmed);
    if (match === null) continue;
    keys.push(match[1]);
    const val = match[2].trimStart();
    if ((val.startsWith('"') || val.startsWith("'")) && val.indexOf(val[0], 1) === -1) {
      const q = val[0];
      while (i + 1 < lines.length) {
        i += 1;
        if (lines[i].indexOf(q) !== -1) break;
      }
    }
  }
  return keys;
}

/**
 * Group variable names by their leading service/domain prefix (names only, never values).
 *
 * names: sorted or discovered environment variable names.
 * Returns a map from group label to sorted variable names in that group.
 */
function groupKeyNames(names) {
  const groups = new Map();
  for (const name of [...names].sort()) {
    const clean = name.replace(/^(NEXT_PUBLIC|VITE|REACT_APP|NUXT_PUBLIC|PUBLIC)_/, "");
    const prefix = clean.includes("_") ? clean.split("_")[0] : "APP";
    const list = groups.get(prefix) ?? [];
    list.push(name);
    groups.set(prefix, list);
  }
  return groups;
}

/**
 * Load keys marked `fake` or `ignore` from `.factory/env-decisions.json` when present.
 *
 * root: repository checkout root.
 * Returns a Set of variable names that must not be uploaded to FACTORY_SANDBOX_ENV.
 */
function decisionExcludes(root) {
  const path = join(root, ".factory", "env-decisions.json");
  if (!existsSync(path)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const out = new Set();
    for (const k of Array.isArray(parsed.fake) ? parsed.fake : []) out.add(String(k));
    for (const k of Array.isArray(parsed.ignore) ? parsed.ignore : []) out.add(String(k));
    return out;
  } catch {
    return new Set();
  }
}

/**
 * Quote one argument for Windows `cmd.exe /d /s /c`.
 *
 * arg: raw argument string.
 * Returns safely double-quoted argument string.
 */
function winQuote(arg) {
  return `"${String(arg).replace(/"/g, '""')}"`;
}

/**
 * Run bsf and keep its text. The text is names, not values.
 *
 * args: the bsf arguments.
 * Returns the status and the text it wrote.
 */
function bsf(args) {
  const runner = runnerPath();
  const run =
    process.platform === "win32"
      ? spawnSync("cmd.exe", ["/d", "/s", "/c", `"${[winQuote(runner), ...args.map(winQuote)].join(" ")}"`], {
          encoding: "utf8",
          windowsVerbatimArguments: true,
        })
      : spawnSync(runner, args, { encoding: "utf8" });
  return { status: run.status ?? 1, out: `${run.stdout ?? ""}${run.stderr ?? ""}` };
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(
    "usage: node env-screen.mjs [--development] [--list-only] [--exclude K1,K2] [--repo owner/name] [--root dir]\n" +
      "Prints grouped local env key names (never values) and missing code keys. Without --list-only, saves non-excluded keys as FACTORY_SANDBOX_ENV.",
  );
  process.exit(0);
}
const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const development = argv.includes("--development");
const listOnly = argv.includes("--list-only");
const excludeArg = at("--exclude") ?? "";
const root = at("--root") ?? process.cwd();
let repo = at("--repo");
if (repo === undefined && !listOnly) {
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
  const excluded = decisionExcludes(root);
  for (const raw of excludeArg.split(",").map((s) => s.trim()).filter(Boolean)) {
    excluded.add(raw);
  }
  const keyLines = [];
  for (const file of files) {
    for (const key of keysOf(readFileSync(file, "utf8"))) {
      if (!excluded.has(key) && !keyLines.includes(key)) keyLines.push(key);
    }
  }
  writeFileSync(namesFile, `${keyLines.join("\n")}\n`);

  const scan = bsf(["env", "scan", "--root", root, "--names-file", namesFile]);
  // `bsf env scan` exits 0 when every name has an answer and 1 when one is
  // waiting; 2 is the runner's own usage error. This script's exit 2 (names
  // waiting) is its own code, not the scan's.
  if (scan.status !== 0 && scan.status !== 1) {
    rmSync(dir, { recursive: true, force: true });
    console.error("bsf env scan failed unexpectedly:");
    if (scan.out.trim() !== "") console.error(scan.out.trim());
    exitCode = 1;
    process.exitCode = 1;
    throw new Error("scan-failed");
  }

  let uploaded = false;
  if (!listOnly && (scan.status === 0 || development)) {
    // Only the non-excluded setting lines are saved. GitHub hides every line of
    // a secret in every later log and job output, so comment lines would hide `#`.
    const merged = cleanEnvBlob(files.map((file) => readFileSync(file, "utf8")), excluded);
    if (repo !== undefined && repo !== "" && files.length > 0 && merged !== "") {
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
      uploaded = true;
    }
  }
  rmSync(dir, { recursive: true, force: true });

  // ALWAYS print grouped key names (names only, never values) on both exit 0 and exit 2
  // so the setup agent can present them to the user and verify none are production keys.
  if (keyLines.length > 0) {
    const header = uploaded
      ? `Saved ${keyLines.length} local variable name(s) into FACTORY_SANDBOX_ENV (names only, grouped):`
      : `Found ${keyLines.length} local variable name(s) (not uploaded yet; names only, grouped):`;
    console.log(header);
    for (const [group, names] of groupKeyNames(keyLines)) {
      console.log(`  [${group}] ${names.join(", ")}`);
    }
  } else {
    console.log("No local .env variable names were found to include in FACTORY_SANDBOX_ENV.");
  }
  if (excluded.size > 0) {
    console.log(`Excluded (fake/ignore): ${[...excluded].sort().join(", ")}`);
  }

  if (scan.status === 0) {
    console.log("Every setting the code reads is covered by the local env or existing decisions.");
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
