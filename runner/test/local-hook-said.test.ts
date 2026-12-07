import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { forgetSaid, readSaid, recordSaid, saidPath, type SaidLine } from "../src/commands/local-hook.js";

const line = (text: string, over: Partial<SaidLine> = {}): SaidLine => ({
  at: "2026-12-01T10:00:00Z",
  agent: "claude-code",
  session: "s1",
  folder: "/work/r",
  text,
  ...over,
});

const fresh = (): string => join(mkdtempSync(join(tmpdir(), "bsf-said-")), "said", "o_r.jsonl");

describe("the private copy of what a person typed", () => {
  it("keeps one file per repository, under the person's own home and nowhere else", () => {
    const home = "/home/me";
    expect(saidPath("owner/name", home).replace(/\\/g, "/")).toBe("/home/me/.cache/bsf/said/owner_name.jsonl");
    expect(saidPath("a/b", home)).not.toBe(saidPath("a/c", home));
  });

  it("saves every message exactly as typed, oldest first", () => {
    const file = fresh();
    recordSaid(file, line("no, don't mock the database"));
    recordSaid(file, line("  add a spinner\nto the button  ", { session: "s2" }));
    expect(readSaid(file).map((l) => l.text)).toEqual(["no, don't mock the database", "  add a spinner\nto the button  "]);
    expect(readSaid(file)[1]).toMatchObject({ agent: "claude-code", session: "s2", folder: "/work/r" });
  });

  it("saves nothing for an empty message and never throws", () => {
    const file = fresh();
    recordSaid(file, line("   "));
    expect(readSaid(file)).toEqual([]);
    // A path that cannot be written to must not break a session.
    expect(() => recordSaid(join(file, "x", "\0bad"), line("hello"))).not.toThrow();
  });

  it("reads past a damaged line and returns nothing for a missing file", () => {
    const file = fresh();
    recordSaid(file, line("first"));
    writeFileSync(file, `${readFileSync(file, "utf8")}{"text": "torn\n${JSON.stringify(line("last"))}\n`);
    expect(readSaid(file).map((l) => l.text)).toEqual(["first", "last"]);
    expect(readSaid(join(file, "..", "nope.jsonl"))).toEqual([]);
  });

  it("is readable only by its owner where the system supports that", () => {
    if (process.platform === "win32") return;
    const file = fresh();
    recordSaid(file, line("private"));
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  it("can be deleted by the person", () => {
    const file = fresh();
    recordSaid(file, line("gone soon"));
    expect(forgetSaid(file)).toBe(true);
    expect(readSaid(file)).toEqual([]);
    expect(forgetSaid(file)).toBe(false);
  });
});
