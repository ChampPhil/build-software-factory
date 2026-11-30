import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureMemex, locateSessions, openingFromTranscript } from "../src/commands/mine-stores.js";

/**
 * An example checkout on this computer, used because both Claude Code and
 * Cursor have already written transcripts for it. The reader does not treat
 * this path as special: `locateSessions` is the same function every repo uses.
 * The test is skipped where those folders are absent, which is every CI run
 * and any other machine.
 */
const EXAMPLE = join(homedir(), "Documents", "vibecoding_for_marketing");
const present = existsSync(EXAMPLE);

function memexSession(binary: string, session: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      ["session", session, "--format", "json"],
      { maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err !== null) reject(new Error((stderr || err.message).slice(0, 500)));
        else resolve(stdout);
      },
    );
  });
}

describe("example checkout on this machine", () => {
  it.skipIf(!present)("finds Cursor and Claude Code sessions and no other checkout", () => {
    const look = locateSessions(EXAMPLE);
    const cursor = look.sessions.filter((s) => s.source === "cursor");
    const claude = look.sessions.filter((s) => s.source === "claude");
    expect(cursor.length).toBeGreaterThan(0);
    expect(claude.length).toBeGreaterThan(0);
    for (const session of look.sessions) {
      const file = session.file.toLowerCase();
      expect(file).toContain("vibecoding-for-marketing");
      expect(file).not.toContain("build-software-factory");
    }
    expect(openingFromTranscript(cursor[0]!.file).length).toBeGreaterThan(0);
    expect(openingFromTranscript(claude[0]!.file).length).toBeGreaterThan(0);
  });

  it.skipIf(!present)("pinned memex reads one Cursor session and one Claude Code session", async () => {
    const look = locateSessions(EXAMPLE);
    const binary = await ensureMemex();
    for (const source of ["cursor", "claude"] as const) {
      const session = look.sessions.find((s) => s.source === source);
      expect(session, source).toBeDefined();
      const out = await memexSession(binary, session!.session);
      expect(out.length).toBeGreaterThan(0);
    }
  }, 180_000);
});
