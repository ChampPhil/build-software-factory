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
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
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
  ["templates/aw", "aw"],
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
  return count;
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
