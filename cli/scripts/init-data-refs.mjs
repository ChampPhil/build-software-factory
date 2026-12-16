#!/usr/bin/env node
/**
 * Creates the factory's hidden data and media refs (`refs/factory/data` and
 * `refs/factory/media`) via GitHub's Git Data API.
 *
 * They live outside `refs/heads/` on purpose: pushing to a non-branch ref
 * never fires `push` CI workflows and keeps factory records out of branch lists.
 *
 * Writes an initial valid `state/1` `state.json` so the Dashboard loads cleanly
 * on first visit without waiting for the first run.
 *
 * Usage:
 *   npx build-software-factory init-data-refs [--repo owner/name]
 *       [--data-repo owner/name] [--dry-run]
 */
import { execFileSync } from "node:child_process";

function parseArgs(argv) {
  const args = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") args.repo = argv[++i];
    else if (a === "--data-repo") args.dataRepo = argv[++i];
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else die(`unknown argument ${a}`, 2);
  }
  return args;
}

function die(msg, code = 1) {
  process.stderr.write(`init-data-refs: ${msg}\n`);
  process.exit(code);
}

function run(cmd, cmdArgs, opts = {}) {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
  } catch (err) {
    if (opts.allowFail === true) return null;
    const detail = (err.stderr ?? err.message ?? "").toString().trim();
    die(`\`${cmd} ${cmdArgs.join(" ")}\` failed:\n${detail}`);
  }
}

const DATA_REF = "refs/factory/data";
const MEDIA_REF = "refs/factory/media";

function emptyState(now) {
  return {
    schema: "state/1",
    updated_at: now,
    recent_chats: [],
    open_items: [],
    recent_runs: [],
    merge_queue: [],
    warm_chat: null,
    metrics: {
      runs_30d: 0,
      merged_30d: 0,
      merged_without_edits_30d: 0,
      total_cost_usd_30d: 0,
      avg_duration_sec_30d: 0,
    },
  };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write(`
Create the factory's hidden data and media refs with an initial state/1 record.

  --repo owner/name       The factory's repo (default: the origin remote)
  --data-repo owner/name  Store data in this private repo instead
  --dry-run               Print what would happen; change nothing
`);
  process.exit(0);
}

const originUrl = run("git", ["remote", "get-url", "origin"], { allowFail: true });
const detected = originUrl === null ? null : /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(originUrl);
const repo = args.repo ?? (detected === null ? null : `${detected[1]}/${detected[2]}`);
if (repo === null) die("could not work out the repo; pass --repo owner/name", 2);

const target = args.dataRepo ?? repo;
const now = new Date().toISOString();

if (args.dryRun) {
  process.stdout.write(`\nWould create in ${target}:\n`);
  process.stdout.write(`  ${DATA_REF}   with state.json (state/1)\n`);
  process.stdout.write(`  ${MEDIA_REF}  with README.md\n\n`);
  process.stdout.write("state.json:\n");
  process.stdout.write(`${JSON.stringify(emptyState(now), null, 2)}\n\n`);
  process.exit(0);
}

function ghJson(method, path, body) {
  const cmdArgs = ["api", "-X", method, path, "--input", "-"];
  try {
    const out = execFileSync("gh", cmdArgs, {
      encoding: "utf8",
      input: JSON.stringify(body),
      stdio: ["pipe", "pipe", "pipe"],
    });
    return JSON.parse(out);
  } catch (err) {
    const detail = (err.stderr ?? err.stdout ?? err.message ?? "").toString().trim();
    if (/403/.test(detail)) {
      die(`${method} ${path} was refused with 403.\n${detail}\n\nMake sure your GitHub token has write access to this repo's git data.`);
    }
    die(`${method} ${path} failed:\n${detail}`);
  }
}

function createBlob(targetRepo, content) {
  const res = ghJson("POST", `repos/${targetRepo}/git/blobs`, {
    content: Buffer.from(content, "utf8").toString("base64"),
    encoding: "base64",
  });
  return res.sha;
}

function createRef(targetRepo, ref, files, message) {
  const tree = Object.entries(files).map(([path, content]) => ({
    path,
    mode: "100644",
    type: "blob",
    sha: createBlob(targetRepo, content),
  }));
  const treeRes = ghJson("POST", `repos/${targetRepo}/git/trees`, { tree });
  const commit = ghJson("POST", `repos/${targetRepo}/git/commits`, {
    message,
    tree: treeRes.sha,
    parents: [],
  });
  ghJson("POST", `repos/${targetRepo}/git/refs`, { ref, sha: commit.sha });
  return commit.sha;
}

const existing = run("gh", ["api", `repos/${target}/git/${DATA_REF}`], { allowFail: true });
if (existing !== null) {
  process.stdout.write(`${DATA_REF} already exists in ${target}; leaving it alone.\n`);
} else {
  const dataSha = createRef(
    target,
    DATA_REF,
    {
      "state.json": `${JSON.stringify(emptyState(now), null, 2)}\n`,
      "chats/.gitkeep": "",
      "runs/.gitkeep": "",
      "work-items/.gitkeep": "",
      "README.md": [
        "# factory-data",
        "",
        "The factory's own records: atomic state.json, chat threads, run files,",
        "and work items. Written by the factory, not by hand.",
        "",
        "This ref sits outside `refs/heads/` on purpose so writing records never",
        "triggers CI workflows or clutters branch listings.",
        "",
      ].join("\n"),
    },
    "factory: initialize data ref (state/1)",
  );
  process.stdout.write(`Created ${DATA_REF} in ${target} (${dataSha.slice(0, 7)})\n`);
}

const mediaExists = run("gh", ["api", `repos/${target}/git/${MEDIA_REF}`], { allowFail: true });
if (mediaExists !== null) {
  process.stdout.write(`${MEDIA_REF} already exists in ${target}; leaving it alone.\n`);
} else {
  const mediaSha = createRef(
    target,
    MEDIA_REF,
    {
      "README.md": [
        "# factory-media",
        "",
        "Verification artifacts (screenshots, diagrams, clips) captured by the",
        "factory so reviewers can inspect them after workflow logs expire.",
        "",
      ].join("\n"),
    },
    "factory: initialize media ref",
  );
  process.stdout.write(`Created ${MEDIA_REF} in ${target} (${mediaSha.slice(0, 7)})\n`);
}
