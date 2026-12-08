import { asRecord, isAllToolResults, pullText, roleOf, stripBlocks, type Attribution, type HarnessAdapter } from "./types.js";

/**
 * Claude Code transcripts, read strictly.
 *
 * A record is the person's only when Claude Code itself says so. Claude Code
 * writes `turnOrigin: "human"` on a message the person typed, and
 * `userType: "external"` on older files that have no `turnOrigin`. Anything
 * else under the user role is not the person: a summary of an earlier chat, a
 * reminder, a background-task notice, a command echo. A record of a kind this
 * file has never seen is dropped, never guessed at, so a new record type added
 * in a later Claude Code version cannot leak into mining.
 *
 * The tag list below only trims text a reminder appended to a real message.
 */
const CLAUDE_INJECTED_TAGS: readonly string[] = [
  "task-notification",
  "system-reminder",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "local-command-stderr",
  "local-command-caveat",
];

const CONTINUATION = /^\s*This session is being continued from a previous conversation/;
const HARNESS_LEAD = /^\s*(?:\[Request interrupted|Caveat: The messages below)/;

export const claudeAdapter: HarnessAdapter = {
  id: "claude",
  attribute(rec): Attribution | null {
    if (rec["type"] !== "user" || roleOf(rec) !== "user") return null;
    if (isAllToolResults(rec) || rec["toolUseResult"] !== undefined) {
      return { author: "tool", confidence: "marked" };
    }
    if (rec["isSidechain"] === true || typeof rec["agentId"] === "string") {
      return { author: "agent", confidence: "marked" };
    }
    if (rec["isMeta"] === true || rec["isCompactSummary"] === true || rec["isVisibleInTranscriptOnly"] === true) {
      return { author: "harness", confidence: "marked" };
    }
    const origin = rec["turnOrigin"];
    if (origin !== undefined && origin !== "human") {
      // Claude Code's own label for who started this turn, e.g. a task notice.
      return { author: "harness", confidence: "marked" };
    }
    const text = pullText(rec);
    if (text === null) return null;
    const { text: rest, removed } = stripBlocks(text, CLAUDE_INJECTED_TAGS);
    if (removed && rest === "") return { author: "harness", confidence: "inferred" };
    if (CONTINUATION.test(rest) || HARNESS_LEAD.test(rest)) return { author: "harness", confidence: "inferred" };
    // Certain only when Claude Code marked it: the human origin, or the older
    // `userType` flag. A message with neither is not used.
    const certain =
      asRecord(rec["message"]) !== null && (origin === "human" || (origin === undefined && rec["userType"] === "external"));
    return { author: "person", confidence: certain ? "marked" : "unknown", text: rest };
  },
};
