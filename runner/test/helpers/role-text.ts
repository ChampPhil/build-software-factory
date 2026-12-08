import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A role's workflow file and the prompt it imports, read the way a run reads them.
 *
 * A role's prompt is not in its workflow file. The workflow's body is one line,
 * `{{#runtime-import .github/bsf/<file>.md}}`, and gh-aw reads that file when
 * the run starts. In this repository the file is `templates/bsf/<file>.md`.
 * A test that checks what an agent is told reads the prompt through here, so
 * it follows the import instead of assuming where the words are.
 */

function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, "templates")) && existsSync(join(dir, "schema"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}

export const REPO_ROOT = repoRoot();
export const WORKFLOWS_DIR = join(REPO_ROOT, "templates/workflows");
/** Where the prompts are kept; installed into a repository as `.github/bsf/`. */
export const PROMPTS_DIR = join(REPO_ROOT, "templates/bsf");

const lf = (s: string): string => s.replace(/\r\n/g, "\n");
const IMPORT = /\{\{#runtime-import (\.github\/bsf\/[A-Za-z0-9._-]+\.md)\}\}/;

/** A workflow source's name with its `.md`: `scorer` and `factory-role-scorer` both give `factory-role-scorer.md`. */
export function roleFile(name: string): string {
  const base = name.endsWith(".md") ? name.slice(0, -3) : name;
  return `${/^factory-/.test(base) ? base : `factory-role-${base}`}.md`;
}

/** The workflow source as written: settings, steps, and the one import line. */
export function workflowSource(name: string): string {
  return lf(readFileSync(join(WORKFLOWS_DIR, roleFile(name)), "utf8"));
}

/** The text after a workflow source's settings block. */
export function workflowBody(name: string): string {
  const text = workflowSource(name);
  return text.slice(text.indexOf("\n---\n", 4) + 5);
}

/** The prompt file a workflow imports, as the file's name inside `.github/bsf/`, or null when its body imports none. */
export function importedPrompt(name: string): string | null {
  const m = IMPORT.exec(workflowBody(name));
  return m === null ? null : m[1]!.slice(".github/bsf/".length);
}

/** The prompt the agent reads: the imported file's text. Throws when the workflow imports none. */
export function promptOf(name: string): string {
  const file = importedPrompt(name);
  if (file === null) throw new Error(`${roleFile(name)} imports no prompt`);
  return lf(readFileSync(join(PROMPTS_DIR, file), "utf8"));
}

/** Settings, steps and prompt in one string: for a test that looks for a phrase wherever the role says it. */
export function roleText(name: string): string {
  return `${workflowSource(name)}\n${promptOf(name)}`;
}
