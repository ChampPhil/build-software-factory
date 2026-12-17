// Builds the runner as a plain directory: what the skill ships in skill/runner.
//
// Why vendored rather than fetched: every pipeline step calls `bsf`, and a
// user's runner has to get it from somewhere. Fetching at run time ties every
// run to this repo's visibility and to the network, and makes the version a
// moving target. A committed bundle is pinned (the version is a reviewed file),
// works in private repos, needs no egress at run time, and upgrades through
// factory-sync like the rest of the definition.
//
// What the skill ships is plain: bsf.mjs is an ordinary, unminified esbuild
// bundle of runner/src, beside schema/ and vendor/gh-aw/, so anyone reading the
// skill reads the runner. Nothing in the skill is an archive.
//
// What a user's repository gets is packed. The first install on a real repo
// broke that repo's own CI: its `eslint .` linted the vendored JavaScript.
// Every ecosystem's linter, formatter and type checker walks the tree
// differently, so asking each repo to ignore a directory cannot work across
// many repos. Nothing in any ecosystem reads inside a .tgz, so the installer
// (skill/scripts/install-factory.mjs) packs bsf.mjs, schema/ and vendor/ into
// .factory/bin/runner.tgz when it copies the runner in. The pin workflow does
// the same when it brings an install up to a release. The archive is not
// compared byte for byte, because gzip output can differ between zlib
// versions; it is compared by a digest of the files inside it (below).
//
// The pieces written here:
//
//   bsf.mjs      the runner, one file
//   schema/      the JSON schemas it validates against
//   vendor/      a few gh-aw helper scripts, copied unchanged
//   bsf          a POSIX shell launcher (no extension, no language tooling
//                claims it). Beside a bsf.mjs it runs that; otherwise it
//                unpacks runner.tgz once into a temp dir and runs from there
//   bsf.cmd      the same launcher for Windows. Setup runs from the user's own
//                machine, which is as often Windows as not, and a `sh` script
//                there runs as nothing at all and exits 0 — so every local
//                `bsf` command looked like it had succeeded and printed
//                nothing. Both launchers ship, always, on every platform:
//                which one a repo needs is not known when the bundle is built.
//   VERSION      package version and the first 12 hex characters of the tree
//                digest
//
// The tree digest is the SHA-256 of the lines `<sha256 of file>  <path>`, one
// for each file in bsf.mjs, schema/ and vendor/, sorted by path as bytes. It is
// what `sha256sum` prints for those files, so it can be recomputed with a shell
// one-liner on any Linux machine, and it does not depend on how the files were
// archived.
//
// The build is reproducible, so anyone can rebuild skill/runner from the pinned
// commit and compare (skill/references/verifying-the-runner.md says how), and CI
// does exactly that on every pull request.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const runner = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(runner, "..");
const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--")) ?? join(runner, "dist-bundle");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  // Pinned so the output does not depend on where this is run from: esbuild
  // writes module paths relative to the working directory into the bundle,
  // and a build from the repo root differed from one inside runner/.
  absWorkingDir: runner,
  // Record module paths from this checkout even when its dependencies are linked.
  preserveSymlinks: true,
  entryPoints: [join(runner, "src/cli.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: join(out, "bsf.mjs"),
  // The CJS packages inlined into an ESM bundle call require() for Node
  // built-ins; give them one. No shebang here: cli.ts carries its own and
  // esbuild keeps it on line 1, so a second one is a syntax error.
  banner: {
    js: [
      "import { createRequire as __bsfCreateRequire } from 'node:module';",
      "const require = __bsfCreateRequire(import.meta.url);",
    ].join("\n"),
  },
  legalComments: "none",
  logLevel: "warning",
});

cpSync(join(repo, "schema"), join(out, "schema"), { recursive: true });
// Git stores these files with LF (.gitattributes), so the digest has to be taken
// of LF bytes. A source file saved with CRLF (a Windows editor or script does
// that) otherwise gave a VERSION that matched this machine and no other one.
for (const rel of treeFiles(out)) {
  const file = join(out, rel);
  writeFileSync(file, readFileSync(file, "latin1").replace(/\r\n/g, "\n"), "latin1");
}
chmodSync(join(out, "bsf.mjs"), 0o755);

const version = JSON.parse(readFileSync(join(runner, "package.json"), "utf8")).version;
// `bsf --version` and the VERSION file are two statements of one release.
const stated = /^const VERSION = "([^"]+)";/m.exec(readFileSync(join(runner, "src", "cli.ts"), "utf8"))?.[1];
if (stated !== version) {
  console.error(`runner/src/cli.ts says version ${stated} and runner/package.json says ${version}; make them the same`);
  process.exit(1);
}

/**
 * The files the digest covers, as paths relative to `dir` with forward slashes.
 *
 * dir: a runner directory holding bsf.mjs, schema/ and vendor/.
 * Returns the paths sorted as bytes, which is the order `LC_ALL=C sort` gives.
 */
function treeFiles(dir) {
  const walk = (rel) => {
    const abs = join(dir, rel);
    if (!statSync(abs).isDirectory()) return [rel];
    return readdirSync(abs).flatMap((name) => walk(`${rel}/${name}`));
  };
  const all = ["bsf.mjs", ...walk("schema")];
  return all.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}

/**
 * The tree digest of a runner directory (described at the top of this file).
 *
 * dir: a runner directory holding bsf.mjs, schema/ and vendor/.
 * Returns the full 64-character hex digest.
 */
function treeDigest(dir) {
  const lines = treeFiles(dir).map((rel) => `${createHash("sha256").update(readFileSync(join(dir, rel))).digest("hex")}  ${rel}\n`);
  return createHash("sha256").update(lines.join("")).digest("hex");
}

