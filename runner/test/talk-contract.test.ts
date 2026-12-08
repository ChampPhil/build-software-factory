import { describe, expect, it } from "vitest";
import { FACTORY_MARKER } from "../src/commands/brainstorm.js";
import { summaryComment } from "../src/commands/talk-agreement.js";
import { renderTalk } from "../src/commands/talk-comment.js";
import { TALK_DEFAULTS } from "../src/commands/talk-run.js";
import { changes, lastAsked, openSummary, parseTalk, presence, talkLimit, unanswered, type Summary } from "../../dashboard/lib/talk.js";
import type { IssueComment } from "../../dashboard/lib/questions.js";

const at = "2026-12-04T10:00:00.000Z";
const now = new Date("2026-12-04T10:01:00.000Z");
let id = 0;
const bot = (body: string): IssueComment => ({ id: ++id, body, created_at: at, user: { login: "factory[bot]", type: "Bot" } });
const person = (body: string, login = "maya"): IssueComment => ({ id: ++id, body, created_at: at, user: { login, type: "User" } });

const steps = [
  { kind: "tool" as const, text: "Reading `app/orders.ts`" },
  { kind: "thought" as const, text: "Refunds are rows of their own -- with their own date." },
];
const v1: Summary = { version: 1, at, build: "A date filter on order history.", promises: ["Last 30 days shows only those orders."], decisions: ["Refunds show on their own date"], left_out: ["Export"] };
const v2: Summary = { ...v1, version: 2, promises: ["Any two days narrow the list."], decisions: [...v1.decisions, "The range is kept in the address"], left_out: [] };

describe("reading what the runner writes", () => {
  it("reads a message while it is written: its trail, the words so far, and no caret", () => {
    const [item] = parseTalk(renderTalk({ steps, text: "Two things decide this", done: false }).map(bot));
    expect(item).toMatchObject({ kind: "factory", writing: true, text: "Two things decide this", steps });
    expect(parseTalk(renderTalk({ steps, text: "", done: false }).map(bot))[0]).toMatchObject({ text: "", writing: true });
  });

  it("reads a finished message, and joins one that runs over two comments", () => {
    const long = Array.from({ length: 4000 }, (_, i) => `Line ${i} of a long answer.`).join("\n");
    const bodies = renderTalk({ steps, text: long, done: true });
    expect(bodies.length).toBeGreaterThan(1);
    const items = parseTalk(bodies.map(bot));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ writing: false, text: long });
  });

  it("reads a summary, a reply and an agreement, and leaves the status comment out", () => {
    const items = parseTalk([
      bot("<!-- bsf:status:wi-0001 -->\n**Now:** Talking it through"),
      bot(summaryComment("wi-0001", v1, FACTORY_MARKER)),
      person("Keep the export in."),
      bot(summaryComment("wi-0001", v2, FACTORY_MARKER)),
      person("/agree v2"),
    ]);
    expect(items.map((x) => x.kind)).toEqual(["summary", "person", "summary", "act"]);
    expect(items[0]).toMatchObject({ summary: { version: 1, promises: v1.promises, decisions: v1.decisions, left_out: v1.left_out } });
    expect(items[3]).toMatchObject({ act: "agree", version: 2, by: "maya", note: "" });
  });

  it("knows the last thing asked, and whether a summary still waits", () => {
    const proposed = parseTalk([bot(summaryComment("wi-0001", v1, FACTORY_MARKER))]);
    expect(openSummary(proposed)?.version).toBe(1);
    expect(lastAsked(proposed)).toContain(v1.build);
    expect(openSummary([...proposed, ...parseTalk([person("no")])])).toBeNull();
  });

  it("holds a summary back while a reply to it has no whole answer", () => {
    const replied = parseTalk([bot(summaryComment("wi-0001", v1, FACTORY_MARKER)), person("Not quite")]);
    expect(unanswered(replied)).toBe(true);
    expect(unanswered([...replied, ...parseTalk(renderTalk({ steps, text: "", done: false }).map(bot))])).toBe(true);
    expect(unanswered([...replied, ...parseTalk(renderTalk({ steps, text: "It means this.", done: true }).map(bot))])).toBe(false);
  });

  it("says what changed between two versions", () => {
    expect(changes(v1, v2)).toEqual(["New promise: Any two days narrow the list.", "No longer promised: Last 30 days shows only those orders.", "Now decided: The range is kept in the address", "Back in: Export"]);
  });
});

describe("the presence line", () => {
  const waiting = { state: "waiting" as const };

  it("names what is being read while a message has no words yet", () => {
    const items = parseTalk(renderTalk({ steps: [steps[0]!], text: "", done: false }).map(bot));
    expect(presence({ items, transcript: waiting, listening: true, now })).toEqual({ tone: "live", text: "Reading app/orders.ts" });
  });

  it("tells waiting from paused, and says a reply wakes it", () => {
    const items = parseTalk(renderTalk({ steps: [], text: "Which?", done: true }).map(bot));
    expect(presence({ items, transcript: waiting, listening: true, now }).tone).toBe("wait");
    expect(presence({ items, transcript: { state: "parked" }, listening: false, now })).toMatchObject({ tone: "paused" });
    expect(presence({ items: [...items, ...parseTalk([person("That one")])], transcript: { state: "parked" }, listening: false, now }).text).toContain("Waking up");
  });

  it("ends once it is agreed", () => {
    expect(presence({ items: [], transcript: { state: "agreed", agreed: { version: 1, by: "maya", at } }, listening: false, now }).tone).toBe("done");
  });
});

describe("the allowance", () => {
  it("is read from the factory's settings", () => {
    expect(talkLimit("limits:\n  runs: 3\n  brainstorm_usd: 1.5\n")).toBe(1.5);
    expect(talkLimit("limits:\n  runs: 3\n")).toBe(TALK_DEFAULTS.limitUsd);
    expect(talkLimit(null)).toBeNull();
  });
});
