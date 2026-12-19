// Two separate choices at setup: learn from past coding sessions once, and keep learning
// from them with the local hook. The hook must never read what came before it was turned on.
import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEMEX_VERSION } from "../src/local/memex-bin.js";
import {
  learnFromPastSessions,
  renderLocalCorrections,
  syncMemexCorrections,
  writeLocalConsents,
  type CapturedCorrection,
} from "../src/local/memex-sync.js";

const OLD = "2026-01-05T10:00:00.000Z";
const NEW = "2026-06-05T10:00:00.000Z";
const OLD_RULE = "No, that's wrong. Never use toFixed for money, always use formatMoney() instead.";
const NEW_RULE = "No, don't do that. Never call the payments API from the browser, always go through the server.";

/** A stand-in memex in a throwaway home: two sessions, one said long ago and one said recently. */
function fakeHome(): { home: string; repo: string } {
  const home = mkdtempSync(join(tmpdir(), "bsf-memex-home-"));
  const repo = mkdtempSync(join(tmpdir(), "bsf-memex-repo-"));
  const dir = join(home, ".config", "bsf", "memex", MEMEX_VERSION);
  mkdirSync(dir, { recursive: true });
  const session = (at: string, text: string) => JSON.stringify({ messages: [{ role: "user", content: text, timestamp: at }] });
  const script = [
    "#!/bin/sh",
    'for a in "$@"; do last="$a"; done',
    `case "$*" in`,
    `  *--version*) echo "memex ${MEMEX_VERSION}" ;;`,
    `  *" index"*) exit 0 ;;`,
    `  *" sessions "*) echo '${JSON.stringify([{ id: "s-new", updated_at: NEW }, { id: "s-old", updated_at: OLD }])}' ;;`,
    `  *"session s-old"*) echo '${session(OLD, OLD_RULE).replace(/'/g, "'\\''")}' ;;`,
    `  *"session s-new"*) echo '${session(NEW, NEW_RULE).replace(/'/g, "'\\''")}' ;;`,
    "esac",
  ].join("\n");
  const bin = join(dir, "memex");
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return { home, repo };
}

// The stand-in is a shell script, which Windows cannot run as memex.exe.
const posixOnly = it.skipIf(process.platform === "win32");

describe("learning from past coding sessions", () => {
  posixOnly("reads every past session once, with no hook and no consent file, in one upload", async () => {
    const { home, repo } = fakeHome();
    const uploads: (readonly CapturedCorrection[])[] = [];
    const res = await learnFromPastSessions({ repo: "o/r", repoPath: repo, home, onCapture: async (recs) => { uploads.push(recs); } });
    expect(res.skippedReason).toBeUndefined();
    expect(res.captured).toBe(2);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.map((r) => r.text).join(" ")).toContain("formatMoney");

    // Run again: what was already recorded is not sent twice.
    const again = await learnFromPastSessions({ repo: "o/r", repoPath: repo, home, onCapture: async (recs) => { uploads.push(recs); } });
    expect(again.captured).toBe(0);
    expect(uploads).toHaveLength(1);
  });

  posixOnly("a failed upload marks nothing sent, so the next try sends it all", async () => {
    const { home, repo } = fakeHome();
    const failed = await learnFromPastSessions({ repo: "o/r", repoPath: repo, home, onCapture: async () => { throw new Error("offline"); } });
    expect(failed.captured).toBe(0);
    const retry = await learnFromPastSessions({ repo: "o/r", repoPath: repo, home, onCapture: async () => {} });
    expect(retry.captured).toBe(2);
  });
});

describe("the keep-learning hook", () => {
  posixOnly("reads only what was said after it was turned on", async () => {
    const { home, repo } = fakeHome();
    writeLocalConsents([{ repo: "o/r", repoPath: repo, allowPublic: false, withChecks: false, installedAt: "2026-03-01T00:00:00.000Z" }], home);
    const uploads: (readonly CapturedCorrection[])[] = [];
    const res = await syncMemexCorrections({ repo: "o/r", repoPath: repo, home, force: true, onCapture: async (recs) => { uploads.push(recs); } });
    expect(res.captured).toBe(1);
    expect(uploads[0]!.map((r) => r.text).join(" ")).toContain("payments API");
    expect(uploads[0]!.map((r) => r.text).join(" ")).not.toContain("formatMoney");
  });

  it("does nothing for a checkout nobody turned it on for", async () => {
    const home = mkdtempSync(join(tmpdir(), "bsf-memex-home-"));
    const res = await syncMemexCorrections({ repo: "o/r", repoPath: tmpdir(), home, onCapture: async () => {} });
    expect(res.skippedReason).toBe("not consented");
  });
});

describe("what setup reads back", () => {
  it("lists only corrections from coding sessions, one per line", () => {
    const text = renderLocalCorrections([
      { kind: "local_hook", at: OLD, text: "Never use toFixed.\nUse formatMoney()." },
      { kind: "pr_review", at: NEW, text: "a review comment" },
    ]);
    expect(text).toContain("1 correction(s)");
    expect(text).toContain("[2026-01-05] Never use toFixed. / Use formatMoney().");
    expect(text).not.toContain("review comment");
  });

  it("says plainly when there are none", () => {
    expect(renderLocalCorrections([])).toBe("No corrections from past coding sessions were found.");
  });
});
