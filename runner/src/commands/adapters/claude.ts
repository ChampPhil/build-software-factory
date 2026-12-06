import { asRecord, isAllToolResults, pullText, roleOf, stripBlocks, type Attribution, type HarnessAdapter } from "./types.js";

/**
 * Claude Code transcripts. Real markers first: `isMeta` (the harness wrote it),
 * `isSidechain` / `agentId` (a subagent), tool-result content, `userType`.
 * The tag list is a backstop for injected text that carries no flag, kept short
 * on purpose.
 */
const CLAUDE_INJECTED_TAGS: readonly string[] = [
  "task-notification",
  "system-reminder",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "local-command-stderr",
];

export const claudeAdapter: HarnessAdapter = {
  id: "claude",
  attribute(rec): Attribution | null {
    if (roleOf(rec) !== "user") return null;
    if (isAllToolResults(rec) || rec["toolUseResult"] !== undefined) {
      return { author: "tool", confidence: "marked" };
    }
    if (rec["isSidechain"] === true || typeof rec["agentId"] === "string") {
      return { author: "agent", confidence: "marked" };
    }
    if (rec["isMeta"] === true || rec["isCompactSummary"] === true) {
      return { author: "harness", confidence: "marked" };
    }
    const text = pullText(rec);
    if (text === null) return null;
    const { text: rest, removed } = stripBlocks(text, CLAUDE_INJECTED_TAGS);
    if (removed && rest === "") return { author: "harness", confidence: "inferred" };
    if (/^\s*(?:\[Request interrupted|Caveat: The messages below)/.test(rest)) {
      return { author: "harness", confidence: "inferred" };
    }
    // `userType: "external"` is what Claude Code writes for a human's message.
    const marked = rec["userType"] === "external" && asRecord(rec["message"]) !== null;
    return { author: "person", confidence: marked ? "marked" : "inferred", text: rest };
  },
};
