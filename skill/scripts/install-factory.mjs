#!/usr/bin/env node
// Copies the factory's files into a repository checkout.
//
//   node skill/scripts/install-factory.mjs --into PATH [--force] [--dry-run] [--no-branch]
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
// user's, and is kept unless --force.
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

  node skill/scripts/install-factory.mjs --into PATH [--force] [--dry-run] [--no-branch]

On the repository's default branch, the install first creates and switches to
its own branch (factory/install, or factory/update when a factory is already
there), so nothing is ever written to the default branch. --no-branch writes to
the branch you are on. It uses plain git and works with any host.

The factory runs its agents on Claude Code only: it is the one harness whose
spend gh-aw's per-step cap is proven to stop, and the budget is built on that
cap. A factory.yaml that names another harness is switched back to Claude Code.

The runner (.factory/bin) and the factory-* workflows are the factory's own:
they are replaced whole, and files the new version no longer ships are
removed. The definition, context and guardrails are the user's once written,
and are kept unless --force. Repo-specific content — the context files and the
sandbox — is written afterwards by the setup agent, by reading the repo.`);
  process.exit(0);
}
const into = arg("into");
const force = process.argv.includes("--force");
const dryRun = process.argv.includes("--dry-run");
const noBranch = process.argv.includes("--no-branch");
if (into === undefined) {
  console.error("usage: install-factory.mjs --into PATH [--force] [--dry-run] [--no-branch]");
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
  // The rule packs setup installs from: each rule with the code it must fail
  // on and the code it must pass.
  [join(assets, "rules"), ".factory/rules"],
  // The four request forms: a form field replaces the label a person would
  // otherwise have to know.
  [join(assets, "issue-forms"), ".github/ISSUE_TEMPLATE"],
  [join(assets, "workflows"), ".github/workflows"],
  [join(assets, "compiled"), ".github/workflows"],
  // What each role's agent is told. A role workflow imports its file from here
  // when a run starts, so a new release can change a prompt without changing a
  // workflow file, which only a person may do. The daily upgrade pull request
  // (factory-upgrade.yml) writes this folder.
  [join(assets, "bsf"), ".github/bsf"],
  // gh-aw's pins for the actions the locks use, so a recompile in the
  // repository resolves the same SHAs the shipped locks were compiled with.
  [join(assets, "aw"), ".github/aw"],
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
  return ["bsf.mjs", ...walk("schema"), ...walk("vendor")].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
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
  // The repository keeps its own rule packs beside the shipped ones, so here
  // only a file an earlier release shipped is the factory's to remove.
  { dir: ".factory/rules", match: (name) => /\.ya?ml$/.test(name), shared: true },
  { dir: ".github/workflows", match: (name) => /^factory-.*\.(md|ya?ml)$/.test(name) },
  { dir: ".github/bsf", match: () => true },
];

// Where this factory's releases come from (see below). skill/RUNNER_PIN holds
// "<owner/repo> <version>", written in the same commit as the release it names.
const pinFile = arg("pin-file") ?? join(skill, "RUNNER_PIN");
const PIN_WORKFLOW = ".github/workflows/factory-runner-pin.yml";
const pinWorkflow = join(into, PIN_WORKFLOW);
const pinText = existsSync(pinFile) ? readFileSync(pinFile, "utf8").trim() : "";
const pin = /^([\w.-]+\/[\w.-]+) (v\d+\.\d+\.\d+\S*)$/.exec(pinText);
if (pin === null) {
  console.error(`${pinFile} must hold "<owner/repo> <version>", the repository this factory's releases come from. Without it the factory cannot tell where its upgrades come from.`);
  process.exit(1);
}
// The release's list of what it installs, which the upgrade pull request is checked against.
const MANIFEST = "MANIFEST";

const shipped = new Set([...RUNNER_LOOSE, "runner.tgz", MANIFEST].map((f) => join(RUNNER_DEST, f)));
shipped.add(join(PIN_WORKFLOW));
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
    // Owned files always take the new version; the user's are kept unless --force.
    const owned = isOwnedTarget(into, target);
    if (existsSync(target) && !force && !owned) {
      kept.push(relative(into, target));
      continue;
    }
    // Only a real difference is written, so an upgrade's diff is what changed.
    const raw = readFileSync(file);
    const data = withBranch(raw);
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
// The one place the factory's releases come from (docs/Architecture.md, "Upgrades
// open themselves"). The pin workflow names the trusted repository and nothing
// else: the daily upgrade finds the newest release and its commit at upgrade
// time. Only a person can change this file, because GitHub refuses the
// factory's App anything under .github/workflows/.
if (!dryRun) {
  const [, repo] = pin;
  const tmpl = readFileSync(join(assets, "runner-pin/factory-runner-pin.yml"), "utf8");
  put(PIN_WORKFLOW, withBranch(Buffer.from(tmpl.replaceAll("__RUNNER_REPO__", repo))));
  console.log(`releases come from ${repo} (named in ${relative(into, pinWorkflow)})`);
}

