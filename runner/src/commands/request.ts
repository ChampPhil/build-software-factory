/**
 * `bsf request --title T --body B [--kind K]`: file a request with the factory
 * from a person's own computer.
 *
 * It opens an issue, the same as filling in a request form. The issue is where
 * the request lives: the factory asks its questions there and the person
 * answers there. A request with no issue had nowhere for either. A question
 * told the person to reply in a comment, and there was nothing to comment on.
 */

import type { GitHub } from "../lib/github.js";

/** What a person may ask for. The factory reads the kind from the start of the title, as the request forms do. */
export const REQUEST_KINDS = ["feature", "bug", "tidy", "harden"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

const PREFIX: Record<RequestKind, string> = { feature: "[Feature]", bug: "[Bug]", tidy: "[Tidy]", harden: "[Harden]" };

/** The title the factory reads, with the kind in front unless the person already wrote it there. */
export function requestTitle(title: string, kind: RequestKind | undefined): string {
  const t = title.trim();
  if (kind === undefined) return t;
  const prefix = PREFIX[kind];
  return t.toLowerCase().startsWith(prefix.toLowerCase()) ? t : `${prefix} ${t}`;
}

export interface RequestInputs {
  readonly title: string;
  readonly body?: string;
}

/** The inputs of the intake workflow, or what is wrong in plain words. */
export function requestInputs(
  title: string | boolean | undefined,
  body: string | boolean | undefined,
  kind: string | boolean | undefined,
): { readonly ok: RequestInputs } | { readonly why: string } {
  if (typeof title !== "string" || title.trim() === "") {
    return { why: "A request needs a title: a few words that say what you want done. Use --title \"...\"." };
  }
  if (kind !== undefined && (typeof kind !== "string" || !(REQUEST_KINDS as readonly string[]).includes(kind))) {
    return { why: `The kind has to be one of: ${REQUEST_KINDS.join(", ")}. Leave it out and the factory works it out.` };
  }
  const text = typeof body === "string" ? body.trim() : "";
  return {
    ok: {
      title: requestTitle(title, kind as RequestKind | undefined),
      ...(text === "" ? {} : { body: text }),
    },
  };
}

/** What the person is told once the request is filed. */
export function sentMessage(issue: { readonly number: number; readonly url: string }): string {
  return [
    `Your request is filed as #${issue.number}: ${issue.url}`,
    "The factory reads new requests within a minute or two.",
    "If it has a question, it asks on that page, and you answer there in a comment.",
    `To follow it as it is built, run: bsf watch ${issue.number}`,
    "When it is ready, the factory opens a pull request for you to look at.",
  ].join("\n");
}

export interface RequestDeps {
  readonly gh: Pick<GitHub, "send" | "repo">;
}

/** File the request as an issue. Returns what to tell the person. */
export async function fileRequest(inputs: RequestInputs, deps: RequestDeps): Promise<string> {
  const made = await deps.gh.send<{ number: number; html_url: string }>("POST", `repos/${deps.gh.repo}/issues`, {
    title: inputs.title,
    ...(inputs.body === undefined ? {} : { body: inputs.body }),
  });
  return sentMessage({ number: made.number, url: made.html_url });
}
