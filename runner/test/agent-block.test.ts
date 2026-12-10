import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BLOCK_BEGIN,
  BLOCK_END,
  applyBlock,
  describeBlockWrite,
  fileForHarness,
  removeBlock,
  renderBlock,
  stripAgentBlock,
  writeBlock,
} from "../src/commands/agent-block.js";
import { ALWAYS, budgetVerdict, scanProse } from "../src/commands/repo-prose.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const NOTE = readFileSync(join(ROOT, "templates/agent-block/always-read-block.md"), "utf8");

const roots: string[] = [];
function repoWith(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "agent-block-"));
  roots.push(root);
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return root;
}
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("the note's words", () => {
  it("say the four things a coding agent must learn", () => {
    expect(NOTE).toMatch(/software factory/i);
    expect(NOTE).toContain("build-software-factory");
    expect(NOTE).toMatch(/here, on this computer, or handed to the factory/);
    expect(NOTE).toContain(".factory/guardrails/GUARDRAILS.md");
  });

  // The person opens AGENTS.md and reads this, so none of the factory's
  // internal names may be in it (plan part 11).
  const JARGON: readonly RegExp[] = [
    /guardrails\.yaml/i, /\bbaselines?\b/i, /TLA\+/, /\bLean\b/, /\bSARIF\b/i, /\bsemgrep\b/i, /\bgh aw\b/i,
    /\bdata ref\b/i, /\bwork items?\b/i, /\bsurfaces?\b/i, /\bpromises?\b/i, /\bverifiers?\b/i, /\bgates?\b/i,
    /\bratchets?\b/i, /\bpipelines?\b/i,
  ];
  it.each(JARGON.map((re) => [String(re), re] as const))("does not use %s", (_name, re) => {
    expect(NOTE).not.toMatch(re);
    expect(BLOCK_BEGIN).not.toMatch(re);
  });

  it("is short, because every byte of it is read on every run and counts against the prose budget", () => {
    expect(Buffer.byteLength(renderBlock(NOTE))).toBeLessThan(1_200);
  });
});

describe("applying the note", () => {
  it("adds it after the owner's own words, which stay as they were", () => {
    const out = applyBlock("# Rules\n\nUse tabs.\n", NOTE);
    expect(out.startsWith("# Rules\n\nUse tabs.\n\n")).toBe(true);
    expect(out).toContain(BLOCK_BEGIN);
    expect(out.endsWith(`${BLOCK_END}\n`)).toBe(true);
  });

  it("writes an empty file as the note alone", () => {
    expect(applyBlock("", NOTE)).toBe(renderBlock(NOTE));
  });

  it("replaces what is between the markers on an upgrade and nothing else", () => {
    const old = applyBlock("# Rules\n", "old words");
    const after = `${old}\n## Later\n\nMore.\n`;
    const next = applyBlock(after, NOTE);
    expect(next).not.toContain("old words");
    expect(next.startsWith("# Rules\n\n")).toBe(true);
    expect(next.endsWith("\n## Later\n\nMore.\n")).toBe(true);
    expect(next.split(BLOCK_END).length).toBe(2);
  });

  it("changes nothing the second time, so an upgrade with the same note makes no diff", () => {
    const once = applyBlock("# Rules\n", NOTE);
    expect(applyBlock(once, NOTE)).toBe(once);
    const noNewline = applyBlock("# Rules", NOTE);
    expect(applyBlock(noNewline, NOTE)).toBe(noNewline);
  });

  it("keeps a file's Windows line endings", () => {
    const out = applyBlock("# Rules\r\n\r\nUse tabs.\r\n", NOTE);
    expect(out.replace(/\r\n/g, "")).not.toContain("\n");
    expect(applyBlock(out, NOTE)).toBe(out);
  });

  it("takes the note out again, leaving the owner's words", () => {
    const original = "# Rules\n\nUse tabs.\n";
    expect(removeBlock(applyBlock(original, NOTE))).toBe(original);
    expect(removeBlock(original)).toBe(original);
  });

  it("tells uninstall to delete a file that was only the note", () => {
    expect(stripAgentBlock(renderBlock(NOTE))).toEqual({ text: null, removed: true });
    expect(stripAgentBlock("# Rules\n")).toEqual({ text: "# Rules\n", removed: false });
    expect(stripAgentBlock(applyBlock("# Rules\n", NOTE))).toEqual({ text: "# Rules\n", removed: true });
  });
});

