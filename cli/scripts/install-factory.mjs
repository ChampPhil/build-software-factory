#!/usr/bin/env node
// Copies the factory's files into a repository checkout.
//
//   node skill/scripts/install-factory.mjs --into PATH [--force] [--reset-config] [--dry-run] [--no-branch]
//
// Mechanical on purpose. Everything this copies is the factory's own
// machinery — the runner, the role and pipeline workflows, the definition
// templates — which is identical for every repo. What is specific to a repo
// (the context files, the sandbox, the guardrail baselines) is written by the
// setup agent after this runs, by reading the repo.
//
// The runner and the factory-* workflows are the factory's own, so they are
// replaced whole on every install, upgrades included. Anything else that
// already exists — the definition, the context, the guardrails — is the
// user's. It is kept unless --reset-config (on a first install, --force too).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, chmodSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skill = join(here, "..");
// The factory's own files travel inside the skill folder (skill/assets, written
// by scripts/bundle-skill.mjs). `npx skills add` copies only this folder onto a
// person's machine, so nothing here may read from outside it.
const assets = join(skill, "assets");

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Copy the factory's own files into a repository checkout.

  node skill/scripts/install-factory.mjs --into PATH [--force] [--reset-config] [--dry-run] [--no-branch]

On the repository's default branch, the install first creates and switches to
its own branch (factory/install, or factory/update when a factory is already
there), so nothing is ever written to the default branch. --no-branch writes to
the branch you are on. It uses plain git and works with any host.

The factory supports any coding harness via \`./.factory/bin/bsf connect\`
(Claude Code, OpenAI Codex, GitHub Copilot, Google Antigravity, or 16+
API-key providers via OpenCode).

The runner (.factory/bin), the 5 prompts (.factory/prompts) and the 4
factory-* workflows are the factory's own: they are replaced whole, and files
the new version no longer ships are removed. The definition and guardrails are
the user's once written: an upgrade keeps them even with --force, and replaces
them only with --reset-config. Repo-specific content —
the sandbox recipe and verification guide — is written afterwards by the setup
agent, by reading the repo.`);
  process.exit(0);
}
const into = arg("into");
const force = process.argv.includes("--force");
const resetConfig = process.argv.includes("--reset-config");
const dryRun = process.argv.includes("--dry-run");
const noBranch = process.argv.includes("--no-branch");
if (into === undefined) {
  console.error("usage: install-factory.mjs --into PATH [--force] [--reset-config] [--dry-run] [--no-branch]");
  process.exit(2);
}
if (!existsSync(join(into, ".git"))) {
  console.error(`${into} is not a git checkout`);
  process.exit(2);
}
// An upgrade: the factory is here already. Read before anything is written.
const isUpdate = existsSync(join(into, ".factory/definition/factory.yaml"));
const versionFile = join(into, ".factory/bin/VERSION");
if (!noBranch) {
  try {
    const b = branchStep(into, isUpdate, { dryRun });
    if (b.note !== null) console.log(b.note);
  } catch (e) {
    console.error(`could not leave the default branch (${e instanceof Error ? e.message : String(e)}). Make a branch yourself and run this again, or pass --no-branch.`);
    process.exit(1);
  }
}
const had = existsSync(versionFile) ? readFileSync(versionFile, "utf8").trim().split(/\s+/)[0] : undefined;

/**
 * Never write the factory's files onto the default branch. When the checkout
 * is on it, create `factory/install` (or `factory/update`) and switch there;
 * on any other branch, stay. Plain git, so any host works.
 */
