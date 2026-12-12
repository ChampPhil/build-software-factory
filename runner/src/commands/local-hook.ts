import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { classifyCorrection, recordOf, type CorrectionRecord } from "./corrections.js";

/**
 * Corrections made to an agent on someone's own machine.
 *
 * Most corrections are said in a local session, not on a PR: "no, don't mock
 * the database", typed to the agent a person is working with. A hook on the
 * person's own harness sees each message they send, judges it with the same
 * rule a PR comment gets, and durably records what looks like a correction,
 * redacted, for the next scheduled hardening review to read in batch along
 * with everything else captured since the last one. It never opens a run or a
 * PR by itself: recording is all a message from a hook ever does.
 *
 * Three things make this safe to leave on. It never writes to the session: a
 * hook's output can be fed back to the agent, so this prints nothing and
 * always succeeds. It records only what it judged a correction, redacted and
 * cut short, and the record is read later, in batch, not acted on at once.
 * Every message is also kept in a private file on the person's own computer,
 * which is what mining reads; that file never leaves it. And installing it is
 * a deliberate act that refuses a public repository unless the person says
 * they know the text will be visible there.
 */

/** What Claude Code gives a `UserPromptSubmit` hook on stdin. */
export interface HookInput {
  readonly session_id?: string;
  readonly prompt?: string;
  readonly hook_event_name?: string;
  /** Claude Code only: the session's own transcript file, read for the agent's last turn before this message. */
  readonly transcript_path?: string;
}

export interface LocalCapture {
  readonly send: boolean;
  readonly why: string;
  readonly record?: CorrectionRecord;
  /** Stable for the same words, so one message is not recorded twice. */
  readonly key?: string;
}

export function parseHookInput(stdin: string): HookInput | null {
  try {
    const v = JSON.parse(stdin) as unknown;
    return v !== null && typeof v === "object" ? { ...v } : null;
  } catch {
    return null;
  }
}

/** Decide what, if anything, a message from a local session sends. */
export function captureLocal(input: HookInput | null, who: string, now: string): LocalCapture {
  if (input === null || typeof input.prompt !== "string" || input.prompt.trim() === "") {
    return { send: false, why: "no message" };
  }
  // A slash command or a pasted file is not a person correcting an agent.
  if (input.prompt.trimStart().startsWith("/")) return { send: false, why: "a command" };

  const verdict = classifyCorrection(input.prompt, "local_session");
  if (!verdict.correction) return { send: false, why: verdict.why };

  const record = recordOf({ at: now, by: who, kind: "local_session", text: input.prompt });
  return {
    send: true,
    why: verdict.why,
    record,
    key: createHash("sha256").update(record.text).digest("hex").slice(0, 16),
  };
}

/* --------------------------------------------------------- what they said */

/**
 * One message the person sent, saved the moment they sent it.
 *
 * This is the one place the factory is certain whose words it holds: the hook
 * is handed exactly what was typed and nothing the tool added. Mining reads
 * this file first, so it never has to guess who wrote a line in a saved chat.
 *
 * The file stays on the person's own computer, outside every repository. It is
 * never sent anywhere and its text is never printed or logged.
 */
export interface SaidLine {
  readonly at: string;
  /** Which coding tool it was typed into. */
  readonly agent: string;
  readonly session: string;
  /** The folder the session was in, as the tool reported it. */
  readonly folder: string;
  /** Exactly what was typed. */
  readonly text: string;
}

/** Stop adding to the file past this size, so it cannot fill a disk. */
const SAID_CAP_BYTES = 20 * 1024 * 1024;

/** The file for one repository. Names the repository in the file name so each repo has its own. */
export const saidPath = (repo: string, home = homedir()): string =>
  join(home, ".cache", "bsf", "said", `${repo.replace(/[^A-Za-z0-9._-]+/g, "_")}.jsonl`);

/** Add one message. Never throws: a hook must not break a session. Only the owner can read the file. */
export function recordSaid(path: string, line: SaidLine): void {
  try {
    if (line.text.trim() === "") return;
    if (existsSync(path) && statSync(path).size > SAID_CAP_BYTES) return;
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // Silent by design.
  }
}

/** Every message saved for one repository, oldest first. A missing or damaged file gives none. */
export function readSaid(path: string): readonly SaidLine[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const out: SaidLine[] = [];
  for (const row of raw.split(/\r?\n/)) {
    if (row.trim() === "") continue;
    try {
      const v = JSON.parse(row) as Partial<SaidLine>;
      if (typeof v.text === "string" && v.text.trim() !== "") {
        out.push({
          at: typeof v.at === "string" ? v.at : "",
          agent: typeof v.agent === "string" ? v.agent : "",
          session: typeof v.session === "string" ? v.session : "",
          folder: typeof v.folder === "string" ? v.folder : "",
          text: v.text,
        });
      }
    } catch {
      // A torn last line is skipped.
    }
  }
  return out;
}

/** Delete what was saved for one repository. True when there was a file. */
export function forgetSaid(path: string): boolean {
  if (!existsSync(path)) return false;
  rmSync(path, { force: true });
  return true;
}

/* ------------------------------------------------------------------ memory */

const SEEN_CAP = 500;

export const seenPath = (home = homedir()): string => join(home, ".cache", "bsf", "sent-corrections.json");