describe("where the note goes", () => {
  it("goes in every always-read file the repo has, and only those", () => {
    const root = repoWith({ "AGENTS.md": "# a\n", "CLAUDE.md": "@AGENTS.md\n", ".github/copilot-instructions.md": "x\n", "CONTRIBUTING.md": "# c\n" });
    const w = writeBlock(root, NOTE, "AGENTS.md");
    expect(w.created).toBeNull();
    expect([...w.changed].sort()).toEqual([".github/copilot-instructions.md", "AGENTS.md", "CLAUDE.md"]);
    for (const f of w.changed) expect(readFileSync(join(root, f), "utf8")).toContain(BLOCK_BEGIN);
    expect(readFileSync(join(root, "CONTRIBUTING.md"), "utf8")).toBe("# c\n");
  });

  it("uses the one list the prose budget uses", () => {
    const root = repoWith(Object.fromEntries(ALWAYS.map((f) => [f, "x\n"])));
    expect([...writeBlock(root, NOTE, "AGENTS.md").changed].sort()).toEqual([...ALWAYS].sort());
  });

  it("creates the file the running harness reads when the repo has none", () => {
    const root = repoWith({ "README.md": "# r\n" });
    const w = writeBlock(root, NOTE, "CLAUDE.md");
    expect(w.created).toBe("CLAUDE.md");
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe(renderBlock(NOTE));
    expect(existsSync(join(root, "AGENTS.md"))).toBe(false);
  });

  it("leaves a file the note would push past the prose budget, and uses a file of its own (the first install's pull request failed on this)", () => {
    const big = "# rules\n" + "word ".repeat(3500);
    const root = repoWith({ "AGENTS.md": big });
    const w = writeBlock(root, NOTE, "CLAUDE.md");
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(big);
    expect(w.created).toBe("CLAUDE.md");
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe(renderBlock(NOTE));
  });

  it("writes nothing on a dry run, and says what it would do", () => {
    const root = repoWith({ "AGENTS.md": "# a\n" });
    const w = writeBlock(root, NOTE, "AGENTS.md", true);
    expect(w.changed).toEqual(["AGENTS.md"]);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe("# a\n");
    expect(describeBlockWrite(w, true)).toMatch(/^would add a short note/);
  });

  it("says it is already there on the second run", () => {
    const root = repoWith({ "AGENTS.md": "# a\n" });
    writeBlock(root, NOTE, "AGENTS.md");
    const again = writeBlock(root, NOTE, "AGENTS.md");
    expect(again.changed).toEqual([]);
    expect(describeBlockWrite(again)).toContain("already in AGENTS.md");
  });

  it("picks the file by harness: Claude Code, Gemini CLI, then the shared one", () => {
    expect(fileForHarness({ CLAUDECODE: "1" })).toBe("CLAUDE.md");
    expect(fileForHarness({ GEMINI_CLI: "1" })).toBe("GEMINI.md");
    expect(fileForHarness({})).toBe("AGENTS.md");
  });
});

describe("the note counts against the prose budget", () => {
  it("is part of the file's size, so the budget sees it", () => {
    const root = repoWith({ "AGENTS.md": "# a\n" });
    const before = scanProse(root).docs[0]!.bytes;
    writeBlock(root, NOTE, "AGENTS.md");
    expect(scanProse(root).docs[0]!.bytes).toBe(before + Buffer.byteLength("\n" + renderBlock(NOTE)));
  });

  it("makes a file near the cap fail when the install pushes it over", () => {
    const root = repoWith({ "AGENTS.md": "x".repeat(1_000) });
    const prior = { "AGENTS.md": 1_000 };
    writeBlock(root, NOTE, "AGENTS.md");
    const grown = budgetVerdict(scanProse(root), 1_100, prior, { "AGENTS.md": scanProse(root).docs[0]!.bytes });
    expect(grown.ok).toBe(false);
    expect(grown.over[0]?.path).toBe("AGENTS.md");
  });

  it("does not count an upgrade that swaps the note for one of the same size as growth", () => {
    const root = repoWith({ "AGENTS.md": "x".repeat(2_000) });
    writeBlock(root, NOTE, "AGENTS.md");
    const size = scanProse(root).docs[0]!.bytes;
    writeBlock(root, NOTE, "AGENTS.md");
    expect(scanProse(root).docs[0]!.bytes).toBe(size);
    expect(budgetVerdict(scanProse(root), 1_000, { "AGENTS.md": size }, { "AGENTS.md": size }).ok).toBe(true);
  });
});