function branchStep(root, update, opts = {}) {
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const tryGit = (...a) => {
    try { return git(...a); } catch { return ""; }
  };
  const current = tryGit("symbolic-ref", "--short", "-q", "HEAD");
  if (current === "") return { branch: null, created: false, note: "HEAD is detached, so the files are written where it is" };
  const fromOrigin = tryGit("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD").replace(/^origin\//, "");
  const names = new Set([fromOrigin, tryGit("config", "init.defaultBranch"), "main", "master"].filter((n) => n !== ""));
  if (!names.has(current)) return { branch: current, created: false, note: null };
  if (opts.dryRun) return { branch: current, created: false, note: `would create a branch: ${current} is the default branch` };
  const base = update ? "factory/update" : "factory/install";
  // A name is taken when a local branch has it or the remote does: a branch
  // left behind by an earlier, merged upgrade would make the push fail. A
  // shallow or single-branch clone has no copy of the remote's branches, so
  // ask the remote itself.
  const remote = new Set(
    tryGit("ls-remote", "--heads", "origin").split("\n").map((l) => l.split("refs/heads/")[1]).filter(Boolean),
  );
  const taken = (n) => remote.has(n) || tryGit("rev-parse", "--verify", "-q", `refs/heads/${n}`) !== "";
  let name = base;
  for (let n = 2; taken(name); n++) name = `${base}-${n}`;
  git("checkout", "-q", "-b", name);
  return { branch: name, created: true, note: `${current} is the default branch, so the install wrote to a new branch, ${name}` };
}

/** The same file whatever the checkout did to its line endings. */
const sameText = (a, b) => a.equals(b) || a.toString("latin1").replace(/\r\n/g, "\n") === b.toString("latin1").replace(/\r\n/g, "\n");
const unchanged = (target, data) => existsSync(target) && sameText(readFileSync(target), data);

/** [source, destination-in-repo]. Directories are copied file by file; later entries win. */
const PLAN = [
  [join(assets, "definition"), ".factory/definition"],
  [join(assets, "guardrails"), ".factory/guardrails"],
  [join(assets, "prompts"), ".factory/prompts"],
  [join(assets, "workflows"), ".github/workflows"],
];

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else out.push(p);
  }
  return out;
}

// The runner. The skill ships it as plain files in skill/runner (bsf.mjs,
// schema/, vendor/, two launchers and VERSION). A repository gets the same
// thing with bsf.mjs, schema/ and vendor/ packed into runner.tgz, because a
// linter or type checker that walks the repository would otherwise read the
// runner's JavaScript and fail the repository's own CI. Nothing reads inside
// an archive. The pack is only a container for the same plain files.
const runnerSrc = join(skill, "runner");
const RUNNER_LOOSE = ["bsf", "bsf.cmd", "VERSION"];
const RUNNER_DEST = ".factory/bin";

/**
 * The runner's files that go into the archive, as forward-slash paths relative
 * to `dir`, sorted as bytes (the order `LC_ALL=C sort` gives).
 *
 * dir: a runner directory holding bsf.mjs, schema/ and vendor/.
 */