/**
 * What this machine has sent, readable by the person who sent it.
 *
 * The file used to hold hashes and nothing else, which is enough to stop the
 * same correction going twice and no use at all to the person whose words went
 * out. The hook reads what someone types at an agent in their own session and
 * turns it into a work item in a repository, so "what left my machine" has to
 * be a question they can answer, and answer locally without reading the
 * repository's issues.
 *
 * Still capped, still only this machine's own sends, and still never written
 * anywhere but the local cache.
 */
export interface SentRecord {
  readonly key: string;
  readonly at: string;
  /** The title the work item got: the correction's own first line, redacted. */
  readonly title: string;
  /** The repository it went to. */
  readonly repo: string;
}

/**
 * Reads both shapes: the bare array of hashes written before there was a log,
 * and the file with records. An existing install keeps its dedupe either way.
 */
export function readSent(path = seenPath()): readonly SentRecord[] {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
  if (Array.isArray(doc)) {
    return doc
      .filter((k): k is string => typeof k === "string")
      .map((key) => ({ key, at: "", title: "", repo: "" }));
  }
  const sent: unknown = (doc as { sent?: unknown } | null)?.sent;
  if (!Array.isArray(sent)) return [];
  return (sent as unknown[]).filter(
    (r): r is SentRecord => typeof r === "object" && r !== null && typeof (r as { key?: unknown }).key === "string",
  );
}

export function alreadySent(key: string, path = seenPath()): boolean {
  return readSent(path).some((r) => r.key === key);
}

export function markSent(key: string, path = seenPath(), about?: { readonly at: string; readonly title: string; readonly repo: string }): void {
  const sent = [
    ...readSent(path),
    { key, at: about?.at ?? "", title: about?.title ?? "", repo: about?.repo ?? "" },
  ].slice(-SEEN_CAP);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ sent }, null, 2));
}

/** What `bsf local-hook --sent` prints: newest last, so a terminal shows the latest. */
export function renderSent(sent: readonly SentRecord[]): string {
  if (sent.length === 0) {
    return "Nothing has been recorded from this machine yet.\n\nThe hook watches what you type at an agent and records a correction for the next scheduled hardening review. Turn it off with: bsf local-hook --uninstall";
  }
  const lines = [`${sent.length} correction(s) recorded from this machine, oldest first:`, ""];
  for (const r of sent) {
    const when = r.at === "" ? "(before this was recorded)" : r.at;
    const what = r.title === "" ? "(not recorded)" : r.title;
    lines.push(`${when}  ${r.repo === "" ? "" : `${r.repo}  `}${what}`);
  }
  lines.push(
    "",
    "Each one waits for the next scheduled hardening review, which reads everything captured since the last one in batch. Turn the hook off with: bsf local-hook --uninstall",
  );
  return lines.join("\n");
}

/* ----------------------------------------------------------------- install */

const MARK = "bsf local-hook";

interface HookEntry {
  readonly matcher?: string;
  readonly hooks?: readonly { readonly type?: string; readonly command?: string }[];
}

/**
 * The settings file with the hook added, or null when it is already there.
 * `.claude/settings.local.json` rather than the shared `settings.json`: the
 * hook sends what a person types, so it is theirs to turn on, not the team's.
 */
export function withHook(existing: unknown, command: string): Record<string, unknown> | null {
  const base = (existing !== null && typeof existing === "object" ? existing : {}) as Record<string, unknown>;
  const hooks = (base["hooks"] !== null && typeof base["hooks"] === "object" ? base["hooks"] : {}) as Record<string, unknown>;
  const list = (Array.isArray(hooks["UserPromptSubmit"]) ? hooks["UserPromptSubmit"] : []) as HookEntry[];
  if (list.some((e) => (e.hooks ?? []).some((h) => (h.command ?? "").includes(MARK)))) return null;
  return {
    ...base,
    hooks: { ...hooks, UserPromptSubmit: [...list, { hooks: [{ type: "command", command }] }] },
  };
}

/** The settings file with this hook taken out and everything else left alone. */
export function withoutHook(existing: unknown): Record<string, unknown> | null {
  if (existing === null || typeof existing !== "object") return null;
  const base = existing as Record<string, unknown>;
  const hooks = base["hooks"] as Record<string, unknown> | undefined;
  const list = hooks?.["UserPromptSubmit"];
  if (hooks === undefined || !Array.isArray(list)) return null;
  const kept = (list as HookEntry[]).filter((e) => !(e.hooks ?? []).some((h) => (h.command ?? "").includes(MARK)));
  if (kept.length === list.length) return null;
  const nextHooks: Record<string, unknown> = { ...hooks };
  if (kept.length === 0) delete nextHooks["UserPromptSubmit"];
  else nextHooks["UserPromptSubmit"] = kept;
  const next: Record<string, unknown> = { ...base, hooks: nextHooks };
  if (Object.keys(nextHooks).length === 0) delete next["hooks"];
  return next;
}

export const hookCommand = (repo: string): string => `"$CLAUDE_PROJECT_DIR"/.factory/bin/bsf local-hook --repo ${repo}`;

export function settingsPath(repoPath: string): string {
  return join(repoPath, ".claude", "settings.local.json");
}

export function readSettings(path: string): unknown {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}
