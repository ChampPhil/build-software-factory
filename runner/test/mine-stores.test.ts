import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  encodeClaudeProject,
  encodeCursorProject,
  lastAgentTurn,
  locateSessions,
  memexAsset,
  openingFromTranscript,
  userTurnsFromTranscript,
  visibleUserText,
} from "../src/commands/mine-stores.js";

describe("project folder encoding", () => {
  it("collapses Cursor punctuation and keeps Claude's separate hyphens", () => {
    const windows = String.raw`C:\Users\pgv20\Documents\vibecoding_for_marketing`;
    expect(encodeCursorProject(windows)).toBe("C-Users-pgv20-Documents-vibecoding-for-marketing");
    expect(encodeClaudeProject(windows)).toBe("C--Users-pgv20-Documents-vibecoding-for-marketing");
  });

  it("encodes a hyphenated name, a unix path, and a path with a space the same way for every repo", () => {
    expect(encodeCursorProject("/home/p/build-software-factory")).toBe("home-p-build-software-factory");
    expect(encodeClaudeProject("/home/p/build-software-factory")).toBe("-home-p-build-software-factory");
    expect(encodeCursorProject("/srv/apps/my_service")).toBe("srv-apps-my-service");
    expect(encodeClaudeProject("/srv/apps/my_service")).toBe("-srv-apps-my-service");
    expect(encodeCursorProject("/work/My App")).toBe("work-My-App");
    expect(encodeClaudeProject(String.raw`D:\Work\My App`)).toBe("D--Work-My-App");
  });

  it("ignores a trailing slash and a Windows long-path prefix", () => {
    expect(encodeCursorProject("/home/p/app/")).toBe(encodeCursorProject("/home/p/app"));
    expect(encodeClaudeProject("\\\\?\\C:\\Work\\app")).toBe(encodeClaudeProject("C:\\Work\\app"));
  });
});

describe("locateSessions", () => {
  it("matches a folder case-insensitively and ignores a different checkout", () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-stores-"));
    const repo = join(home, "work", "demo_app");
    const other = join(home, "work", "other-app");
    mkdirSync(repo, { recursive: true });
    mkdirSync(other, { recursive: true });
    const cursorSlug = encodeCursorProject(repo).toLowerCase();
    const cursorDir = join(home, ".cursor", "projects", cursorSlug, "agent-transcripts", "cursor-session");
    mkdirSync(cursorDir, { recursive: true });
    writeFileSync(
      join(cursorDir, "cursor-session.jsonl"),
      JSON.stringify({
        role: "user",
        message: { content: [{ type: "text", text: "<user_query>no, don't mock the database</user_query>" }] },
      }) + "\n",
    );
    // A subagent log sits beside the chat. It is the agent's own delegation,
    // not another session the person had, so it is not listed.
    const sub = join(cursorDir, "subagents");
    mkdirSync(sub, { recursive: true });
    writeFileSync(
      join(sub, "child.jsonl"),
      JSON.stringify({ role: "user", message: { content: "no, don't count a subagent" } }) + "\n",
    );
    const otherDir = join(home, ".claude", "projects", encodeClaudeProject(other));
    mkdirSync(otherDir, { recursive: true });
    writeFileSync(
      join(otherDir, "other.jsonl"),
      JSON.stringify({ type: "user", message: { role: "user", content: "no, don't touch the other repo" } }) + "\n",
    );
    const claudeDir = join(home, ".claude", "projects", encodeClaudeProject(repo));
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(
      join(claudeDir, "claude-session.jsonl"),
      JSON.stringify({ type: "user", message: { role: "user", content: "always use the api client" } }) + "\n",
    );

    const look = locateSessions(repo, { home, platform: "win32" });
    expect(look.sessions).toHaveLength(2);
    const sources = look.sessions.map((s) => s.source).sort();
    expect(sources).toEqual(["claude", "cursor"]);
    expect(look.sessions.some((s) => s.session === "child")).toBe(false);
    expect(look.sessions.every((s) => !s.file.includes("other-app") && !s.file.includes(encodeClaudeProject(other)))).toBe(true);
    const cursor = look.sessions.find((s) => s.source === "cursor")!;
    expect(userTurnsFromTranscript(cursor.file)).toEqual(["no, don't mock the database"]);
    expect(openingFromTranscript(cursor.file)).toBe("no, don't mock the database");
  });

  it("names both folders when neither exists", () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-stores-"));
    const repo = join(home, "nothing_here");
    const look = locateSessions(repo, { home });
    expect(look.sessions).toHaveLength(0);
    expect(look.lookedIn.some((p) => p.includes(encodeCursorProject(repo)))).toBe(true);
    expect(look.lookedIn.some((p) => p.includes(encodeClaudeProject(repo)))).toBe(true);
  });
});

describe("lastAgentTurn", () => {
  const write = (lines: readonly unknown[]): string => {
    const file = join(mkdtempSync(join(tmpdir(), "bsf-prior-turn-")), "t.jsonl");
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    return file;
  };

  it("reads the agent's own last turn, not a tool result or the person's own words", () => {
    const file = write([
      { type: "user", message: { role: "user", content: "mock the client" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "I'll mock the database client." }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_result", content: "ran a command" }] } },
    ]);
    expect(lastAgentTurn(file)).toBe("I'll mock the database client.");
  });

  it("is null when the file has no assistant turn, cannot be read, or does not exist", () => {
    expect(lastAgentTurn(write([{ type: "user", message: { role: "user", content: "hello" } }]))).toBeNull();
    expect(lastAgentTurn(join(mkdtempSync(join(tmpdir(), "bsf-prior-turn-")), "missing.jsonl"))).toBeNull();
  });

  it("tolerates a torn last line", () => {
    const file = write([{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }]);
    appendFileSync(file, '{"type":"assistant",');
    expect(lastAgentTurn(file)).toBe("done");
  });

  it("cuts a long turn to size", () => {
    const file = write([{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(5000) }] } }]);
    expect(lastAgentTurn(file)?.length).toBe(2000);
  });
});

describe("visibleUserText", () => {
  it("unwraps a Cursor user_query and drops the timestamp line", () => {
    const raw = "<timestamp>Monday</timestamp>\n<user_query>\nfix the total\n</user_query>";
    expect(visibleUserText(raw)).toBe("fix the total");
  });
});

describe("memexAsset", () => {
  it("has a pinned archive for the systems the factory installs on", () => {
    expect(memexAsset("win32", "x64")?.file).toBe("memex-0.36.0-windows-x86_64.zip");
    expect(memexAsset("linux", "x64")?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(memexAsset("linux", "arm64")?.file).toContain("linux-arm64");
    expect(memexAsset("darwin", "arm64")?.file).toContain("macos-arm64");
    expect(memexAsset("darwin", "x64")).toBeNull();
  });
});
