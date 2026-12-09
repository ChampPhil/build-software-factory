import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The live proof keeps its progress in a file so a run that stops (this
 * computer ran out of memory twice) can be continued. These are the parts that
 * need no GitHub: the progress file, which stages are left, and reading a file
 * out of a GitHub answer.
 */
interface State {
  repo: string;
  finished: string[];
  notes: Record<string, unknown>;
}
interface Progress {
  statePath(out: string): string;
  emptyState(repo: string): State;
  readState(file: string, repo: string): State;
  writeState(file: string, state: State): void;
  withFinished(state: State, stage: string): State;
  withNote(state: State, key: string, value: unknown): State;
  stagesToRun(all: string[], state: State): string[];
}
// @ts-expect-error plain JavaScript module with no type declarations
const progress = (await import("../../tests/live/requests/progress.mjs")) as Progress;
// @ts-expect-error plain JavaScript module with no type declarations
const github = (await import("../../tests/live/requests/github.mjs")) as { decodeContents(answer: unknown): string | null };

const STAGES = ["V1-upgrade", "V1-picture", "V1-request", "V1-doctor"];
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bsf-live-progress-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("where the progress is kept", () => {
  it("beside the results file, named for it", () => {
    expect(progress.statePath("out/proof.json")).toBe("out/proof.state.json");
    expect(progress.statePath("proof")).toBe("proof.state.json");
  });
});

describe("the progress file", () => {
  it("is written and read back as it was", () => {
    const file = join(dir, "p.state.json");
    let state = progress.emptyState("o/r");
    state = progress.withNote(progress.withFinished(state, "V1-upgrade"), "issue", 12);
    progress.writeState(file, state);
    expect(progress.readState(file, "o/r")).toEqual({ repo: "o/r", finished: ["V1-upgrade"], notes: { issue: 12 } });
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });

  it("lists a finished stage once, and does not change the state it was given", () => {
    const first = progress.emptyState("o/r");
    const once = progress.withFinished(first, "V1-upgrade");
    expect(progress.withFinished(once, "V1-upgrade").finished).toEqual(["V1-upgrade"]);
    expect(first.finished).toEqual([]);
  });

  it("says in plain words why it cannot be resumed from nothing, from rubbish, or from another repository", () => {
    const file = join(dir, "p.state.json");
    expect(() => progress.readState(file, "o/r")).toThrow(/nothing to resume/);
    writeFileSync(file, "{ not json");
    expect(() => progress.readState(file, "o/r")).toThrow(/not readable/);
    writeFileSync(file, JSON.stringify({ repo: "o/r", finished: "V1-upgrade", notes: {} }));
    expect(() => progress.readState(file, "o/r")).toThrow(/not a progress file/);
    progress.writeState(file, progress.emptyState("other/repo"));
    expect(() => progress.readState(file, "o/r")).toThrow(/belongs to other\/repo, not o\/r/);
    expect(readFileSync(file, "utf8")).toContain("other/repo");
  });
});

describe("which stages are left", () => {
  it("is all of them for a new run", () => {
    expect(progress.stagesToRun(STAGES, progress.emptyState("o/r"))).toEqual(STAGES);
  });

  it("continues with the first stage that is not finished, and keeps the order", () => {
    const state = progress.withFinished(progress.withFinished(progress.emptyState("o/r"), "V1-upgrade"), "V1-picture");
    expect(progress.stagesToRun(STAGES, state)).toEqual(["V1-request", "V1-doctor"]);
  });

  it("is empty when everything is finished, and ignores a name that is not a stage", () => {
    const all = STAGES.reduce((s, name) => progress.withFinished(s, name), progress.emptyState("o/r"));
    expect(progress.stagesToRun(STAGES, all)).toEqual([]);
    expect(progress.stagesToRun(STAGES, progress.withFinished(progress.emptyState("o/r"), "something-else"))).toEqual(STAGES);
  });
});

describe("a file out of GitHub's answer", () => {
  it("is the base64 text, line breaks and all", () => {
    const text = JSON.stringify({ open: [{ work_item: "w1" }] });
    const content = Buffer.from(text).toString("base64").replace(/(.{20})/g, "$1\n");
    expect(github.decodeContents({ encoding: "base64", content })).toBe(text);
  });

  it("is nothing for a folder, a missing body, or a file too big to come with its text", () => {
    expect(github.decodeContents([])).toBeNull();
    expect(github.decodeContents(null)).toBeNull();
    expect(github.decodeContents({ encoding: "none", content: "" })).toBeNull();
    expect(github.decodeContents({ encoding: "base64", content: "" })).toBeNull();
  });
});
