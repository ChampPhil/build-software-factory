/**
 * The short note the factory leaves in the files a person's own coding agent
 * reads at the start of every session.
 *
 * Why it exists: someone who opens this repository in their own agent has no
 * way to know a factory is here. The agent reads AGENTS.md, CLAUDE.md or the
 * like, so that is where it learns the factory exists, that it should load the
 * factory's skill, and that it should ask whether the work is done here or
 * through the factory.
 *
 * The note sits between two markers. An upgrade replaces what is between them
 * and touches nothing else, so the repo's own words around it stay theirs. It
 * is part of the file, so the prose budget (repo-prose.ts) counts it like any
 * other line. That is why it is short.
 *
 * The files it goes in are `ALWAYS` in repo-prose.ts, the one list of what an
 * agent reads on every run. Nothing here names them a second time.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ALWAYS, DEFAULT_BUDGET_BYTES } from "./repo-prose.js";

export const BLOCK_BEGIN = "<!-- software factory: begin. The factory replaces everything up to the end marker when it is upgraded; edit around it, not inside it. -->";
export const BLOCK_END = "<!-- software factory: end -->";

const BEGIN_PREFIX = "<!-- software factory: begin";

/**
 * The file a new note goes in when the repo has none of the always-read files:
 * the one the harness running this reads. Claude Code reads CLAUDE.md and
 * Gemini CLI reads GEMINI.md. Every other agent reads AGENTS.md, which is also
 * the file with no owner, so it is the default.
 */
export function fileForHarness(env: Readonly<Record<string, string | undefined>>): string {
  if ((env["CLAUDECODE"] ?? "") !== "") return "CLAUDE.md";
  if ((env["GEMINI_CLI"] ?? "") !== "") return "GEMINI.md";
  return "AGENTS.md";
}

/** The note with its markers, ending in a newline. `text` is the note's words. */
export function renderBlock(text: string): string {
  return `${BLOCK_BEGIN}\n${text.replace(/\r\n/g, "\n").trim()}\n${BLOCK_END}\n`;
}

/**
 * `file` with the note in it: replaced where its markers are, added at the end
 * when there are none. Line endings stay what the file already used, and the
 * rest of the file is not touched. The same note applied twice gives the same
 * bytes, so an upgrade that changes nothing changes nothing.
 */
export function applyBlock(file: string, text: string): string {
  const crlf = file.includes("\r\n");
  const unix = file.replace(/\r\n/g, "\n");
  const block = renderBlock(text);
  const start = unix.indexOf(BEGIN_PREFIX);
  const end = start < 0 ? -1 : unix.indexOf(BLOCK_END, start);
  let next: string;
  if (start >= 0 && end >= 0) {
    next = unix.slice(0, start) + block + unix.slice(end + BLOCK_END.length).replace(/^\n/, "");
  } else if (unix.trim() === "") {
    next = block;
  } else {
    next = `${unix.endsWith("\n") ? unix : `${unix}\n`}\n${block}`;
  }
  return crlf ? next.replace(/\n/g, "\r\n") : next;
}

/** `file` without the note and without the blank line that set it apart. */
export function removeBlock(file: string): string {
  const crlf = file.includes("\r\n");
  const unix = file.replace(/\r\n/g, "\n");
  const start = unix.indexOf(BEGIN_PREFIX);
  const end = start < 0 ? -1 : unix.indexOf(BLOCK_END, start);
  if (start < 0 || end < 0) return file;
  const before = unix.slice(0, start).replace(/\n+$/, "\n");
  const after = unix.slice(end + BLOCK_END.length).replace(/^\n+/, "");
  const next = before.trim() === "" ? after : after === "" ? before : `${before}\n${after}`;
  return crlf ? next.replace(/\n/g, "\r\n") : next;
}

/**
 * For uninstall: the file without the note. `text` is null when the note was
 * the whole file (the factory made it), so the file goes too.
 */
export function stripAgentBlock(file: string): { readonly text: string | null; readonly removed: boolean } {
  const next = removeBlock(file);
  if (next === file) return { text: file, removed: false };
  return { text: next.trim() === "" ? null : next, removed: true };
}

export interface BlockWrite {
  /** Repo-relative files that now hold the note and did not hold this exact one before. */
  readonly changed: readonly string[];
  /** Files that already held this exact note. */
  readonly same: readonly string[];
  /** The file created because the repo had none of the always-read files, or null. */
  readonly created: string | null;
}

/**
 * Put the note in every always-read file the repo has that can take it, or
 * create it when none can. Pass `dryRun` to learn what would change.
 *
 * A file the note would push past the prose budget is left alone. The budget
 * fails a change that makes an over-size file bigger, so adding the note there
 * would fail the install's own first pull request. The note goes in a file of
 * its own instead (`create`, or the first always-read name the repo lacks).
 */
export function writeBlock(root: string, text: string, create: string, dryRun = false): BlockWrite {
  const present = ALWAYS.filter((rel) => existsSync(join(root, rel)));
  const fits = (rel: string): boolean => {
    const was = readFileSync(join(root, rel), "utf8");
    return Buffer.byteLength(applyBlock(was, text), "utf8") <= DEFAULT_BUDGET_BYTES || Buffer.byteLength(applyBlock(was, text), "utf8") <= Buffer.byteLength(was, "utf8");
  };
  const room = present.filter(fits);
  const spare = existsSync(join(root, create)) ? ALWAYS.find((rel) => !existsSync(join(root, rel))) ?? create : create;
  const targets = room.length > 0 ? room : [spare];
  const changed: string[] = [];
  const same: string[] = [];
  for (const rel of targets) {
    const path = join(root, rel);
    const was = existsSync(path) ? readFileSync(path, "utf8") : "";
    const now = applyBlock(was, text);
    if (now === was) {
      same.push(rel);
      continue;
    }
    changed.push(rel);
    if (dryRun) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, now);
  }
  return { changed, same, created: room.length > 0 ? null : spare };
}

/** The line a person reads after the note is written. */
export function describeBlockWrite(w: BlockWrite, dryRun = false): string {
  const would = dryRun ? "would add" : "added";
  if (w.created !== null) {
    return `${would} a short note about the factory in a new file, ${w.created}, so a coding agent that opens this repository learns the factory is here`;
  }
  if (w.changed.length === 0) return `the note about the factory is already in ${w.same.join(", ")}`;
  return `${would} a short note about the factory in ${w.changed.join(", ")}, so a coding agent that opens this repository learns the factory is here`;
}