function runnerTreeFiles(dir) {
  const walk = (rel) => {
    if (!statSync(join(dir, rel)).isDirectory()) return [rel];
    return readdirSync(join(dir, rel)).flatMap((name) => walk(`${rel}/${name}`));
  };
  return ["bsf.mjs", ...walk("schema")].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/**
 * The SHA-256 of the lines `<sha256 of file>  <path>` for the runner's files:
 * what `sha256sum` prints for them, so a shell can recompute it. It does not
 * depend on how the files were archived. runner/scripts/bundle.mjs computes
 * the same value for VERSION.
 *
 * dir: a runner directory holding bsf.mjs, schema/ and vendor/.
 * Returns the 64-character hex digest.
 */
function runnerTreeDigest(dir) {
  const lines = runnerTreeFiles(dir).map((rel) => `${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}  ${rel}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

/**
 * One tar header block (ustar) for a regular file.
 *
 * path: the file's path inside the archive, forward slashes. A path over 100
 *   characters is split at a slash into the prefix field.
 * size: the file's length in bytes.
 * Returns a 512-byte Buffer.
 */
function tarHeader(path, size) {
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const cut = path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/")).filter((p) => p !== path && Buffer.byteLength(p) <= 155 && Buffer.byteLength(path.slice(p.length + 1)) <= 100).pop();
    if (cut === undefined) throw new Error(`${path} is too long for a tar header`);
    prefix = cut;
    name = path.slice(cut.length + 1);
  }
  const h = Buffer.alloc(512);
  const put = (text, at, len) => h.write(text.slice(0, len), at, "latin1");
  const octal = (n, len) => `${n.toString(8).padStart(len - 1, "0")}\0`;
  put(name, 0, 100);
  put(octal(0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(size, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put("        ", 148, 8);
  put("0", 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return h;
}

/**
 * The runner's files packed as a gzipped tar: bsf.mjs, schema/ and vendor/ at
 * the top level, which is where the launchers expect them.
 *
 * It is written here, not left to the `tar` on the machine, because setup runs
 * on Windows as often as not and the tars there differ in flags and in how
 * they read `C:\`. It is deterministic for one gzip build: sorted names, fixed
 * time, owner and mode, and a fixed gzip header. Other builds of gzip may
 * compress to different bytes, so the archive is checked by its tree digest.
 *
 * dir: a runner directory holding bsf.mjs, schema/ and vendor/.
 * Returns the .tgz as a Buffer.
 */
function packRunner(dir) {
  const parts = [];
  for (const rel of runnerTreeFiles(dir)) {
    const data = readFileSync(join(dir, rel));
    parts.push(tarHeader(rel, data.length), data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(parts), { level: 9 });
  gz.fill(0, 4, 8);
  gz[9] = 3;
  return gz;
}
/**
 * What the factory owns, and so replaces on an upgrade: anything here that
 * the new version no longer ships is removed (in a shared folder, only what
 * an earlier release shipped), or an
 * upgrade would leave the old runner's JavaScript in the user's tree for
 * their tools to trip on. Everything else — the definition, the context
 * files, the guardrails — is the user's once written, and is never deleted.
 */
const OWNED = [
  { dir: ".factory/bin", match: () => true },
  { dir: ".factory/prompts", match: () => true },
  { dir: ".factory/rules", match: (name) => /\.ya?ml$/.test(name), shared: true },
  { dir: ".github/workflows", match: (name) => /^factory-.*\.(md|ya?ml)$/.test(name) },
  { dir: ".github/bsf", match: () => true },
  { dir: ".github/aw", match: () => true },
  { dir: ".github/ISSUE_TEMPLATE", match: (name) => /\.ya?ml$/.test(name), shared: true },
];

// Where this factory's releases come from (see below). skill/RUNNER_PIN holds
// "<owner/repo> <version>", written in the same commit as the release it names.
const pinFile = arg("pin-file") ?? join(skill, "RUNNER_PIN");
const pinText = existsSync(pinFile) ? readFileSync(pinFile, "utf8").trim() : "";
const pin = /^([\w.-]+\/[\w.-]+) (v\d+\.\d+\.\d+\S*)$/.exec(pinText);
if (pin === null) {
  console.error(`${pinFile} must hold "<owner/repo> <version>", the repository this factory's releases come from. Without it the factory cannot tell where its upgrades come from.`);
  process.exit(1);
}
// The release's list of what it installs, which the upgrade pull request is checked against.
const MANIFEST = "MANIFEST";

const shipped = new Set([...RUNNER_LOOSE, "runner.tgz", MANIFEST].map((f) => join(RUNNER_DEST, f)));
for (const [src, dest] of PLAN) {
  if (!existsSync(src)) continue;
  for (const file of files(src)) shipped.add(join(dest, relative(src, file)));
}

/**
 * Whether a destination path is factory machinery that every install replaces.
 *
 * into: the checkout the factory is being copied into.
 * target: one file about to be written.
 * Returns true for the runner, the shipped rules, and the factory workflows.
 * The comparison uses forward slashes. Joining with a hard-coded "/" misses
 * every owned file on Windows, and a second install then leaves the old
 * runner in place.
 */
function isOwnedTarget(into, target) {
  const rel = relative(into, target).split(sep).join("/");
  return OWNED.some(({ dir, match }) => {
    if (rel !== dir && !rel.startsWith(`${dir}/`)) return false;
    return match(rel.slice(dir.length + 1));
  });
}

// What the release installed here shipped, read before it is replaced.
const oldManifestFile = join(into, RUNNER_DEST, MANIFEST);
const oldManifest = existsSync(oldManifestFile) ? readFileSync(oldManifestFile, "utf8").replace(/\r\n/g, "\n") : null;
const shippedBefore = new Set(
  oldManifest !== null
    ? oldManifest.split("\n").map((l) => /^[0-9a-f]{64}  (.+)$/.exec(l)?.[1]).filter(Boolean)
    : [],
);

const removed = [];
for (const { dir, match, shared } of OWNED) {
  const abs = join(into, dir);
  if (!existsSync(abs)) continue;
  for (const file of files(abs)) {
    const rel = relative(into, file);
    if (!match(relative(abs, file)) || shipped.has(rel)) continue;
    if (shared && !shippedBefore.has(rel.split(sep).join("/"))) continue;
    removed.push(rel);
    if (!dryRun) rmSync(file);
  }
}

// Releases before 0.8 committed the setup pull request's body. An update removes
// it, only when it is the factory's own text.
const oldBody = join(into, ".factory/bootstrap-pr.md");
if (isUpdate && existsSync(oldBody) && readFileSync(oldBody, "utf8").startsWith("## The factory, installed but not running")) {
  removed.push(relative(into, oldBody));
  if (!dryRun) rmSync(oldBody);
}

/**
 * The repository's default branch, read from git and never guessed: the
 * factory's push workflows run on that branch alone, whatever it is called.
 * origin/HEAD when the clone recorded it, else what the remote says.
 */
function defaultBranchOf(root) {
  const tryGit = (...a) => {
    try { return execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; }
  };
  const local = tryGit("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD").replace(/^origin\//, "");
  if (local !== "") return local;
  if (tryGit("remote", "get-url", "origin") === "") {
    // Not on a host yet, so no default exists: use the branch git itself
    // gives a new repository, which is what it started on.
    return tryGit("config", "init.defaultBranch") || "master";
  }
  const remote = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(tryGit("ls-remote", "--symref", "origin", "HEAD"));
  return remote?.[1] ?? null;
}
/**
 * Keeps the owner's cron times. A workflow with cron times is replaced whole on an upgrade, which
 * would put the shipped times back over ones the owner (or the dashboard's settings) moved. The
 * times are matched by position, and only when they hold nothing but a time. This is the same rule
 * as renderShippedFile in shared/src/upgrade.ts, which the automatic upgrade and the policy check
 * use; a test keeps the two equal.
 */
const CRON_ANY = /^[ \t]*-[ \t]*cron:[ \t]*(.*?)[ \t\r]*$/gm;
const SAFE_CRON = /^[\d*/,\- ]{5,40}$/;
const cronSlots = (text) => [...text.matchAll(CRON_ANY)].map((m) => /^"([^"\n]*)"\s*(?:#.*)?$/.exec(m[1])?.[1] ?? null);
const cronsOf = (text) => cronSlots(text).filter((c) => c !== null);
function keepCrons(shippedText, currentText) {
  const shippedCrons = cronsOf(shippedText);
  if (shippedCrons.length === 0 || currentText === null) return shippedText;
  const kept = cronSlots(currentText);
  const swap = new Map();
  shippedCrons.forEach((def, i) => {
    const mine = kept[i];
    if (mine !== undefined && mine !== null && mine !== def && SAFE_CRON.test(mine)) swap.set(def, mine);
  });
  if (swap.size === 0) return shippedText;
  const any = [...swap.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return shippedText.replace(new RegExp(`(["'])(${any})\\1`, "g"), (_m, q, t) => `${q}${swap.get(t) ?? t}${q}`);
}
const BRANCH_MARK = "__DEFAULT_BRANCH__";
let defaultBranch;
/** A shipped file with the default branch filled in. Stops plainly when the branch cannot be read. */
function withBranch(data) {
  const text = data.toString("utf8");
  if (!text.includes(BRANCH_MARK)) return data;
  if (defaultBranch === undefined) defaultBranch = defaultBranchOf(into);
  if (defaultBranch === null) {
    console.error(
      "could not tell which branch is this repository's default: origin/HEAD is not set and the remote did not say. " +
        "The factory's workflows run on that branch only. Run: git remote set-head origin --auto, then install again.",
    );
    process.exit(1);
  }
  return Buffer.from(text.replaceAll(BRANCH_MARK, defaultBranch));
}
const written = [];
const kept = [];
let same = 0;
for (const [src, dest] of PLAN) {
  if (!existsSync(src)) {
    console.error(
      `missing ${relative(skill, src)} in the skill folder; the skill is incomplete. ` +
        `Reinstall it with: npx skills add ChampPhil/build-software-factory -g. ` +
        `(In a checkout of the factory's repository, run: npm run bundle:skill)`,
    );
    process.exit(1);
  }
  for (const file of files(src)) {
    const target = join(into, dest, relative(src, file));
    // Owned files always take the new version; on upgrade, user-owned files are protected even with --force unless --reset-config is passed.
    const owned = isOwnedTarget(into, target);
    const allowOverwriteUserFile = resetConfig || (force && !isUpdate);
    if (existsSync(target) && !allowOverwriteUserFile && !owned) {
      kept.push(relative(into, target));
      continue;
    }
    // Only a real difference is written, so an upgrade's diff is what changed.
    const raw = readFileSync(file);
    const [, runnerRepo] = pin;
    const withRepo = raw.toString("utf8").includes("__RUNNER_REPO__")
      ? Buffer.from(raw.toString("utf8").replaceAll("__RUNNER_REPO__", runnerRepo))
      : raw;
    const filled = withBranch(withRepo);
    const withCrons = owned && existsSync(target) ? Buffer.from(keepCrons(filled.toString("utf8"), readFileSync(target, "utf8"))) : filled;
    const data = withCrons.equals(filled) ? filled : withCrons;
    if (unchanged(target, data)) {
      same++;
      continue;
    }
    written.push(relative(into, target));
    if (dryRun) continue;
    mkdirSync(dirname(target), { recursive: true });
    if (data === raw) cpSync(file, target);
    else writeFileSync(target, data);
  }
}
// The runner goes in last of the copies, and always: it is the factory's own and
// is replaced whole. Before anything is packed, the files are checked against the
// digest VERSION records, so a skill folder that was edited or half-copied stops
// here instead of installing a runner that matches nothing.
if (!existsSync(join(runnerSrc, "bsf.mjs"))) {
  console.error(
    `missing runner/bsf.mjs in the skill folder; the skill is incomplete. ` +
      `Reinstall it with: npx skills add ChampPhil/build-software-factory -g. ` +
      `(In a checkout of the factory's repository, run: npm -w @bsf/runner run bundle)`,
  );
  process.exit(1);
}
const recorded = readFileSync(join(runnerSrc, "VERSION"), "utf8").trim().split(/\s+/)[1];
const digest = runnerTreeDigest(runnerSrc);
if (recorded === undefined || !digest.startsWith(recorded)) {
  console.error(
    `skill/runner does not match its VERSION (${recorded ?? "no digest"} recorded, ${digest.slice(0, 12)} found). ` +
      `Reinstall the skill with: npx skills add ChampPhil/build-software-factory -g`,
  );
  process.exit(1);
}
/** Writes one of the factory's own files when it differs. */
function put(rel, data) {
  const target = join(into, rel);
  if (unchanged(target, data)) {
    same++;
    return false;
  }
  written.push(join(rel));
  if (!dryRun) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  return true;
}
// The archive's bytes depend on the gzip that made them; VERSION names its contents.
const packed = join(into, RUNNER_DEST, "runner.tgz");
if (existsSync(packed) && unchanged(versionFile, readFileSync(join(runnerSrc, "VERSION")))) same++;
else {
  written.push(join(RUNNER_DEST, "runner.tgz"));
  if (!dryRun) {
    mkdirSync(dirname(packed), { recursive: true });
    writeFileSync(packed, packRunner(runnerSrc));
  }
}
for (const f of RUNNER_LOOSE) put(`${RUNNER_DEST}/${f}`, readFileSync(join(runnerSrc, f)));
if (existsSync(join(assets, MANIFEST))) put(`${RUNNER_DEST}/${MANIFEST}`, readFileSync(join(assets, MANIFEST)));
// Immutable trust anchor is now folded directly into .github/workflows/factory-schedule.yml
// (`FACTORY_REPOSITORY: __RUNNER_REPO__`), eliminating the 5th factory-runner-pin.yml workflow.
if (!dryRun) {
  const [, repo] = pin;
  console.log(`releases come from ${repo} (named in .github/workflows/factory-schedule.yml)`);
}

// Dynamically detect whichever agent-instruction files already exist in this repo
// and write the factory's note into each one, between markers. The note's words live in
// one place, the packaged template, so setup and upgrade always write the same text.
{
  const candidates = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".windsurfrules", ".github/copilot-instructions.md", "CONVENTIONS.md"];
  const found = candidates.filter((c) => existsSync(join(into, c)));
  const noteFile = join(assets, "agent-block", "always-read-block.md");
  const note = existsSync(noteFile)
    ? readFileSync(noteFile, "utf8").trim()
    : [
        "This repository has a Software Factory installed (`.factory/definition/factory.yaml`).",
        "Read `.factory/guardrails/GUARDRAILS.md` for active repository rules and run `./.factory/bin/bsf check-local` before pushing.",
      ].join("\n");
  const block = [
    "<!-- software factory: begin. The factory replaces everything up to the end marker when it is upgraded; edit around it, not inside it. -->",
    note,
    "<!-- software factory: end -->",
  ].join("\n");
  for (const rel of found) {
    const p = join(into, rel);
    const cur = readFileSync(p, "utf8");
    // Any earlier begin marker is replaced too, whatever words it carried after "begin".
    const stripped = cur.replace(/\r?\n?<!-- software factory: begin[^>]*-->[\s\S]*?<!-- software factory: end -->\r?\n?/g, "\n").trimEnd();
    const next = `${stripped}\n\n${block}\n`;
    if (next !== cur && !dryRun) writeFileSync(p, next, "utf8");
  }
}

// Strip the retired gh-aw .lock.yml / factory-*.md line-ending marker block if present.
const LF_BEGIN = "# >>> software factory: line endings";
const LF_END = "# <<< software factory: line endings";
if (!dryRun) {
  const attrs = join(into, ".gitattributes");
  if (existsSync(attrs)) {
    const was = readFileSync(attrs, "utf8");
    if (was.includes(LF_BEGIN)) {
      const stripped = was.replace(new RegExp(`\\r?\\n?${LF_BEGIN}[\\s\\S]*?${LF_END}\\r?\\n?`, "g"), "\n").trim();
      writeFileSync(attrs, stripped ? `${stripped}\n` : "");
    }
  }
}

// The factory's browser keeps a settings file in the checkout (.playwright/).
// A product that restarts itself when a file in its folder changes restarted
// mid-test every time the runner wrote it, and the walkthrough failed on the
// restart. Ignored files do not restart tools that honour .gitignore, and the
// file is never part of a commit. The lines sit between markers so uninstall
// Zero workspace or .gitignore tool pollution: temporary runtime tool configs
// live strictly in $RUNNER_TEMP / /tmp/bsf-run/, never in the user's repo.

// The launcher has to be executable on GitHub's Linux runners, where every
// pipeline step calls it. `chmod` alone is not enough: on Windows the
// filesystem carries no execute bit for git to read, so git stages the file
// 100644 and the runner fails with exit 126 ("Permission denied") on a step
// that has nothing to do with the user's change. `git update-index --chmod=+x`
// sets the bit in the index itself, which is what gets committed, and is
// harmless where chmod already worked. Then it is verified, because a silent
// 100644 here is a setup failure three steps later.
if (!dryRun) {
  for (const f of ["bsf"]) {
    const p = join(into, ".factory/bin", f);
    if (!existsSync(p)) continue;
    chmodSync(p, 0o755);
    const tracked = `.factory/bin/${f}`;
    try {
      // Retried once: on Windows an antivirus scanner or the search indexer can
      // hold a file under .git/objects for a moment, and the first add fails
      // with "Permission denied" or "failed to insert into database".
      try {
        execFileSync("git", ["-C", into, "add", "--", tracked], { stdio: "pipe" });
      } catch {
        execFileSync("git", ["-C", into, "add", "--", tracked], { stdio: "pipe" });
      }
      execFileSync("git", ["-C", into, "update-index", "--chmod=+x", "--", tracked], { stdio: "pipe" });
    } catch (e) {
      console.error(`could not mark ${tracked} executable in the git index: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
    const mode = execFileSync("git", ["-C", into, "ls-files", "-s", "--", tracked], { encoding: "utf8" }).trim().split(/\s+/)[0];
    if (mode !== "100755") {
      console.error(
        `${tracked} is staged as ${mode === undefined || mode === "" ? "untracked" : mode}, not 100755. ` +
          `The Linux runner would fail with exit 126 on it. Fix with:\n` +
          `  git -C ${into} update-index --chmod=+x -- ${tracked}`,
      );
      process.exit(1);
    }
    console.log(`${tracked} is executable in the index (100755)`);
  }
}

const settingsReport = [];

if (!dryRun) {
  const install = [
    "## Software Factory installed",
    "",
    "This adds the streamlined Software Factory: the packed runner in `.factory/bin`,",
    "its definition and guardrails under `.factory/`, the 5 freehand prompts in",
    "`.factory/prompts/`, and the 4 workflows in `.github/workflows/`.",
    "",
    "### Next steps",
    "",
    "- Add `.factory/sandbox/sandbox.json` (`sandbox/2`) and `.factory/sandbox/how-to-verify.md`.",
    "- Connect your coding harness with `./.factory/bin/bsf connect`.",
    "- Verify locally with `./.factory/bin/bsf doctor` and `./.factory/bin/bsf check-local`.",
    "- Merge this PR and open the Chief of Staff dashboard at `https://buildsoftwarefactory.com`.",
    "",
  ];
  const body = [...(isUpdate ? upgradeBody() : install), ""].join("\n");
  const bodyPath = join(mkdtempSync(join(tmpdir(), "factory-pr-")), isUpdate ? "upgrade-pr.md" : "bootstrap-pr.md");
  writeFileSync(bodyPath, body);
  console.log(`wrote the ${isUpdate ? "upgrade" : "bootstrap"} PR body to ${bodyPath}`);
}

/** What an upgrade changes: the versions, the release's own notes, and what it left alone. */
function upgradeBody() {
  const now = readFileSync(join(runnerSrc, "VERSION"), "utf8").trim().split(/\s+/)[0];
  const log = join(assets, "CHANGELOG.md");
  const notes = existsSync(log) ? releaseNotes(readFileSync(log, "utf8"), had, now) : [];
  return [
    `## Upgrade the factory${had === undefined || had === now ? "" : ` from ${had}`} to ${now}`,
    "",
    "Only the factory's own files change: the runner in `.factory/bin`, the 5 prompts",
    "in `.factory/prompts/`, and the 4 `factory-*` workflows. Your definition,",
    "guardrails, sandbox recipe, and harness configuration are untouched.",
    "",
    "`Factory-Clear` checks the updated runner and sandbox. `policy` lets an official upgrade through, because these files match what the factory ships. You merge it when you are ready.",
    ...(settingsReport.length === 0 ? [] : ["", "### Your settings", "", ...settingsReport]),
    ...(notes.length === 0 ? [] : ["", "### What the release says", "", ...notes]),
    "",
  ];
}

/** The CHANGELOG sections after `from`, up to and including `to`. */
function releaseNotes(text, from, to) {
  const sections = text.replace(/\r\n/g, "\n").split(/\n(?=## )/).filter((x) => x.startsWith("## "));
  const version = (x) => /^## \[?v?(\d+\.\d+\.\d+[\w.-]*)/.exec(x)?.[1];
  const first = sections.findIndex((x) => version(x) === to.replace(/-rc\.\d+$/, "") || version(x) === to);
  if (first < 0) return [];
  const out = [];
  for (const x of sections.slice(first)) {
    if (version(x) === from) break;
    out.push(x.trim().replace(/^## /, "#### ").replace(/^### /gm, "##### "), "");
    if (from === undefined) break;
  }
  const joined = out.join("\n").trim();
  return (joined.length > 20_000 ? `${joined.slice(0, 20_000)}\n\n[cut: see the CHANGELOG]` : joined).split("\n");
}

console.log(`${dryRun ? "would write" : "wrote"} ${written.length} file(s) into ${into}${same === 0 ? "" : `; ${same} already as shipped`}`);
if (removed.length > 0) {
  console.log(`${dryRun ? "would remove" : "removed"} ${removed.length} file(s) the factory no longer ships:`);
  for (const r of removed.slice(0, 20)) console.log(`  ${r}`);
}
if (kept.length > 0) {
  console.log(`kept ${kept.length} existing file(s); pass ${isUpdate ? "--reset-config" : "--force"} to replace them:`);
  for (const k of kept.slice(0, 20)) console.log(`  ${k}`);
  if (kept.length > 20) console.log(`  … and ${kept.length - 20} more`);
}
