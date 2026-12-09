# Verifying the runner

The skill ships `runner/`: plain files. Setup installs them into a repository
as `.factory/bin/`, where `bsf.mjs`, `schema/` and `vendor/` are packed into one
archive, `runner.tgz`. This page says what the runner is and how anyone can
check it, without trusting the skill's word.

## What is in `runner/`

- `bsf.mjs`: an ordinary, unminified bundle of the runner's TypeScript
  source (`runner/src/` in this repository) and its npm dependencies, made
  by esbuild. It is readable JavaScript.
- `schema/`: the JSON schemas the runner validates files against.
- `vendor/gh-aw/`: a few gh-aw helper scripts (`.cjs`), copied unchanged.
  Its `COMMIT` file names the gh-aw commit they came from.
- `bsf` and `bsf.cmd`: launchers (macOS and Linux, Windows). Next to a
  `bsf.mjs` they run it; in a repository they unpack `runner.tgz` into a temp
  folder once per version and run the `bsf.mjs` from there. They make no
  network call and install nothing.
- `VERSION`: the package version and a digest of the files (below).

Nothing in the skill is an archive. Read `runner/bsf.mjs` where it is.

## Why the repository gets an archive

A linter, formatter or type checker that walks the repository (`eslint .`,
`tsc`, `prettier --check .`) would otherwise read the bundled JavaScript and
fail the repository's own CI. The first install on a real repository did
exactly that. No tool reads inside an archive. It is not packed to keep anyone
from reading it. The installer writes the archive from the skill's files, and
it refuses to if they do not match `VERSION`.

## Read what a repository has

```
mkdir /tmp/bsf-read && tar -xzf .factory/bin/runner.tgz -C /tmp/bsf-read
```

## Check it is the skill's runner

`VERSION` holds the package version and the first 12 hex characters of a
digest of the runner's files: the SHA-256 of what `sha256sum` prints for
`bsf.mjs`, `schema/` and `vendor/`, in byte order. It is taken from the files,
not from the archive's bytes, so it is the same whichever machine packed them.
Run this in the unpacked folder (or in the skill's `runner/`, on Linux):

```
find bsf.mjs schema vendor -type f | LC_ALL=C sort | xargs -d '\n' sha256sum | sha256sum | cut -c1-12
cat VERSION
```

The two must match (`VERSION` is in the repository's `.factory/bin/` or the
skill's `runner/`).

## Check it was built from the source

Rebuild it from the commit it came from and compare. The build is
deterministic, so the result is byte-identical:

```
git clone https://github.com/ChampPhil/build-software-factory
cd build-software-factory && git checkout <commit>
npm ci
node runner/scripts/bundle.mjs /tmp/rebuilt
diff -r skill/runner /tmp/rebuilt
```

No output from `diff` means the shipped runner is exactly the source at that
commit. The repository's CI runs this same comparison on every pull request
and fails if they differ. `skill/RUNNER_PIN` holds the repository and the
version of this release, written in the same commit as the release itself.