#!/usr/bin/env node
// Is an upgrade pull request exactly what the release ships?
//
//   node verify-upgrade.mjs --release PATH --into PATH --base SHA --repo OWNER/REPO --sha SHA --version vX.Y.Z
//
// factory-gates runs this from a checkout of the trusted factory repository at
// the exact commit the pull request names, never from the pull request, and
// compares every changed file in the pull request with that release: the
// manifest of installed files, the runner's tree digest, and the pin workflow
// rebuilt from its template. --repo is the one the default branch trusts, and
// --version is the one in the pull request's VERSION file; the release at that
// commit must say the same version.
// It prints one JSON line: { "ok": true } or { "ok": false, "differs": [..] }.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PIN = ".github/workflows/factory-runner-pin.yml";
const PACKED = ".factory/bin/runner.tgz";
const MANIFEST = ".factory/bin/MANIFEST";

const lf = (buf) => buf.toString("latin1").replace(/\r\n/g, "\n");
const sha256 = (text) => createHash("sha256").update(text, "latin1").digest("hex");

/** The digest VERSION records: sha256 of `<sha256>  <path>` for bsf.mjs, schema/ and vendor/. */
function treeDigest(dir) {
  const walk = (rel) => (statSync(join(dir, rel)).isDirectory() ? readdirSync(join(dir, rel)).flatMap((n) => walk(`${rel}/${n}`)) : [rel]);
  const all = ["bsf.mjs", ...walk("schema"), ...walk("vendor")].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return createHash("sha256")
    .update(all.map((rel) => `${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}  ${rel}\n`).join(""))
    .digest("hex");
}

function packedMatches(file, versionLine) {
  const want = versionLine.trim().split(/\s+/)[1];
  if (want === undefined) return false;
  const look = mkdtempSync(join(tmpdir(), "factory-runner-"));
  try {
    // Relative names, run in the target: a Windows drive letter is not a host name to tar.
    execFileSync("tar", ["-xzf", "-", "-C", "."], { cwd: look, input: readFileSync(file), stdio: ["pipe", "ignore", "ignore"] });
    return treeDigest(look).startsWith(want);
  } catch {
    return false;
  } finally {
    rmSync(look, { recursive: true, force: true });
  }
}

/**
 * The changed files that are not exactly what the release ships.
 *
 * changed: [{ status: "A"|"M"|"D", path }] from the pull request.
 * release: a checkout of the factory's repository at the release.
 * into: the pull request's checkout.
 * pin: { repo, sha, version } the repository the pin workflow must name, the
 *   commit the release was taken at, and the version the pull request claims.
 */
/**
 * The text as the release ships it: install fills each push filter with the
 * repository's own default branch, so that one name is put back first.
 */
const unfilled = (text) => text.replace(/^(\s*branches: \[)[^\],\s]+(\])$/gm, "$1__DEFAULT_BRANCH__$2");

const DEFINITION_FILES = [".factory/definition/factory.yaml", ".factory/definition/policy.yaml"];

/** Recreate the upgrade?s settings from the trusted base, using the runner shipped in the trusted release. */
function definitionAtRelease(base, into, release) {
  if (!/^[a-f\d]{40}$/.test(base)) throw new Error("The upgrade base must be a full commit SHA.");
  const scratch = mkdtempSync(join(tmpdir(), "factory-definition-"));
  try {
    for (const file of DEFINITION_FILES) {
      const entry = execFileSync("git", ["-C", into, "ls-tree", "--name-only", base, "--", file], { encoding: "utf8" });
      if (entry.trim() !== file) continue;
      const value = execFileSync("git", ["-C", into, "show", `${base}:${file}`]);
      const target = join(scratch, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, value);
    }
    execFileSync(process.execPath, [join(release, "skill/runner/bsf.mjs"), "upgrade", "merge",
      "--assets", join(release, "skill/assets"), "--root", scratch]);
    return new Map(DEFINITION_FILES.map((file) => [file, lf(readFileSync(join(scratch, file)))]));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function differences({ changed, release, into, pin, base }) {
  const definition = base !== undefined && changed.some(({ path }) => DEFINITION_FILES.includes(path))
    ? definitionAtRelease(base, into, release)
    : new Map();
  const listing = lf(readFileSync(join(release, "skill/assets/MANIFEST")));
  const manifest = new Map(listing.split("\n").filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  const out = [];
  // The pull request says which version it is; the release it names must say the same.
  const shipped = readFileSync(join(release, "skill/runner/VERSION"), "utf8").trim().split(/\s+/)[0];
  if (shipped !== pin.version.replace(/^v/, "")) out.push(`.factory/bin/VERSION (the release at ${pin.sha.slice(0, 12)} is ${shipped}, not ${pin.version})`);
  for (const { status, path } of changed) {
    const file = join(into, path);
    if (status === "D") {
      if (manifest.has(path) || path === PACKED || path === MANIFEST) out.push(`${path} (removed, but the release ships it)`);
      continue;
    }
    if (!existsSync(file)) {
      out.push(`${path} (missing)`);
    } else if (path === PACKED) {
      if (!packedMatches(file, readFileSync(join(release, "skill/runner/VERSION"), "utf8"))) out.push(path);
    } else if (path === MANIFEST) {
      if (lf(readFileSync(file)) !== listing) out.push(path);
    } else if (definition.has(path)) {
      if (lf(readFileSync(file)) !== definition.get(path)) out.push(path);
    } else if (path === PIN) {
      const want = lf(readFileSync(join(release, "skill/assets/runner-pin/factory-runner-pin.yml")))
        .replaceAll("__RUNNER_REPO__", pin.repo);
      const have = lf(readFileSync(file));
      if (have !== want && unfilled(have) !== want) out.push(path);
    } else if (manifest.get(path) !== sha256(lf(readFileSync(file))) && manifest.get(path) !== sha256(unfilled(lf(readFileSync(file))))) {
      out.push(path);
    }
  }
  return out;
}

/** `git diff --name-status` of a pull request, without rename detection. */
export function changedFiles(into, base) {
  const text = execFileSync("git", ["-C", into, "diff", "--name-status", "--no-renames", "-z", `${base}...HEAD`], { encoding: "utf8" });
  const parts = text.split("\0").filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i], path: parts[i + 1] });
  return out;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--help")) {
    console.log("usage: node verify-upgrade.mjs --release PATH --into PATH --base SHA --repo OWNER/REPO --sha SHA --version vX.Y.Z");
    console.log("Says whether every file a pull request changes is exactly what that release of the factory ships.");
    process.exit(0);
  }
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    if (i === -1 || process.argv[i + 1] === undefined) {
      console.error(`missing --${name}`);
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const into = arg("into");
  const base = arg("base");
  const differs = differences({ changed: changedFiles(into, base), release: arg("release"), into, base, pin: { repo: arg("repo"), sha: arg("sha"), version: arg("version") } });
  console.log(JSON.stringify(differs.length === 0 ? { ok: true } : { ok: false, differs: differs.slice(0, 20) }));
}