const digest = treeDigest(out).slice(0, 12);
writeFileSync(join(out, "VERSION"), `${version} ${digest}\n`);

// Runs the plain bsf.mjs beside itself when there is one (the skill's own copy,
// and an install an older pin workflow upgraded). Otherwise unpacks runner.tgz
// once per version into the temp dir — never beside itself, which would put the
// runner's JavaScript back into the user's working tree where their tools
// would find it.
//
// Lock-free and portable. Each caller extracts into a private directory;
// `mkdir` is atomic everywhere, so exactly one caller wins the shared
// directory and moves bsf.mjs in last, which makes its presence mean the rest
// is there. A caller that loses runs from its own private copy. (An earlier
// `mv tmp dir` nested the loser's copy inside the winner's whenever two jobs
// started together, and `mv -T` does not exist on macOS.)
writeFileSync(
  join(out, "bsf"),
  [
    "#!/usr/bin/env sh",
    "# Build Software Factory runner launcher. Next to a bsf.mjs it runs that.",
    "# Otherwise the runner is in runner.tgz: a plain, unminified bundle of",
    "# runner/src that this script unpacks into a temp dir and runs with node.",
    "# It is packed in a repository only so that repository's linters and type",
    "# checkers do not check generated code. To read it, run: tar -xzf runner.tgz",
    "set -eu",
    'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
    'if [ -f "$here/bsf.mjs" ]; then exec node "$here/bsf.mjs" "$@"; fi',
    'base="${TMPDIR:-/tmp}"',
    `dir="$base/bsf-${digest}"`,
    'if [ ! -f "$dir/bsf.mjs" ]; then',
    '  tmp=$(mktemp -d "$base/bsf-unpack.XXXXXX")',
    '  tar -xzf "$here/runner.tgz" -C "$tmp"',
    '  if mkdir "$dir" 2>/dev/null; then',
    '    mv "$tmp/schema" "$dir/"',
    '    mv "$tmp/bsf.mjs" "$dir/bsf.mjs"',
    '    rmdir "$tmp"',
    '  else',
    '    exec node "$tmp/bsf.mjs" "$@"',
    '  fi',
    "fi",
    'exec node "$dir/bsf.mjs" "$@"',
    "",
  ].join("\n"),
);
chmodSync(join(out, "bsf"), 0o755);

// The same launcher for `cmd`, which is what PowerShell runs a .cmd through.
// Batch has no `mktemp` and no reliable `&&` inside a parenthesised block, so
// the same win-or-lose-the-race logic is written with labels: `mkdir` is
// atomic on Windows too, so exactly one caller wins the shared directory and
// moves bsf.mjs in last. CRLF endings, because `cmd` mis-parses LF-only files
// whose lines end mid-token. `tar` is Windows 10 1803+ and is checked for,
// because the failure without it is otherwise a silent empty directory.
writeFileSync(
  join(out, "bsf.cmd"),
  [
    "@echo off",
    "setlocal enableextensions",
    'set "HERE=%~dp0"',
    'if exist "%HERE%bsf.mjs" goto direct',
    'if not defined TMPDIR set "TMPDIR=%TEMP%"',
    'set "CACHE=%TMPDIR%\\bsf-' + digest + '"',
    'if exist "%CACHE%\\bsf.mjs" goto run',
    // Recover if an earlier unpack was interrupted (e.g. antivirus lock mid-move)
    // leaving an empty/partial cache directory without bsf.mjs.
    'if exist "%CACHE%" rmdir /s /q "%CACHE%" >nul 2>&1',
    'set "STAGE=%TMPDIR%\\bsf-unpack.%RANDOM%%RANDOM%"',
    'mkdir "%STAGE%" >nul 2>&1',
    // Windows' own tar, by full path. A Git-for-Windows `tar` earlier on PATH
    // (Git Bash's usr\bin) reads `C:\...` as host:file and cannot unpack.
    'set "TAR=tar"',
    'if exist "%SystemRoot%\\System32\\tar.exe" set "TAR=%SystemRoot%\\System32\\tar.exe"',
    '"%TAR%" -xzf "%HERE%runner.tgz" -C "%STAGE%"',
    "if errorlevel 1 goto tarfail",
    'mkdir "%CACHE%" >nul 2>&1',
    "if errorlevel 1 goto loser",
    'move /y "%STAGE%\\schema" "%CACHE%\\" >nul 2>&1',
    "if errorlevel 1 goto cleanup_loser",
    'move /y "%STAGE%\\bsf.mjs" "%CACHE%\\bsf.mjs" >nul 2>&1',
    "if errorlevel 1 goto cleanup_loser",
    'rmdir "%STAGE%" >nul 2>&1',
    "goto run",
    ":cleanup_loser",
    'rmdir /s /q "%CACHE%" >nul 2>&1',
    ":loser",
    'node "%STAGE%\\bsf.mjs" %*',
    "set \"RC=%errorlevel%\"",
    'rmdir /s /q "%STAGE%" >nul 2>&1',
    "exit /b %RC%",
    ":tarfail",
    "echo bsf: could not unpack runner.tgz. It needs tar, which Windows has shipped since 10 1803. 1>&2",
    "exit /b 1",
    ":direct",
    'node "%HERE%bsf.mjs" %*',
    "exit /b %errorlevel%",
    ":run",
    'node "%CACHE%\\bsf.mjs" %*',
    "exit /b %errorlevel%",
    "",
  ].join("\r\n"),
);
console.log(`bundled into ${out}`);