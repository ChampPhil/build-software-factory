import { readFileSync } from "node:fs";
import type { Pipeline, PolicyConfig } from "@bsf/shared";

export type IssueEvent = { readonly message: string; readonly pipeline?: Pipeline } | { readonly skip: string };

/** The request labels that choose a pipeline. The dashboard's request form adds them. */
export const PIPELINE_BY_LABEL: Readonly<Record<string, Pipeline>> = {
  "factory:harden": "hardening",
  "factory:tidy": "gardening",
};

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
    issue?: Author & { title?: string; pull_request?: unknown; labels?: readonly ({ readonly name?: string } | string)[] };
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
  const text = (source.body || payload.issue?.title || "").trim();
  if (!text) return { skip: "The message is empty." };
  // The title and labels are part of the request: a label can say which kind of work it is.
  const title = (payload.issue?.title ?? "").trim();
  const labels = (payload.issue?.labels ?? []).map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean);
  const pipeline = labels.map((l) => PIPELINE_BY_LABEL[l]).find((p) => p !== undefined);
  const header = [
    ...(title && title !== text ? [`Issue title: ${title}`] : []),
    ...(labels.length > 0 ? [`Issue labels: ${labels.join(", ")}`] : []),
    ...(pipeline ? [`The labels say this is ${pipeline} work, so it goes to the ${pipeline} pipeline.`] : []),
  ];
  return { message: header.length > 0 ? `${header.join("\n")}\n\n${text}` : text, ...(pipeline ? { pipeline } : {}) };
}
