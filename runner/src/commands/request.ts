/**
 * `bsf request --title T --body B [--kind K]`: file a request with the factory
 * from a person's own computer.
 *
 * It starts the same intake the dashboard starts. Nothing here makes an issue:
 * the factory makes the request's record when it picks the request up, and the
 * pull request is where the work shows. So the command's last words are how to
 * follow it.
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

/** The work items the ledger lists as open, for telling which one a request became. */
export function openItems(ledger: { readonly open: readonly { readonly work_item: string }[] }): ReadonlySet<string> {
  return new Set(ledger.open.map((o) => o.work_item));
}

/** The one item that is new since `before`. With none, or with several (someone else filed too), none can be named. */
export function newItem(before: ReadonlySet<string>, after: ReadonlySet<string>): string | null {
  const fresh = [...after].filter((id) => !before.has(id));
  return fresh.length === 1 ? (fresh[0] as string) : null;
}

/** The page of the factory's intake runs, which shows the request being picked up. */
export function intakePage(repo: string): string {
  return `https://github.com/${repo}/actions/workflows/factory-intake.yml`;
}

/** What the person is told once the request is sent. */
export function sentMessage(repo: string, item: string | null): string {
  const lines = ["Your request is filed. The factory reads new requests within a minute or two."];
  if (item !== null) {
    lines.push(`It is now ${item}. To follow it as it is built, run: bsf watch ${item}`);
  } else {
    lines.push("To see it being picked up, open: " + intakePage(repo));
    lines.push("Once it has started, follow it with: bsf watch <the request's number or name>");
  }
  lines.push("When it is ready, the factory opens a pull request for you to look at.");
  return lines.join("\n");
}

export interface RequestDeps {
  readonly gh: Pick<GitHub, "dispatchWorkflow" | "repo">;
  /** The open work items now. Omitted when the factory's records cannot be read from here. */
  readonly open?: () => Promise<ReadonlySet<string>>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Wait for the factory to pick the request up, in seconds. 0 sends and leaves. */
  readonly waitSeconds?: number;
}

/** Send the request. Returns what to tell the person. */
export async function fileRequest(inputs: RequestInputs, deps: RequestDeps): Promise<string> {
  const before = deps.open === undefined ? null : await deps.open().catch(() => null);
  await deps.gh.dispatchWorkflow("factory-intake.yml", undefined, {
    title: inputs.title,
    ...(inputs.body === undefined ? {} : { body: inputs.body }),
  });
  let item: string | null = null;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const polls = Math.floor((deps.waitSeconds ?? 0) / 5);
  for (let i = 0; before !== null && deps.open !== undefined && item === null && i < polls; i++) {
    await sleep(5_000);
    const after = await deps.open().catch(() => null);
    if (after !== null) item = newItem(before, after);
  }
  return sentMessage(deps.gh.repo, item);
}
