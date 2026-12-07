import { pullText, roleOf, stripBlocks, type Attribution, type HarnessAdapter } from "./types.js";

/**
 * Cursor transcripts. Cursor wraps what the person typed in `<user_query>`;
 * context it adds (attached files, rules, reminders) sits outside that wrapper.
 * So a wrapper means the person, marked. A user message with no wrapper but
 * with Cursor's context tags is unknown and is skipped. A bare message with no
 * wrapper and no tags is unknown too: only the wrapper proves it is the person.
 */
const CURSOR_CONTEXT_TAGS: readonly string[] = [
  "attached_files",
  "open_and_recently_viewed_files",
  "system_reminder",
  "system-reminder",
  "user_info",
  "project_layout",
  "rules",
  "task-notification",
];

export function unwrapUserQuery(raw: string): string {
  const query = /<user_query>\s*([\s\S]*?)\s*<\/user_query>/.exec(raw);
  const body = query?.[1] ?? raw;
  return body.replace(/<timestamp>[\s\S]*?<\/timestamp>\s*/g, "").trim();
}

export const cursorAdapter: HarnessAdapter = {
  id: "cursor",
  attribute(rec): Attribution | null {
    if (roleOf(rec) !== "user") return null;
    const text = pullText(rec);
    if (text === null) return null;
    if (/<user_query>/.test(text)) {
      return { author: "person", confidence: "marked", text: unwrapUserQuery(text) };
    }
    const { text: rest, removed } = stripBlocks(text, CURSOR_CONTEXT_TAGS);
    if (removed) {
      return rest === ""
        ? { author: "harness", confidence: "inferred" }
        : { author: "person", confidence: "unknown", text: rest };
    }
    // No wrapper and no known context tag: Cursor did not say this is the
    // person's, so it is not used.
    return { author: "person", confidence: "unknown", text: unwrapUserQuery(text) };
  },
};