// The short note in the files a person's own coding agent reads first (AGENTS.md,
// CLAUDE.md and the like): it tells that agent a factory is here, to load the
// factory's skill, and to ask whether the work is done here or through the
// factory. The runner writes it, so the list of files is the one the factory's
// prose budget already uses; an upgrade replaces what is between the markers.
{
  const note = join(assets, "agent-block/always-read-block.md");
  if (!existsSync(note)) {
    console.error(`missing ${relative(skill, note)} in the skill folder; the skill is incomplete. Reinstall it with: npx skills add ChampPhil/build-software-factory -g`);
    process.exit(1);
  }
  try {
    const said = execFileSync(
      process.execPath,
      [join(runnerSrc, "bsf.mjs"), "agent-block", "write", "--text", note, "--root", into, ...(dryRun ? ["--dry-run"] : [])],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    console.log(said.trim());
  } catch (e) {
    console.error(`could not write the factory's note for coding agents: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    process.exit(1);
  }
}

// The compiled locks and the prompts they were compiled from are checked by a
// hash of their bytes. A Windows checkout with core.autocrlf on rewrote them as
// CRLF, so every lock looked stale and recompiling one changed every line.
// These lines keep them LF on every machine; they sit between markers so
// uninstall can take exactly them out again.
const LF_BEGIN = "# >>> software factory: line endings";
const LF_END = "# <<< software factory: line endings";
const LF_BLOCK = [LF_BEGIN, ".github/workflows/*.lock.yml text eol=lf", ".github/workflows/factory-*.md text eol=lf", LF_END];
if (!dryRun) {
  const attrs = join(into, ".gitattributes");
  const was = existsSync(attrs) ? readFileSync(attrs, "utf8") : "";
  if (!was.includes(LF_BEGIN)) {
    const nl = was.includes("\r\n") ? "\r\n" : "\n";
    const sep = was === "" ? "" : was.endsWith("\n") ? nl : nl + nl;
    writeFileSync(attrs, `${was}${sep}${LF_BLOCK.join(nl)}${nl}`);
    console.log("kept the factory's workflows LF in .gitattributes");
  }
}

// The factory's browser keeps a settings file in the checkout (.playwright/).
// A product that restarts itself when a file in its folder changes restarted
// mid-test every time the runner wrote it, and the walkthrough failed on the
// restart. Ignored files do not restart tools that honour .gitignore, and the
// file is never part of a commit. The lines sit between markers so uninstall
// can take exactly them out again.
const IGNORE_BEGIN = "# >>> software factory: runner files";
const IGNORE_END = "# <<< software factory: runner files";
if (!dryRun) {
  const ignore = join(into, ".gitignore");
  const was = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!was.includes(IGNORE_BEGIN)) {
    const nl = was.includes("\r\n") ? "\r\n" : "\n";
    const sep = was === "" ? "" : was.endsWith("\n") ? nl : nl + nl;
    writeFileSync(ignore, `${was}${sep}${[IGNORE_BEGIN, "/.playwright/", IGNORE_END].join(nl)}${nl}`);
    console.log("kept the runner's browser settings out of the product's folder watchers in .gitignore");
  }
}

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

// Claude Code is the only harness the budget can stop (doc 07, §Agent CLI
// adapters). A factory.yaml left on another one, from an earlier version, is
// switched back, models included: Cursor's "auto" names no Claude model.
const cfgPath = join(into, ".factory/definition/factory.yaml");
if (existsSync(cfgPath) && !dryRun) {
  const text = readFileSync(cfgPath, "utf8");
  const was = /^harness:\s*([\w-]+)/m.exec(text)?.[1];
  if (was !== undefined && was !== "claude-code") {
    const next = text
      .replace(/^harness:\s*[\w-]+/m, "harness: claude-code")
      .replace(/^(  (triage|verifier|scorer): )(?!claude-)\S+$/gm, "$1claude-haiku-5-5")
      .replace(/^(  spec: )(?!claude-)\S+$/gm, "$1claude-opus-5-5")
      .replace(/^(  (builder|hardener): )(?!claude-)\S+$/gm, "$1claude-sonnet-5-5")
      .replace(/^(  garden_flag: )(?!claude-)\S+$/gm, "$1claude-haiku-5-5")
      .replace(/^(  garden_confirm: )(?!claude-)\S+$/gm, "$1claude-sonnet-5-5");
    writeFileSync(cfgPath, next);
    console.log(`switched the harness from ${was} to claude-code: only Claude Code's spend can be capped`);
  }
}

// On an update, the settings follow the new release's defaults wherever their
// owner never chose a value: a value that is only an older default moves, a
// value the owner picked stays, and a setting the release adds is written. The
// new runner does it with the same rule the daily upgrade pull request uses
// (bsf upgrade merge), so a repository brought up to date by hand and one
// brought up to date by the factory end in the same place.
let settingsReport = [];
// Installing the release a repository already has changes no default, so no
// setting has an older default to follow: whatever the owner wrote stays, even
// when it equals a value an earlier release once shipped.
const newVersion = readFileSync(join(runnerSrc, "VERSION"), "utf8").trim().split(/\s+/)[0];
const assetManifest = join(assets, MANIFEST);
const newManifest = existsSync(assetManifest) ? readFileSync(assetManifest, "utf8").replace(/\r\n/g, "\n") : null;
if (isUpdate && !dryRun && (had !== newVersion || oldManifest !== newManifest)) {
  try {
    const said = execFileSync(process.execPath, [join(runnerSrc, "bsf.mjs"), "upgrade", "merge", "--assets", assets, "--root", into], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    settingsReport = said.split("\n").filter((l) => l.trim() !== "");
    for (const l of settingsReport) console.log(`settings: ${l}`);
  } catch (e) {
    settingsReport = [`The settings could not be moved to the new defaults (${e instanceof Error ? e.message.split("\n")[0] : String(e)}). They were left as they are.`];
    console.error(settingsReport[0]);
  }
}

// The pull request's body, written here rather than composed by the agent.
//
// A body the agent composed once arrived with a mangled link and a drifted
// attribution; a body nobody types cannot be mistyped, and the attribution
// comes from `bsf attribution`. It goes to the machine's temp folder: written
// into the repository it ended up committed.
if (!dryRun) {
  let attribution = "";
  try {
    const bsfBin = join(into, ".factory/bin", process.platform === "win32" ? "bsf.cmd" : "bsf");
    attribution =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/s", "/c", `""${bsfBin}" attribution"`], {
            encoding: "utf8",
            windowsVerbatimArguments: true,
          }).trim()
        : execFileSync(bsfBin, ["attribution"], { encoding: "utf8" }).trim();
  } catch {
    attribution = "";
  }
  const install = [
    "## The factory, installed but not running",
    "",
    "This adds the factory to the repository: the packed runner in `.factory/bin`,",
    "its definition and guardrails under `.factory/`, and the workflows that run it.",
    "Nothing runs until this is merged.",
    "",
    "**Merging this is the approval.** It touches protected paths, so no check can",
    "stand in for a person reading it.",
    "",
    "### What to look at",
    "",
    "- `assessment.md` — what the factory found in this repository, and what it",
    "  concluded. Read it here; the final setup PR cleans it up on merge.",
    "- `.factory/definition/context/fundamentals.md` — the product answers, in your",
    "  words. Everything the factory builds is judged against these.",
    "- `.factory/definition/policy.yaml` — what the factory may change, and what",
    "  is protected from it.",
    "",
    "### What happens when you merge",
    "",
    "Nothing starts automatically on merge (so no surprise cloud spend). Your coding",
    "agent continues setup locally on a `factory/setup` branch — designing the sandbox,",
    "verifying it via `factory-setup-check.yml` on GitHub Actions, proving guardrails,",
    "and opening the final setup PR that switches the factory on.",
    "",
  ];
  const body = [...(isUpdate ? upgradeBody() : install), attribution, ""].join("\n");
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
    "Only the factory's own files change: the runner in `.factory/bin`, the shipped",
    "rule packs, the text each agent reads in `.github/bsf` and the `factory-*`",
    "workflows. Your context, guardrail baselines and the factory's records are",
    "untouched, and so is every setting you chose (a setting that was only an old",
    "default moves to the new one, and is listed below).",
    "",
    "`factory/gates` reports success when every changed file is exactly what the",
    "release ships. `factory/policy` still waits for a trusted person's approval.",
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
  console.log(`kept ${kept.length} existing file(s); pass --force to replace them:`);
  for (const k of kept.slice(0, 20)) console.log(`  ${k}`);
  if (kept.length > 20) console.log(`  … and ${kept.length - 20} more`);
}
