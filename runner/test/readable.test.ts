import { describe, it, expect } from "vitest";
import { judgeReadable, modelRewriter, parseJudged, readableLines } from "../src/lib/readable.js";

const reply = (text: string) => async () => ({ text, tokensIn: 1, tokensOut: 1 });

describe("judging text for the reader", () => {
  it("reads a verdict, and rejects an answer that gives no reason for a no", () => {
    expect(parseJudged('{"ok": true, "reason": ""}')).toEqual({ ok: true, reason: "" });
    expect(parseJudged('{"ok": false, "reason": "it starts from a table name."}')?.ok).toBe(false);
    expect(parseJudged('{"ok": false}')).toBeNull();
    expect(parseJudged("sure")).toBeNull();
  });

  it("fails open: with no model, or a broken answer, the text is shown", async () => {
    expect((await judgeReadable(null, "a summary", "text")).ok).toBe(true);
    expect((await judgeReadable(reply("???"), "a summary", "text")).ok).toBe(true);
    expect((await judgeReadable(async () => null, "a summary", "text")).ok).toBe(true);
  });

  it("sends a text that did not pass back to its writer once, and keeps the first when the second is no better", async () => {
    const seen: string[] = [];
    const no = async (system: string) => {
      seen.push(system.split("\n")[0]!);
      return system.startsWith("You rewrite lines")
        ? { text: '{"lines": ["Still about SOME_SETTING."]}', tokensIn: 1, tokensOut: 1 }
        : { text: '{"ok": false, "reason": "it starts from a setting name."}', tokensIn: 1, tokensOut: 1 };
    };
    const out = await readableLines(no, modelRewriter(no), "a summary", "The summary", ["SOME_SETTING is now read."]);
    expect(out.lines).toEqual(["SOME_SETTING is now read."]);
    expect(out.note).toMatch(/may be hard to follow: it starts from a setting name/);
  });

  it("uses the second try when it passes", async () => {
    let n = 0;
    const model = async (system: string) => {
      if (system.startsWith("You rewrite lines")) return { text: '{"lines": ["The reports page has a CSV button."]}', tokensIn: 1, tokensOut: 1 };
      n += 1;
      return { text: n === 1 ? '{"ok": false, "reason": "it starts from a setting name."}' : '{"ok": true, "reason": ""}', tokensIn: 1, tokensOut: 1 };
    };
    const out = await readableLines(model, modelRewriter(model), "a summary", "The summary", ["SOME_SETTING is now read."]);
    expect(out.lines).toEqual(["The reports page has a CSV button."]);
    expect(out.note).toMatch(/written again, starting from what you see/);
  });
});

describe("writing text again to fit", () => {
  it("asks again once when the first rewrite is still over, then gives up without cutting", async () => {
    const rewriter = modelRewriter(reply("z".repeat(500)))!;
    expect(await rewriter.shorter("x".repeat(600), 200, "Summary line 1")).toBeNull();
    const ok = modelRewriter(reply("short"))!;
    expect(await ok.shorter("x".repeat(600), 200, "Summary line 1")).toBe("short");
  });

  it("joins lines only when the answer really has fewer", async () => {
    expect(await modelRewriter(reply('{"lines": ["a", "b", "c"]}'))!.fewer(["1", "2", "3", "4"], 3, "The summary")).toEqual(["a", "b", "c"]);
    expect(await modelRewriter(reply('{"lines": ["a", "b", "c", "d"]}'))!.fewer(["1", "2", "3", "4"], 3, "The summary")).toBeNull();
    expect(modelRewriter(null)).toBeNull();
  });
});
