/**
 * skill-person-text.test.ts — what the person reads during setup is plain.
 *
 * The first message is a pitch, and its buzzwords are deliberate. Every message
 * after it is for someone who has never heard of a software factory, so it
 * carries none of the factory's inner words. The messages are marked in the
 * skill, so this test can read exactly them and nothing else:
 *
 *   <!-- say: name -->
 *   > the words, as a quote
 *   <!-- /say -->
 *
 * What it holds:
 *   - the markers are balanced, and inside a block every line is a quote;
 *   - no quote sits outside a block, so a new message cannot slip past the test;
 *   - every moment the plan lists has a message;
 *   - no message names a thing from the factory's insides;
 *   - the money question the setup state machine asks is word for word the one
 *     the skill dictates, and the questions that machine puts to the person are
 *     as plain as the rest;
 *   - no sentence is too long to take in on one read.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MONEY_QUESTION, STEP_SPECS } from "../src/commands/setup-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SKILL_DIR = join(ROOT, "skill");

/** Every markdown file whose messages the person reads. */
function files(): { readonly name: string; readonly lines: readonly string[] }[] {
  const refs = readdirSync(join(SKILL_DIR, "references")).filter((n) => n.endsWith(".md")).sort();
  return ["SKILL.md", ...refs.map((n) => `references/${n}`)].map((name) => ({
    name,
    lines: readFileSync(join(SKILL_DIR, name), "utf8").split(/\r?\n/),
  }));
}

interface Block {
  readonly file: string;
  readonly name: string;
  readonly line: number;
  readonly text: string;
}

const OPEN = /^<!-- say: ([a-z0-9-]+) -->$/;
const CLOSE = /^<!-- \/say -->$/;

