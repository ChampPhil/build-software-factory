import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * The repository's default branch, as one fact read from where it is kept.
 *
 * The factory never guesses a branch name. GitHub says which branch is the
 * default: workflows pass it in `DEFAULT_BRANCH` (from
 * `github.event.repository.default_branch`), every Actions job has GitHub's
 * event file (`GITHUB_EVENT_PATH`) that names it, and a checkout records it in
 * `origin/HEAD`. When neither is there the answer is "not known", and the
 * caller says so, instead of trying `main` and then `master`.
 */

/** The branch GitHub calls the default, or null when this process was not told and the checkout does not say. */
export function knownDefaultBranch(root: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const given = env["DEFAULT_BRANCH"];
  if (given !== undefined && given.trim() !== "") return given.trim();
  const event = env["GITHUB_EVENT_PATH"];
  if (event !== undefined && event !== "") {
    try {
      const named = (JSON.parse(readFileSync(event, "utf8")) as { repository?: { default_branch?: unknown } }).repository?.default_branch;
      if (typeof named === "string" && named.trim() !== "") return named.trim();
    } catch {
      // No readable event file: fall through to the checkout.
    }
  }
  try {
    const head = execFileSync("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return head.startsWith("origin/") ? head.slice("origin/".length) : head === "" ? null : head;
  } catch {
    return null;
  }
}

/**
 * The refs a change can be compared against, best first: the one asked for,
 * the pull request's own base, then the default branch. Never a guessed name.
 */
export function comparisonRefs(root: string, explicit?: string, env: NodeJS.ProcessEnv = process.env): readonly string[] {
  const refs: string[] = [];
  const add = (r: string | undefined | null) => {
    if (r !== undefined && r !== null && r !== "" && !refs.includes(r)) refs.push(r);
  };
  add(explicit);
  const base = env["GITHUB_BASE_REF"];
  if (base !== undefined && base !== "") add(`origin/${base}`);
  const def = knownDefaultBranch(root, env);
  if (def !== null) {
    add(`origin/${def}`);
    add(def);
  }
  return refs;
}
