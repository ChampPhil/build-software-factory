import { readFileSync } from "node:fs";
import type { PolicyConfig } from "@bsf/shared";

export type IssueEvent = { readonly message: string } | { readonly skip: string };

interface Author {
  readonly body?: string | null;
  readonly author_association?: string;
  readonly user?: { readonly type?: string };
}

/**
 * What an issue or issue-comment event asks the Chief of Staff to do.
 * Anyone can comment on a public repository, so only the roles the policy trusts get an answer.
 * Returns null for every other event.
 */
export function readIssueEvent(env: NodeJS.ProcessEnv, policy: PolicyConfig): IssueEvent | null {
  const name = env["GITHUB_EVENT_NAME"];
  if (name !== "issues" && name !== "issue_comment") return null;
  const file = env["GITHUB_EVENT_PATH"];
  if (!file) return { skip: "The event details are missing." };
  const payload = JSON.parse(readFileSync(file, "utf8")) as {
    action?: string;
    issue?: Author & { title?: string; pull_request?: unknown };
    comment?: Author;
  };
  if (payload.issue?.pull_request) return { skip: "Pull request comments are handled by the review flow." };
  const wanted = name === "issues" ? "opened" : "created";
  if (payload.action !== wanted) return { skip: `Nothing to answer for a "${payload.action}" event.` };
  const source = name === "issues" ? payload.issue : payload.comment;
  if (source?.user?.type === "Bot") return { skip: "Bots are not answered." };
  const trusted: readonly string[] = policy.trust.associations;
  if (!source?.author_association || !trusted.includes(source.author_association)) {
    return { skip: "The author is not one of the people this factory takes requests from." };
  }
  const message = (source.body || payload.issue?.title || "").trim();
  return message ? { message } : { skip: "The message is empty." };
}
