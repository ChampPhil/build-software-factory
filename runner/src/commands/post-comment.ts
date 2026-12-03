import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { GitHub } from "../lib/github.js";

/**
 * `bsf comment <n> (--body TEXT | --body-file FILE)` and `bsf retry <n> [--why TEXT]`.
 *
 * Posting a comment through a shell broke on Windows: Git Bash rewrites an
 * argument that starts with `/` into a Windows path, so `/retry` arrived on the
 * issue as `C:/Program Files/Git/retry` and the factory never saw it. These
 * commands send the text through the API, read from an argument or a file and
 * never through a shell, so what is typed is what is posted.
 */

/** owner/name from an origin URL in any of git's forms, or null. */
export function repoFromRemote(url: string): string | null {
  const m = /github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m === null ? null : `${m[1]}/${m[2]}`;
}

/** The repository: `--repo`, then GITHUB_REPOSITORY, then the checkout's origin. */
export function resolveRepo(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, origin: () => string = () => execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" })): string | null {
  if (flag !== undefined && flag !== "") return flag;
  const fromEnv = env["GITHUB_REPOSITORY"];
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  try {
    return repoFromRemote(origin());
  } catch {
    return null;
  }
}

/** An issue or PR number from `19`, `#19` or a GitHub URL ending in it. */
export function numberOf(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const m = /^(?:#?(\d+)|https:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/(\d+)\/?)$/.exec(raw.trim());
  const n = Number(m?.[1] ?? m?.[2] ?? NaN);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** The text of a `/retry` comment: the command alone on its first line, then why. */
export function retryBody(why: string | undefined): string {
  const reason = (why ?? "").trim();
  return reason === "" ? "/retry" : `/retry\n\n${reason}`;
}

export async function postComment(gh: Pick<GitHub, "send" | "repo">, n: number, body: string): Promise<string> {
  if (body.trim() === "") throw new Error("the comment is empty");
  const r = (await gh.send("POST", `repos/${gh.repo}/issues/${n}/comments`, { body })) as { html_url?: string } | null;
  return r?.html_url ?? `https://github.com/${gh.repo}/issues/${n}`;
}

/** Reads `--body` or `--body-file` (use `-` for stdin). */
export function bodyFrom(args: Readonly<Record<string, string | boolean>>): string | null {
  if (typeof args["body"] === "string") return args["body"];
  const file = args["body-file"];
  if (typeof file === "string") return readFileSync(file === "-" ? 0 : file, "utf8");
  return null;
}