/** The marked messages in one file, plus every problem with how they are marked. */
function read(file: { readonly name: string; readonly lines: readonly string[] }): { blocks: Block[]; problems: string[] } {
  const blocks: Block[] = [];
  const problems: string[] = [];
  let open: { name: string; line: number; body: string[] } | null = null;
  let fenced = false;
  file.lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    const where = `${file.name}:${i + 1}`;
    if (open === null && /^\s*```/.test(line)) fenced = !fenced;
    const opens = OPEN.exec(line);
    if (opens !== null) {
      if (open !== null) problems.push(`${where}: a message opens inside the message "${open.name}"`);
      open = { name: opens[1] ?? "", line: i + 1, body: [] };
      return;
    }
    if (CLOSE.test(line)) {
      if (open === null) problems.push(`${where}: a message closes that was never opened`);
      else blocks.push({ file: file.name, name: open.name, line: open.line, text: open.body.join("\n") });
      open = null;
      return;
    }
    if (open !== null) {
      if (!/^>/.test(line)) problems.push(`${where}: inside the message "${open.name}", every line must be a quote (start with ">")`);
      else open.body.push(line.replace(/^>\s?/, ""));
    } else if (!fenced && /^>/.test(line)) {
      problems.push(`${where}: a quote outside a marked message. Mark it with <!-- say: name --> so it is tested, or do not quote it`);
    }
  });
  if (open !== null) problems.push(`${file.name}:${(open as { line: number }).line}: the message "${(open as { name: string }).name}" is never closed`);
  return { blocks, problems };
}

/** What the person must never read: the factory's inner words, each with why. */
const BANNED: readonly (readonly [string, RegExp])[] = [
  ["a file name from the factory (guardrails.yaml)", /guardrails\.ya?ml/i],
  ["baselines", /\bbaselines?\b/i],
  ["TLA+", /\bTLA\+?/],
  ["Lean, the proof tool", /\bLean\b/],
  ["SARIF", /\bsarif\b/i],
  ["semgrep", /\bsemgrep\b/i],
  ["gh aw", /\bgh[ -]aw\b/i],
  ["data ref", /\bdata refs?\b/i],
  ["work item", /\bwork items?\b/i],
  ["surface", /\bsurfaces?\b/i],
  ["promise", /\bpromises?\b/i],
  ["verifier", /\bverifiers?\b/i],
  ["gate", /\bgates?\b/i],
  ["ratchet", /\bratchet\b/i],
  ["pipeline", /\bpipelines?\b/i],
  ["a path inside .factory/", /\.factory\//],
  ["a phase number", /\bphase \d/i],
];

/** Every moment after the pitch that has a plain script. */
const MOMENTS = [
  "start-reading", "session-consent", "start-private-copy", "boot-start",
  "boot-failed-app-start", "boot-failed-sign-in", "boot-failed-page", "boot-failed-tests", "boot-passed",
  "start-guardrails", "guardrail-intro", "guardrails-built", "clash", "estimate", "money-question",
  "start-cleanup", "cleanup-pr", "runtime-broken", "cleanup-done",
  "start-define", "start-records", "start-switch-on", "finished",
] as const;

/** The most words one sentence may have and still be taken in on one read. */
const LONGEST_SENTENCE = 45;

const all = files().map((f) => ({ file: f, ...read(f) }));
const blocks = all.flatMap((a) => a.blocks);

/** A block's text with its gaps and code marks left in, and spaces made plain. */
const plain = (t: string): string => t.replace(/\s+/g, " ").trim();

describe("the messages the person reads are marked, and the marking holds", () => {
  it("has balanced markers, and a quote only inside a marked message", () => {
    expect(all.flatMap((a) => a.problems)).toEqual([]);
  });

  it("has a message for every moment, and each name is used once", () => {
    const names = blocks.map((b) => b.name);
    for (const moment of MOMENTS) expect(names, `the message ${moment}`).toContain(moment);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it("has the two questions asked at the start marked, and the pitch not marked", () => {
    const names = blocks.map((b) => b.name);
    expect(names).toContain("merge-question");
    expect(names).toContain("hook-question");
    const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");
    const pitch = skill.slice(skill.indexOf("## Your first message"), skill.indexOf("## After they say yes"));
    expect(pitch).toContain("Would you like to set up your autonomous software factory?");
    expect(pitch).not.toContain("<!-- say");
    expect(pitch).not.toMatch(/^>/m);
  });
});

describe("no message names a thing from the factory's insides", () => {
  for (const [what, pattern] of BANNED) {
    it(`never says ${what}`, () => {
      const found = blocks.filter((b) => pattern.test(b.text)).map((b) => `${b.file}:${b.line} (${b.name})`);
      expect(found).toEqual([]);
    });
  }

  it("keeps the pitch out of it: its buzzwords are deliberate and unmarked", () => {
    const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");
    expect(skill).toContain("supercharges how");
  });

  it("is as plain in the questions the setup state machine puts to the person", () => {
    const asked = [
      MONEY_QUESTION,
      ...STEP_SPECS.flatMap((s) => (s.gateQuestion === undefined ? [] : [s.gateQuestion({ autoMerge: "on" }), s.gateQuestion({ autoMerge: "off" }), s.gateQuestion({})])),
    ];
    expect(asked.length).toBeGreaterThanOrEqual(3);
    const found = asked.flatMap((q) => BANNED.filter(([, pattern]) => pattern.test(q)).map(([what]) => `${what}: ${q.slice(0, 60)}`));
    expect(found).toEqual([]);
  });

  it("asks the money question in the skill in the same words as the setup state machine", () => {
    const said = blocks.find((b) => b.name === "money-question");
    expect(said).toBeDefined();
    expect(plain(said?.text ?? "")).toBe(plain(MONEY_QUESTION));
  });
});

describe("every message can be taken in on one read", () => {
  it("keeps each sentence short", () => {
    const long: string[] = [];
    for (const b of blocks) {
      const sentences = plain(b.text).split(/(?<=[.?!])\s+(?=[A-Z<"])/);
      for (const s of sentences) {
        const words = s.split(" ").length;
        if (words > LONGEST_SENTENCE) long.push(`${b.file}:${b.line} (${b.name}): ${words} words: ${s.slice(0, 70)}`);
      }
    }
    expect(long).toEqual([]);
  });

  it("says what the person can do, or that they need do nothing, in the messages that start a part", () => {
    for (const name of ["start-reading", "start-private-copy", "start-guardrails", "start-define"]) {
      const b = blocks.find((x) => x.name === name);
      expect(b?.text ?? "", name).toMatch(/do not need to do anything|You do not need to/i);
    }
  });
});
