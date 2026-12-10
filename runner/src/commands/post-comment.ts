import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { GitHub } from "../lib/github.js";

/**
 * `bsf comment <n> (--body TEXT | --body-file FILE)`, `bsf retry <n> [--why TEXT]`
 * and `bsf dispatch <n>`.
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

/** What the ledger says about open work. */
export interface OpenWork {
  readonly open: readonly { readonly work_item: string; readonly status: string; readonly pr?: number | null; readonly source_ref?: string | null }[];
}

function openItemFor(ledger: OpenWork, n: number): OpenWork["open"][number] | null {
  return ledger.open.find((o) => o.source_ref === `#${n}` || o.pr === n) ?? null;
}

/** What `/retry` on this issue or PR will do, said before it is posted. */
export function retryForecast(ledger: OpenWork, n: number, issue: { readonly state: string; readonly isPull: boolean }): string {
  const item = openItemFor(ledger, n);
  if (item !== null) {
    if (item.status === "escalated" && typeof item.pr === "number" && item.pr > 0) {
      return `#${n} is ${item.work_item}, stopped with pull request #${item.pr} open: the factory checks that change again, or hands it back to the builder if the checks rejected it.`;
    }
    if (item.status === "escalated") return `#${n} is ${item.work_item}, stopped: the factory takes it up again from the first attempt.`;
    if (item.status === "in_conversation") return `#${n} is ${item.work_item}, being talked through: a paused or failed conversation picks up again.`;
    if (item.status === "needs_info") return `#${n} is ${item.work_item}, waiting on an answer: put the answer in --why and it carries on with it.`;
    return `#${n} is ${item.work_item}, ${item.status.replace(/_/g, " ")}: it has not stopped, so the factory will say so and change nothing.`;
  }
  if (issue.isPull) return `#${n} is a pull request with no open work item: the factory will refuse, and say so.`;
  if (issue.state !== "open") return `#${n} is closed with no open work item: the factory will refuse. Reopen it first.`;
  return `#${n} has no open work item: it starts again as a new request.`;
}

/** The work item `bsf dispatch <n>` may start now, or why not. */
export function dispatchTarget(ledger: OpenWork, n: number): { readonly workItem: string } | { readonly why: string } {
  const item = openItemFor(ledger, n);
  if (item === null) return { why: `#${n} has no open work item: bsf retry ${n} starts it again` };
  if (item.status === "in_conversation") return { why: `${item.work_item} is being talked through: it starts when the summary is agreed to (comment /agree on #${n})` };
  if (item.status !== "queued") return { why: `${item.work_item} is ${item.status.replace(/_/g, " ")}, not queued${item.status === "escalated" ? `: bsf retry ${n} hands it back` : ""}` };
  return { workItem: item.work_item };
}

/** The text of a `/retry` comment: the command alone on its first line, then why. */
export function retryBody(why: string | undefined): string {
  const reason = (why ?? "").trim();
  return reason === "" ? "/retry" : `/retry\n\n${reason}`;
}

export async function postComment(gh: Pick<GitHub, "send" | "repo">, n: number, body: string): Promise<string> {
  if (body.trim() === "") throw new Error("the comment is empty");
  const r = await gh.send<{ html_url?: string } | null>("POST", `repos/${gh.repo}/issues/${n}/comments`, { body });
  return r?.html_url ?? `https://github.com/${gh.repo}/issues/${n}`;
}

/** Reads `--body` or `--body-file` (use `-` for stdin). */
export function bodyFrom(args: Readonly<Record<string, string | boolean>>): string | null {
  if (typeof args["body"] === "string") return args["body"];
  const file = args["body-file"];
  if (typeof file === "string") return readFileSync(file === "-" ? 0 : file, "utf8");
  return null;
}
