# Verifying the runner

The skill ships `runner/`, which setup copies into a repository as
`.factory/bin/`. It holds a launcher (`bsf` for macOS and Linux, `bsf.cmd`
for Windows), `VERSION`, and `runner.tgz`. This page says what is in the
archive and how anyone can check it, without trusting the skill's word.

## What `runner.tgz` is

A gzipped tar with three things in it and nothing else:

- `bsf.mjs`: an ordinary, unminified bundle of the runner's TypeScript
  source (`runner/src/` in this repository) and its npm dependencies, made
  by esbuild. It is readable JavaScript.
- `schema/`: the JSON schemas the runner validates files against.
- `vendor/gh-aw/`: a few gh-aw helper scripts (`.cjs`), copied unchanged.
  Its `COMMIT` file names the gh-aw commit they came from.

It is a `.tgz` for one reason. A linter, formatter or type checker that
walks the repository (`eslint .`, `tsc`, `prettier --check .`) would
otherwise read the bundled JavaScript and fail the repository's own CI. The
first install on a real repository did exactly that. No tool reads inside an
archive. It is not packed to keep anyone from reading it.

## Read it

```
mkdir /tmp/bsf-read && tar -xzf .factory/bin/runner.tgz -C /tmp/bsf-read
```

The launcher (`bsf`, or `bsf.cmd` on Windows) does the same into a temp
folder, once per version, and runs `bsf.mjs` with `node`. It does nothing
else: it makes no network call and installs nothing.

## Check it was built from the source

`VERSION` holds the package version and the first 12 hex characters of the
archive's SHA-256:

```
cat .factory/bin/VERSION
sha256sum .factory/bin/runner.tgz | cut -c1-12
```

The two must match. To check the archive against the source, rebuild it from
the commit it came from and compare. The build is deterministic (sorted
names, fixed times and owners, gzip without a timestamp), so the result is
byte-identical. It needs GNU `tar`, so run it on Linux or in WSL:

```
git clone https://github.com/ChampPhil/build-software-factory
cd build-software-factory && git checkout <commit>
npm ci
node runner/scripts/bundle.mjs /tmp/rebuilt
diff -r skill/runner /tmp/rebuilt
```

No output from `diff` means the shipped runner is exactly the source at that
commit. The repository's CI runs this same comparison on every pull request
and fails if they differ. `skill/RUNNER_PIN` names the commit and tag of the
released runner that upgrade pull requests move a repository to.
