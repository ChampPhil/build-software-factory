#!/usr/bin/env node
// Copies the files the installer puts into a user's repo into the skill folder,
// so the skill installs and runs without the rest of this repository.
//
//   node scripts/bundle-skill.mjs [OUT_DIR]      (default: skill/assets)
//
// Why this exists: `npx skills add ChampPhil/build-software-factory` copies
// only the skill's own folder (skill/) onto the user's machine. The installer
// (skill/scripts/install-factory.mjs) used to read templates/ and rules/ from
// the repository root, which that copy does not have, so a skill installed that
// way failed on its first script with "missing templates/definition". The
// sources of truth stay where they are (the templates are tested and compiled
// in place); this script writes the copy the skill carries, the same way
// runner/scripts/bundle.mjs writes skill/runner.
//
// The output is deterministic (plain file copies, sorted, nothing stamped with
// a time), so CI can rebuild it into a scratch folder and diff it against the
// committed copy. A difference means someone changed a template and forgot to
// run `npm run bundle:skill`.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Which repository folder becomes which folder inside the bundle.
 *
 * Each pair is [folder in this repository, folder under the output directory].
 * The installer's PLAN names the bundle-side folders, so a name changed here has
 * to change there too (a test installs from a skill-only copy to catch that).
 */
export const BUNDLE = [
  ["templates/definition", "definition"],
  ["templates/guardrails", "guardrails"],
  ["templates/issue-forms", "issue-forms"],
  ["templates/workflows", "workflows"],
  ["templates/compiled", "compiled"],
  ["templates/bsf", "bsf"],
  ["templates/aw", "aw"],
  ["templates/agent-block", "agent-block"],
  ["templates/runner-pin", "runner-pin"],
  ["rules", "rules"],
];

/**
 * Writes the bundle.
 *
 * out: the directory to write into. It is emptied first, so a file removed from
 *   a template does not linger in the bundle.
 * root: the repository to read from. Defaults to this repository; tests pass a
 *   scratch copy.
 * Returns the number of files written. Throws if a source folder is missing,
 *   because a bundle with a hole in it installs a factory with a hole in it.
 */
export function bundleSkill(out, root = repo) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  let count = 0;
  for (const [from, to] of BUNDLE) {
    const src = join(root, from);
    if (!existsSync(src)) throw new Error(`cannot bundle the skill: ${from} is missing`);
    cpSync(src, join(out, to), { recursive: true });
    count += countFiles(join(out, to));
  }
  // The release notes travel with the skill, for the upgrade pull request's body.
  if (existsSync(join(root, "CHANGELOG.md"))) {
    cpSync(join(root, "CHANGELOG.md"), join(out, "CHANGELOG.md"));
    count++;
  }
  writeFileSync(join(out, "MANIFEST"), manifest(out, join(root, "skill/runner")));
  return count + 1;
}

/** Which bundle folders the installer copies into a repository, and where. */
export const INSTALLED = [
  ["definition", ".factory/definition"],
  ["guardrails", ".factory/guardrails"],
  ["rules", ".factory/rules"],
  ["issue-forms", ".github/ISSUE_TEMPLATE"],
  ["workflows", ".github/workflows"],
  ["compiled", ".github/workflows"],
  ["bsf", ".github/bsf"],
  ["aw", ".github/aw"],
];

/**
 * `<sha256>  <installed path>` for every file a release installs, line endings
 * normalised. An upgrade pull request is checked against the released copy.
 * The packed runner is checked by the tree digest in VERSION instead, and the
 * runner pin by rebuilding it from its template.
 */
export function manifest(assets, runner) {
  const lines = new Map();
  const add = (path, file) => lines.set(path, createHash("sha256").update(readFileSync(file).toString("latin1").replace(/\r\n/g, "\n"), "latin1").digest("hex"));
  const walk = (dir, rel, to) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), r, to);
      else add(`${to}/${r}`, join(dir, e.name));
    }
  };
  for (const [from, to] of INSTALLED) if (existsSync(join(assets, from))) walk(join(assets, from), "", to);
  for (const f of ["bsf", "bsf.cmd", "VERSION"]) if (existsSync(join(runner, f))) add(`.factory/bin/${f}`, join(runner, f));
  return [...lines.keys()].sort().map((p) => `${lines.get(p)}  ${p}\n`).join("");
}

/** Counts the files under a directory, descending into folders. */
function countFiles(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(join(dir, e.name)) : 1;
  return n;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? join(repo, "skill/assets"));
  console.log(`bundled ${bundleSkill(out)} file(s) into ${out}`);
}
