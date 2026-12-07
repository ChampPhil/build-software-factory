/**
 * Purpose
 * -------
 * The one plug-in point for reading a chat transcript. A harness (Claude Code,
 * Cursor, anything new) is one adapter: given one parsed record from its
 * session file, say who wrote it and how sure the adapter is.
 *
 * Key terms
 * ---------
 * Author: who wrote the message. `person` is the human; `harness` is text the
 *   tool injected under the user role (notifications, reminders, context);
 *   `tool` is a tool result; `agent` is another agent (a subagent, a sidechain).
 * Confidence: `marked` means the harness itself flagged it (a field or wrapper
 *   the harness writes on purpose); `inferred` means no flag, and the adapter
 *   judged from shape or a backstop tag list; `unknown` means the adapter
 *   cannot tell. Mining uses a message as the person's only when it is
 *   `person` and `marked`. A record the adapter does not recognise must come
 *   back as `unknown` or `null`, never as the person.
 *
 * What this file does not do
 * --------------------------
 * It does not decide what is a correction. It only says whose words they are.
 */

export type Author = "person" | "harness" | "tool" | "agent";
export type Confidence = "marked" | "inferred" | "unknown";

/** One message from a transcript, labelled with who wrote it. */
export interface Turn {
  readonly text: string;
  readonly author: Author;
  readonly confidence: Confidence;
}

/** What an adapter says about one record. `text` is optional: omit it to use the shared text extractor. */
export interface Attribution {
  readonly author: Author;
  readonly confidence: Confidence;
  readonly text?: string;
}

export interface HarnessAdapter {
  /** Short name, for messages and tests. */
  readonly id: string;
  /** Who wrote this record, or null when the record is not a chat message (metadata, assistant output). */
  attribute(record: Record<string, unknown>): Attribution | null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/** Text of a message in the common shapes (`message.content`, `content`, `text`), tool results excluded. */
export function pullText(rec: Record<string, unknown>): string | null {
  const message = asRecord(rec["message"]);
  const content = message?.["content"] ?? rec["content"] ?? rec["text"];
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push(part);
      continue;
    }
    const item = asRecord(part);
    if (item === null || item["type"] === "tool_result") continue;
    if (typeof item["text"] === "string") parts.push(item["text"]);
  }
  return parts.length === 0 ? null : parts.join("\n");
}

/** True when the message content is only tool results. */
export function isAllToolResults(rec: Record<string, unknown>): boolean {
  const content = asRecord(rec["message"])?.["content"];
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((v) => asRecord(v)?.["type"] === "tool_result")
  );
}

/** The record's role, from `role`, `message.role` or `type`. Assistant wins. */
export function roleOf(rec: Record<string, unknown>): "user" | "assistant" | null {
  const message = asRecord(rec["message"]);
  if (rec["role"] === "assistant" || message?.["role"] === "assistant") return "assistant";
  if (rec["role"] === "user" || message?.["role"] === "user" || rec["type"] === "user") return "user";
  return null;
}

/**
 * Remove whole injected blocks `<tag>...</tag>` for the given tag names.
 * Returns the remaining text and whether anything was removed.
 */
export function stripBlocks(text: string, tags: readonly string[]): { text: string; removed: boolean } {
  let out = text;
  let removed = false;
  for (const tag of tags) {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, "gi");
    const next = out.replace(re, "");
    if (next !== out) removed = true;
    out = next;
  }
  return { text: out.trim(), removed };
}
