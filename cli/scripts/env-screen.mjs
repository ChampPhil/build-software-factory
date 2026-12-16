#!/usr/bin/env node
/**
 * Safe local .env screening and FACTORY_SANDBOX_ENV upload.
 *
 * Inspects local .env files and repository env references WITHOUT EVER
 * printing any secret value. Flags suspicious production/live key patterns
 * (e.g. sk_live_, pk_live_, rk_live_, AKIA) and blocks upload of flagged keys
 * unless explicitly excluded.
 *
 * Usage:
 *   npx build-software-factory env-screen [--list-only] [--upload]
 *       [--exclude K1,K2] [--repo owner/name] [--root dir]
 *
 * Exit codes:
 *   0 — Screened cleanly (and uploaded if --upload was passed)
 *   2 — Flagged likely live/production keys (refused to upload until excluded)
 *   1 — Upload or runtime error
 *   3 — Another env-screen process is already running for this checkout
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { cleanEnvBlob } from "./env-blob.mjs";

const SKIP_DIR = new Set([
  "node_modules", ".git", "dist", "build", "out", "vendor", "target",
  ".next", ".nuxt", ".factory", "coverage", "__pycache__", ".venv", "venv",
]);
const ENV_NAMES = new Set([".env", ".env.local", ".env.development", ".env.development.local", ".env.test"]);
const EXAMPLE_NAMES = new Set([".env.example", ".env.sample", ".env.template"]);

const LIVE_VALUE_PATTERNS = [
  { label: "Stripe live key", re: /\b(?:sk|pk|rk)_live_[A-Za-z0-9]+/ },
  { label: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "GitHub PAT", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { label: "Anthropic live key", re: /\bsk-ant-(?:api|oat)[A-Za-z0-9_-]{20,}\b/ },
];

const LIVE_NAME_HINT = /(?:^|_)(?:PROD|PRODUCTION|LIVE)(?:_|$)/i;

function walkEnvFiles(root) {
  const localFiles = [];
  const exampleFiles = [];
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
      if (ent.isDirectory()) {
        if (!SKIP_DIR.has(name) && !name.startsWith(".")) walk(join(dir, name), depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      if (ENV_NAMES.has(name)) localFiles.push(join(dir, name));
      else if (EXAMPLE_NAMES.has(name)) exampleFiles.push(join(dir, name));
    }
  };
  walk(root, 0);
  return { localFiles: localFiles.sort(), exampleFiles: exampleFiles.sort() };
}

function parseEntries(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(trimmed);
    if (match) out.push({ key: match[1], value: match[2].trim() });
  }
  return out;
}

function groupKeyNames(keys) {
  const groups = new Map();
  for (const key of keys) {
    const prefix = key.includes("_") ? key.split("_")[0] : "OTHER";
    if (!groups.has(prefix)) groups.set(prefix, []);
    groups.get(prefix).push(key);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function lockPathFor(root) {
  const id = createHash("sha1").update(resolve(root)).digest("hex").slice(0, 16);
  return join(tmpdir(), `bsf-env-screen-${id}.lock`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function takeScreenLock(root) {
  const path = lockPathFor(root);
  try {
    writeFileSync(path, String(process.pid), { flag: "wx" });
    return path;
  } catch {
    try {
      const pid = Number(readFileSync(path, "utf8").trim());
      if (pidAlive(pid)) return null;
      writeFileSync(path, String(process.pid));
      return path;
    } catch {
      return path;
    }
  }
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  process.stdout.write(
    "usage: npx build-software-factory env-screen [--list-only] [--upload] [--exclude K1,K2] [--repo owner/name] [--root dir]\n" +
      "Inspects local .env files and .env.example files without printing any secret value.\n" +
      "Flags likely production/live keys and optionally uploads non-excluded keys as FACTORY_SANDBOX_ENV.\n",
  );
  process.exit(0);
}

const at = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const upload = argv.includes("--upload") || argv.includes("--development");
const listOnly = argv.includes("--list-only") || !upload;
const excludeArg = at("--exclude") ?? "";
const root = resolve(at("--root") ?? process.cwd());
let repo = at("--repo");
if (repo === undefined && !listOnly) {
  const viewed = spawnSync("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], {
    cwd: root,
    encoding: "utf8",
  });
  repo = (viewed.stdout ?? "").trim();
}

process.stderr.write("Scanning the repo for local env settings (values are never printed)...\n");
const lock = takeScreenLock(root);
if (lock === null) {
  process.stderr.write("A settings scan is already running for this checkout.\n");
  process.exit(3);
}

let exitCode = 0;
try {
  const excluded = new Set(excludeArg.split(",").map((s) => s.trim()).filter(Boolean));
  const { localFiles, exampleFiles } = walkEnvFiles(root);
  const localKeys = new Set();
  const flagged = [];

  for (const file of localFiles) {
    const rel = relative(root, file) || file;
    for (const { key, value } of parseEntries(readFileSync(file, "utf8"))) {
      if (excluded.has(key)) continue;
      localKeys.add(key);
      if (LIVE_NAME_HINT.test(key)) {
        flagged.push({ key, file: rel, reason: "variable name suggests production/live" });
        continue;
      }
      for (const pat of LIVE_VALUE_PATTERNS) {
        if (pat.re.test(value)) {
          flagged.push({ key, file: rel, reason: pat.label });
          break;
        }
      }
    }
  }

  const exampleKeys = new Set();
  for (const file of exampleFiles) {
    for (const { key } of parseEntries(readFileSync(file, "utf8"))) {
      exampleKeys.add(key);
    }
  }
  const missingFromLocal = [...exampleKeys].filter((k) => !localKeys.has(k) && !excluded.has(k)).sort();
  const sortedLocal = [...localKeys].sort();

  if (sortedLocal.length > 0) {
    process.stdout.write(`Found ${sortedLocal.length} local variable name(s) across ${localFiles.length} file(s) (names only, grouped):\n`);
    for (const [group, names] of groupKeyNames(sortedLocal)) {
      process.stdout.write(`  [${group}] ${names.join(", ")}\n`);
    }
  } else {
    process.stdout.write("No local .env variable names were found.\n");
  }

  if (excluded.size > 0) {
    process.stdout.write(`Excluded: ${[...excluded].sort().join(", ")}\n`);
  }

  if (missingFromLocal.length > 0) {
    process.stdout.write(`In .env.example but not set locally: ${missingFromLocal.join(", ")}\n`);
  }

  if (flagged.length > 0) {
    process.stderr.write("\nRefusing to treat flagged keys as safe test values (values are never shown):\n");
    for (const item of flagged) {
      process.stderr.write(`  - ${item.key} (${item.file}): ${item.reason}\n`);
    }
    process.stderr.write("Re-run with --exclude KEY1,KEY2 to omit live/production keys before uploading.\n");
    exitCode = 2;
  } else if (!listOnly && sortedLocal.length > 0) {
    if (!repo) {
      process.stderr.write("Could not determine repository; pass --repo owner/name.\n");
      exitCode = 1;
    } else {
      const merged = cleanEnvBlob(
        localFiles.map((file) => readFileSync(file, "utf8")),
        excluded,
      );
      if (merged !== "") {
        const set = spawnSync("gh", ["secret", "set", "FACTORY_SANDBOX_ENV", "--repo", repo], {
          input: merged,
          encoding: "utf8",
        });
        if (set.status !== 0) {
          process.stderr.write("Could not save FACTORY_SANDBOX_ENV on GitHub.\n");
          exitCode = 1;
        } else {
          process.stdout.write(`Saved ${sortedLocal.length} test-only variable(s) into FACTORY_SANDBOX_ENV on ${repo}.\n`);
        }
      }
    }
  }
} finally {
  try {
    unlinkSync(lock);
  } catch {
    // already gone
  }
}

process.exit(exitCode);
