#!/usr/bin/env node
/**
 * Verify that an upgrade pull request matches the exact files shipped by a
 * trusted factory release (cli/assets/MANIFEST and cli/runner/VERSION).
 *
 * Usage:
 *   npx build-software-factory verify-upgrade --release PATH --into PATH --base SHA --version vX.Y.Z
 *
 * Prints one JSON line: { "ok": true } or { "ok": false, "differs": [...] }.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKED = ".factory/bin/runner.tgz";
const MANIFEST = ".factory/bin/MANIFEST";

const lf = (buf) => buf.toString("latin1").replace(/\r\n/g, "\n");
const sha256 = (text) => createHash("sha256").update(text, "latin1").digest("hex");
const unfilled = (text) => text.replace(/^(\s*branches: \[)[^\],\s]+(\])$/gm, "$1__DEFAULT_BRANCH__$2");

function treeDigest(dir) {
  const walk = (rel) =>
    statSync(join(dir, rel)).isDirectory()
      ? readdirSync(join(dir, rel)).flatMap((n) => walk(`${rel}/${n}`))
      : [rel];
  const parts = ["bsf.mjs"];
  for (const sub of ["schema", "vendor"]) {
    if (existsSync(join(dir, sub))) parts.push(...walk(sub));
  }
  const all = parts.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return createHash("sha256")
    .update(all.map((rel) => `${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}  ${rel}\n`).join(""))
    .digest("hex");
}

function packedMatches(file, versionLine) {
  const want = versionLine.trim().split(/\s+/)[1];
  if (want === undefined) return false;
  const look = mkdtempSync(join(tmpdir(), "factory-runner-"));
  try {
    execFileSync("tar", ["-xzf", "-", "-C", "."], { cwd: look, input: readFileSync(file), stdio: ["pipe", "ignore", "ignore"] });
    return treeDigest(look).startsWith(want);
  } catch {
    return false;
  } finally {
    rmSync(look, { recursive: true, force: true });
  }
}

export function differences({ changed, release, into, version }) {
  const manifestPath = existsSync(join(release, "cli/assets/MANIFEST"))
    ? join(release, "cli/assets/MANIFEST")
    : join(release, "assets/MANIFEST");
  const versionPath = existsSync(join(release, "cli/runner/VERSION"))
    ? join(release, "cli/runner/VERSION")
    : join(release, "runner/VERSION");

  const listing = lf(readFileSync(manifestPath));
  const manifest = new Map(listing.split("\n").filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  const out = [];

  const versionText = readFileSync(versionPath, "utf8");
  const shipped = versionText.trim().split(/\s+/)[0];
  if (version && shipped !== version.replace(/^v/, "")) {
    out.push(`.factory/bin/VERSION (release is ${shipped}, not ${version})`);
  }

  for (const { status, path } of changed) {
    const file = join(into, path);
    if (status === "D") {
      if (manifest.has(path) || path === PACKED || path === MANIFEST) {
        out.push(`${path} (removed, but the release ships it)`);
      }
      continue;
    }
    if (!existsSync(file)) {
      out.push(`${path} (missing)`);
    } else if (path === PACKED) {
      if (!packedMatches(file, versionText)) out.push(path);
    } else if (path === MANIFEST) {
      if (lf(readFileSync(file)) !== listing) out.push(path);
    } else if (
      manifest.get(path) !== sha256(lf(readFileSync(file))) &&
      manifest.get(path) !== sha256(unfilled(lf(readFileSync(file))))
    ) {
      out.push(path);
    }
  }
  return out;
}

export function changedFiles(into, base) {
  const text = execFileSync("git", ["-C", into, "diff", "--name-status", "--no-renames", "-z", `${base}...HEAD`], {
    encoding: "utf8",
  });
  const parts = text.split("\0").filter(Boolean);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ status: parts[i], path: parts[i + 1] });
  return out;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(
      "usage: npx build-software-factory verify-upgrade --release PATH --into PATH --base SHA [--version vX.Y.Z]\n" +
        "Checks whether every file an upgrade PR changes matches the trusted release manifest.\n",
    );
    process.exit(0);
  }
  const arg = (name, optional = false) => {
    const i = process.argv.indexOf(`--${name}`);
    if (i === -1 || process.argv[i + 1] === undefined) {
      if (optional) return undefined;
      process.stderr.write(`missing --${name}\n`);
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const into = arg("into");
  const base = arg("base");
  const differs = differences({
    changed: changedFiles(into, base),
    release: arg("release"),
    into,
    version: arg("version", true),
  });
  process.stdout.write(`${JSON.stringify(differs.length === 0 ? { ok: true } : { ok: false, differs: differs.slice(0, 20) })}\n`);
}
