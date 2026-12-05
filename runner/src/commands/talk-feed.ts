import { FACTORY_MARKER } from "./brainstorm.js";
import { SUMMARY_MARK_START } from "./talk-agreement.js";
import { DATA_OPEN, TEXT_CLOSE, TEXT_OPEN } from "./talk-comment.js";

/**
 * The conversation as lines for a terminal, from the issue's comments. A line
 * has a key, so a watcher prints it once; a line still being written is left
 * out until it is whole.
 */

export interface FeedComment {
  readonly id: number;
  readonly body?: string | null;
  readonly user?: { readonly login?: string; readonly type?: string } | null;
}

export interface FeedLine {
  readonly key: string;
  readonly text: string;
}

function steps(body: string): { state: string; steps: { kind: string; text: string }[] } | null {
  const i = body.indexOf(DATA_OPEN);
  if (i < 0) return null;
  const end = body.indexOf(" -->", i);
  try {
    return JSON.parse(body.slice(i + DATA_OPEN.length, end)) as { state: string; steps: { kind: string; text: string }[] };
  } catch {
    return null;
  }
}

function said(body: string): string {
  const i = body.indexOf(TEXT_OPEN);
  const j = body.lastIndexOf(TEXT_CLOSE);
  return i < 0 || j < i ? "" : body.slice(i + TEXT_OPEN.length, j).trim();
}

export function conversationFeed(comments: readonly FeedComment[]): FeedLine[] {
  const out: FeedLine[] = [];
  let writing = false;
  for (const c of comments) {
    const body = (c.body ?? "").replace(/\r\n/g, "\n");
    if (body.startsWith(FACTORY_MARKER) && body.includes(TEXT_OPEN)) {
      const data = steps(body);
      if (data !== null) writing = data.state === "writing";
      const list = data?.steps ?? [];
      // The last thought is still growing while the message is.
      const whole = writing && list.at(-1)?.kind === "thought" ? list.slice(0, -1) : list;
      whole.forEach((s, i) => out.push({ key: `${c.id}:s${i}:${s.text}`, text: `  · ${s.text.replace(/`/g, "")}` }));
      const text = said(body).replace(/ ▍$/, "");
      if (text === "_Writing…_") continue;
      const lines = text.split("\n");
      (writing ? lines.slice(0, -1) : lines).forEach((l, i) => {
        if (l.trim() !== "") out.push({ key: `${c.id}:t${i}`, text: `factory  ${l}` });
      });
    } else if (body.includes(SUMMARY_MARK_START)) {
      body
        .split("\n")
        .filter((l) => l.trim() !== "" && !l.startsWith("<!--"))
        .forEach((l, i) => out.push({ key: `${c.id}:m${i}`, text: `summary  ${l}` }));
    } else if (!body.includes("<!-- bsf:") && c.user?.type !== "Bot") {
      const first = body.trim().split("\n")[0] ?? "";
      if (first !== "") out.push({ key: `${c.id}:p`, text: `@${c.user?.login ?? "someone"}  ${first}` });
    }
  }
  return out;
}
