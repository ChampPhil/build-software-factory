/**
 * Claude Code's stream-json log, as plain lines a person can follow.
 *
 * gh-aw writes the agent's stream to `/tmp/gh-aw/agent-stdio.log` as it runs,
 * mixed with the firewall's own startup lines. Each tool call and each thing
 * the agent says becomes one short line through a fixed mapping: no model is
 * involved, so it costs nothing and cannot make anything up. Spend is not read
 * from here; the stream's own usage undercounts output about ninefold, and the
 * API proxy's metering is exact (see `awf-cost.ts`).
 */

import { budgetRefusal, dollars } from "./budget-stop.js";

/** How the last line of a step stopped at its cap begins. */
export const BUDGET_DONE = "Stopped on budget";

export type ActivityKind = "tool" | "say" | "result" | "error" | "done" | "phase";

export interface Activity {
  readonly kind: ActivityKind;
  readonly text: string;
  /** The tool's name, for an icon. */
  readonly tool?: string;
}

const MAX = 140;

function clip(text: string, max = MAX): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : `${one.slice(0, max - 1)}…`;
}

/** Paths as the person knows them: the repository's, not the container's. */
export function shortPath(p: string): string {
  return p
    .replace(/^\/home\/runner\/work\/[^/]+\/[^/]+\//, "")
    .replace(/^\/workspace\//, "")
    .replace(/^\/tmp\/gh-aw\/agent\/bsf\//, "factory: ")
    .replace(/^\/tmp\/gh-aw\/agent\//, "factory: ");
}

function firstWords(command: string, n = 8): string {
  const line = command.split("\n").find((l) => l.trim() !== "" && !l.trim().startsWith("#")) ?? command;
  const words = line.trim().split(/\s+/);
  return clip(words.slice(0, n).join(" ") + (words.length > n ? " …" : ""));
}

const SAFE_OUTPUT: Readonly<Record<string, string>> = {
  noop: "Finishing up",
  add_comment: "Posting a comment",
  create_pull_request: "Opening the pull request",
  push_to_pull_request_branch: "Pushing to the pull request",
  add_labels: "Labelling the issue",
  close_issue: "Closing the issue",
  report_incomplete: "Reporting it could not finish",
  upload_artifact: "Uploading files",
};

/** One tool call, in words. */
export function describeTool(name: string, input: Record<string, unknown>): string {
  const s = (k: string): string => (typeof input[k] === "string" ? input[k] : "");
  switch (name) {
    case "Bash": {
      const d = s("description");
      return d !== "" ? clip(d) : `Running ${firstWords(s("command"))}`;
    }
    case "Read":
      return `Reading ${shortPath(s("file_path"))}`;
    case "Edit":
    case "MultiEdit":
      return `Editing ${shortPath(s("file_path"))}`;
    case "Write":
      return `Writing ${shortPath(s("file_path"))}`;
    case "Grep":
      return clip(`Searching for "${s("pattern")}"`);
    case "Glob":
      return clip(`Finding ${s("pattern")}`);
    case "WebFetch":
      return clip(`Reading ${s("url")}`);
    case "WebSearch":
      return clip(`Searching the web for "${s("query")}"`);
    case "TodoWrite":
      return "Updating its plan";
    case "Task":
    case "Agent":
      return clip(`Handing off: ${s("description")}`);
    default: {
      const so = /^mcp__safeoutputs__(.+)$/.exec(name);
      if (so?.[1] !== undefined) return SAFE_OUTPUT[so[1]] ?? `Handing over ${so[1].replace(/_/g, " ")}`;
      const pw = /^mcp__playwright__browser_(.+)$/.exec(name);
      if (pw?.[1] !== undefined) return `Browser: ${pw[1].replace(/_/g, " ")}`;
      return `Using ${name.replace(/^mcp__/, "").replace(/__/g, ": ")}`;
    }
  }
}

/** A test runner's summary line, if the output has one. */
export function testSummary(output: string): string | null {
  const failed = /(\d+)\s+(?:failed|failing|failures?)\b/i.exec(output)?.[1];
  const passed = /(\d+)\s+(?:passed|passing)\b/i.exec(output)?.[1];
  if (failed === undefined && passed === undefined) return null;
  const parts = [failed !== undefined && failed !== "0" ? `${failed} failed` : null, passed !== undefined ? `${passed} passed` : null].filter(
    (p): p is string => p !== null,
  );
  return parts.length === 0 ? null : `tests: ${parts.join(", ")}`;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === "object" && c !== null && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("\n");
  return "";
}

/**
 * The activity in some new lines of the log. Lines that are not stream JSON
 * (the firewall's own output, a line cut mid-write) are skipped.
 */
export function activityFrom(text: string): readonly Activity[] {
  const out: Activity[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let ev: { type?: string; subtype?: string; is_error?: boolean; result?: unknown; message?: { content?: unknown } };
    try {
      ev = JSON.parse(t) as typeof ev;
    } catch {
      continue;
    }
    if (ev.type === "result") {
      const capped = ev.is_error === true && typeof ev.result === "string" ? budgetRefusal(ev.result) : null;
      out.push({
        kind: "done",
        text: capped !== null
          ? `${BUDGET_DONE}: it reached its cap of ${dollars(capped.cap_usd)} (spent ${dollars(capped.spent_usd)})`
          : ev.subtype === "success" && ev.is_error !== true ? "Finished" : "Stopped without finishing",
      });
      continue;
    }
    const content = ev.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content as Record<string, unknown>[]) {
      if (ev.type === "assistant" && c["type"] === "tool_use" && typeof c["name"] === "string") {
        out.push({ kind: "tool", tool: c["name"], text: describeTool(c["name"], (c["input"] ?? {}) as Record<string, unknown>) });
      } else if (ev.type === "assistant" && c["type"] === "text" && typeof c["text"] === "string" && c["text"].trim() !== "") {
        // The proxy's refusal at the cap reads as a failed sign-in; the result line says what it was.
        if (budgetRefusal(c["text"]) !== null) continue;
        const first = c["text"].trim().split(/(?<=[.!?])\s|\n/)[0] ?? "";
        out.push({ kind: "say", text: clip(first) });
      } else if (ev.type === "user" && c["type"] === "tool_result") {
        const body = resultText(c["content"]);
        const tests = testSummary(body);
        if (tests !== null) out.push({ kind: "result", text: tests });
        else if (c["is_error"] === true) out.push({ kind: "error", text: clip(`failed: ${body.split("\n").find((l) => l.trim() !== "") ?? "no output"}`) });
      }
    }
  }
  return out;
}
