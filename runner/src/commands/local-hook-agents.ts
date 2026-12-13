import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, posix, resolve, win32 } from "node:path";
import { isMap, isSeq, parseDocument } from "yaml";
import { captureLocal, hookCommand, parseHookInput, readSettings, settingsPath, withHook, withoutHook, type HookInput, type LocalCapture, type SaidLine } from "./local-hook.js";
import { lastAgentTurn, locateSessions, type HistoryRoots } from "./mine-stores.js";
import { redact } from "./mine.js";
import type { CorrectionRecord } from "./corrections.js";

/**
 * The correction hook, for every coding agent whose past sessions the factory
 * can already learn from.
 *
 * `local-hook.ts` holds the part that is the same for everyone: judge a message,
 * redact it, refuse a public repository, never send the same words twice, keep
 * a log the person can read. This file is the thin part that differs per agent.
 * Each agent hands a hook its input in its own shape and has its own place to
 * put the hook, so for each one there is a small adapter that does three things:
 * work out whether this computer has the agent, put the hook where that agent
 * looks for it, and turn what the agent sends into the one shape the engine
 * reads.
 *
 * Four rules hold for every adapter, and tests check them for every adapter:
 *  - It never changes what the agent does with the person's message, and it
 *    never prints anything the agent could read, except the one reply Cursor
 *    requires.
 *  - It never makes the agent wait for the network. The slow part (telling the
 *    factory) runs in a separate process the agent does not wait for.
 *  - It does nothing in a folder the person has not said yes to. Agents that
 *    keep hooks per person rather than per project see every folder the person
 *    opens, so the yes is a record on this computer: {@link readConsents}.
 *  - Taking it out removes only our own entry and leaves the rest of the
 *    agent's settings exactly as they were.
 */

/**
 * The agents that can take a local hook.
 *
 * Mining reads Claude Code and Cursor only. The other three still have a
 * hook adapter, and their past chats are not read until a machine we can
 * test has those transcripts.
 */
export type HookAgent = "claude-code" | "cursor" | "pi" | "kilo-code" | "hermes-agent" | "codex" | "gemini-cli";

/** Every agent with a hook, in the order setup names them. */
export const HOOK_AGENTS: readonly HookAgent[] = ["claude-code", "cursor", "pi", "kilo-code", "hermes-agent", "codex", "gemini-cli"];

/** How a person knows each agent; what setup says and what install prints. */
export const AGENT_LABEL: Readonly<Record<HookAgent, string>> = {
  "claude-code": "Claude Code",
  cursor: "Cursor",
  pi: "Pi",
  "kilo-code": "Kilo Code",
  "hermes-agent": "Hermes Agent",
  codex: "OpenAI Codex",
  "gemini-cli": "Gemini CLI",
};

/** True when `value` names an agent this file has an adapter for. */
export function isHookAgent(value: unknown): value is HookAgent {
  return typeof value === "string" && (HOOK_AGENTS as readonly string[]).includes(value);
}

/* --------------------------------------------------------------- environment */

/**
 * What an adapter needs to know about the computer it is running on.
 *
 * Everything that touches the real machine is in here, so tests give an
 * adapter a temporary home folder and a made-up PATH and never touch the
 * person's real agent settings.
 *
 * - `home`: the person's home folder.
 * - `platform`: `process.platform`, because Windows launches scripts differently.
 * - `exists`: whether a file or folder exists.
 * - `onPath`: whether a command can be run by name.
 * - `hermesHome` / `piHome` / `kiloHome` / `codexHome`: where each agent keeps its settings,
 *   which the person can move with an environment variable.
 */
export interface HookEnv {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly exists: (path: string) => boolean;
  readonly onPath: (command: string) => boolean;
  readonly hermesHome: string;
  readonly piHome: string;
  readonly kiloHome: string;
  /** Where Codex keeps its settings. Omit it for `~/.codex`. */
  readonly codexHome?: string;
}

/** True when a command with this name is found on PATH. On Windows the usual extensions are tried. */
export function commandOnPath(command: string, path = process.env["PATH"] ?? "", platform = process.platform): boolean {
  const exts = platform === "win32" ? (process.env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of path.split(delimiter)) {
    if (dir === "") continue;
    for (const ext of exts) if (existsSync(join(dir, `${command}${ext}`))) return true;
  }
  return false;
}

/** The real computer: the person's home folder, real PATH, and the folders they have moved settings to. */
export function realEnv(): HookEnv {
  const home = homedir();
  const xdg = process.env["XDG_CONFIG_HOME"];
  return {
    home,
    platform: process.platform,
    exists: existsSync,
    onPath: (c) => commandOnPath(c),
    hermesHome: process.env["HERMES_HOME"] ?? join(home, ".hermes"),
    piHome: process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent"),
    kiloHome: join(xdg !== undefined && xdg !== "" ? xdg : join(home, ".config"), "kilo"),
    codexHome: process.env["CODEX_HOME"] ?? join(home, ".codex"),
  };
}

/**
 * Which of the five agents this computer has.
 *
 * An agent counts when its settings folder is here, or its command is on PATH,
 * or this repository already has its project folder. Looking for the command as
 * well as the folder catches an agent that was installed and never opened.
 *
 * - `env`: the computer to look at.
 * - `repoPath`: the checkout, whose own agent folders also count.
 */
export function detectAgents(env: HookEnv, repoPath: string): readonly HookAgent[] {
  const has = (...paths: string[]): boolean => paths.some((p) => env.exists(p));
  const runs = (...cmds: string[]): boolean => cmds.some((c) => env.onPath(c));
  const found: Record<HookAgent, boolean> = {
    "claude-code": has(join(env.home, ".claude"), join(repoPath, ".claude")) || runs("claude"),
    cursor: has(join(env.home, ".cursor"), join(repoPath, ".cursor")) || runs("cursor", "cursor-agent"),
    pi: has(env.piHome, join(repoPath, ".pi")) || runs("pi"),
    "kilo-code": has(env.kiloHome, join(repoPath, ".kilo"), join(repoPath, ".kilocode")) || runs("kilo", "kilocode"),
    "hermes-agent": has(env.hermesHome) || runs("hermes"),
    codex: has(codexHomeOf(env), join(repoPath, ".codex")) || runs("codex"),
    "gemini-cli": has(join(env.home, ".gemini"), join(repoPath, ".gemini")) || runs("gemini"),
  };
  return HOOK_AGENTS.filter((a) => found[a]);
}

const codexHomeOf = (env: HookEnv): string => env.codexHome ?? join(env.home, ".codex");

/** "Claude Code and Cursor", "Claude Code, Cursor and Pi": the agents as setup says them aloud. */
export function sayAgents(agents: readonly HookAgent[]): string {
  const names = agents.map((a) => AGENT_LABEL[a]);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/* ------------------------------------------------------------------ consent */

/**
 * One "yes": this person agreed to turn the hook on for this agent in this checkout.
 *
 * Claude Code keeps its hook inside the checkout, so being installed there is
 * already the yes. The other four keep hooks per person and would otherwise
 * fire in every project the person opens, so each one checks this record first
 * and does nothing for a folder that is not in it.
 *
 * - `agent`: which agent the yes is for.
 * - `repo`: the GitHub repository the corrections go to, `OWNER/NAME`.
 * - `repoPath`: the checkout on this computer the hook is allowed to act in.
 * - `at`: when the person said yes.
 */
export interface Consent {
  readonly agent: HookAgent;
  readonly repo: string;
  readonly repoPath: string;
  readonly at: string;
}

/** Where the yes records live: this person's config folder, never in a repository. */
export const consentPath = (home = homedir()): string => join(home, ".config", "bsf", "local-hook.json");

/** Every yes on this computer. A missing or unreadable file means none. */
export function readConsents(path = consentPath()): readonly Consent[] {
  try {
    const doc = JSON.parse(readFileSync(path, "utf8")) as { consents?: unknown };
    if (!Array.isArray(doc.consents)) return [];
    return (doc.consents as unknown[]).filter(
      (c): c is Consent =>
        typeof c === "object" &&
        c !== null &&
        isHookAgent((c as Consent).agent) &&
        typeof (c as Consent).repo === "string" &&
        typeof (c as Consent).repoPath === "string",
    );
  } catch {
    return [];
  }
}

/** Write the list back, or delete the file when nothing is left in it. */
function writeConsents(path: string, consents: readonly Consent[]): void {
  if (consents.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ consents }, null, 2)}\n`);
}

/** A folder as comparable text: one separator, no trailing slash, case folded on Windows. */
export function folderKey(folder: string, platform: NodeJS.Platform = process.platform): string {
  // Cursor on Windows writes a folder as "/C:/Users/me/repo", with a slash before the drive.
  const flat = folder.replace(/\\/g, "/").replace(/^\/(?=[A-Za-z]:)/, "").replace(/\/+$/, "");
  return platform === "win32" ? flat.toLowerCase() : flat;
}

/** True when `dir` is `root` or somewhere inside it. */
export function isInside(root: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const r = folderKey(root, platform);
  const d = folderKey(dir, platform);
  return d === r || d.startsWith(`${r}/`);
}

/** True when this person said yes for this agent in a checkout containing `dir`. */
export function hasConsent(
  consents: readonly Consent[],
  agent: HookAgent,
  dir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return consents.some((c) => c.agent === agent && isInside(c.repoPath, dir, platform));
}

/* --------------------------------------------------------- what an agent sends */

/**
 * What the engine needs from one message, whichever agent it came from.
 *
 * - `input`: the message in the shape `captureLocal` reads.
 * - `dirs`: the folders the agent says the session is in, used to check the
 *   yes. Cursor sends the workspace folders; the others send the working folder.
 */
export interface Message {
  readonly input: HookInput;
  readonly dirs: readonly string[];
}

/**
 * Turn what an agent writes to the hook's input into one {@link Message}.
 *
 * Claude Code, Pi and Kilo Code all arrive as `{ prompt, cwd, session_id }`:
 * Claude Code sends that itself and the Pi and Kilo plugins write it. Cursor
 * sends `{ prompt, workspace_roots }`. Hermes sends the message inside `extra`,
 * and only a message typed at its terminal counts: a Telegram or Slack message
 * to the same agent is somebody else's conversation.
 *
 * Returns null for anything that is not a message to ignore safely.
 *
 * - `agent`: which agent wrote the input.
 * - `stdin`: the raw text the hook was given.
 */
export function messageFrom(agent: HookAgent, stdin: string): Message | null {
  const raw = parseHookInput(stdin) as Record<string, unknown> | null;
  if (raw === null) return null;
  const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

  if (agent === "hermes-agent") {
    const extra = (raw["extra"] ?? {}) as Record<string, unknown>;
    const platform = extra["platform"];
    if (typeof platform === "string" && platform !== "cli") return null;
    const text = str(extra["user_message"]);
    if (text === null) return null;
    const cwd = str(raw["cwd"]);
    return { input: { prompt: text, ...(str(raw["session_id"]) !== null ? { session_id: raw["session_id"] as string } : {}) }, dirs: cwd === null ? [] : [cwd] };
  }

  const text = str(raw["prompt"]);
  if (text === null) return null;
  const roots = Array.isArray(raw["workspace_roots"]) ? (raw["workspace_roots"] as unknown[]).filter((r): r is string => typeof r === "string") : [];
  const cwd = str(raw["cwd"]);
  const dirs = agent === "cursor" ? roots : cwd === null ? [] : [cwd];
  const session = str(raw["session_id"]) ?? str(raw["conversation_id"]);
  // Only Claude Code's own hook gives this, straight from its own payload.
  const transcript = agent === "claude-code" ? str(raw["transcript_path"]) : null;
  return {
    input: {
      prompt: text,
      ...(session !== null ? { session_id: session } : {}),
      ...(transcript !== null ? { transcript_path: transcript } : {}),
    },
    dirs,
  };
}

/** What the engine decided about one message: what to print and what, if anything, to send. */
export interface HookRun {
  /**
   * What the hook writes to stdout. Empty for every agent but two: Cursor needs
   * `{"continue":true}`, and Gemini CLI reads stdout as JSON, so it gets `{}`.
   */
  readonly stdout: string;
  /** The message exactly as typed, for the private file on this computer. Absent when the hook is not turned on for this folder. */
  readonly said?: SaidLine;
  /** What, if anything, this message durably records for the next scheduled hardening review. */
  readonly capture: LocalCapture;
  /**
   * The agent's own last turn before this message, read from the session's
   * transcript and redacted for context. Read only for Claude Code or Cursor
   * when the hook can identify the exact session.
   */
  readonly priorTurn?: string;
}

/**
 * Decide what one message from an agent records. Reads at most the session's
 * own transcript file for context; writes
 * nothing.
 *
 * - `agent`: which agent the message came from.
 * - `stdin`: the raw input the agent gave the hook.
 * - `repoPath`: the checkout the hook was installed for. Required for the four
 *   agents that keep hooks per person; Claude Code's own hook is already in the
 *   checkout.
 * - `consents`: the yes records on this computer.
 * - `who`: the person's name for the record.
 * - `now`: the time, as ISO text.
 * - `platform`: for comparing folder names.
 */
export function runHook(a: {
  readonly agent: HookAgent;
  readonly stdin: string;
  readonly repoPath?: string;
  readonly consents: readonly Consent[];
  readonly who: string;
  readonly now: string;
  readonly platform?: NodeJS.Platform;
  readonly historyRoots?: HistoryRoots;
}): HookRun {
  const platform = a.platform ?? process.platform;
  const stdout = a.agent === "cursor" ? '{"continue":true}' : a.agent === "gemini-cli" ? "{}" : "";
  const msg = messageFrom(a.agent, a.stdin);
  if (msg === null) return { stdout, capture: { send: false, why: "no message" } };

  if (a.agent !== "claude-code") {
    if (a.repoPath === undefined) return { stdout, capture: { send: false, why: "no checkout named" } };
    const asked = hasConsent(a.consents, a.agent, a.repoPath, platform);
    const here = msg.dirs.some((d) => isInside(a.repoPath as string, d, platform));
    if (!asked) return { stdout, capture: { send: false, why: "not turned on for this folder" } };
    if (!here) return { stdout, capture: { send: false, why: "a different folder" } };
  }
  const said: SaidLine = {
    at: a.now,
    agent: a.agent,
    session: msg.input.session_id ?? "",
    folder: msg.dirs[0] ?? "",
    text: redact(msg.input.prompt ?? ""),
  };
  const capture = captureLocal(msg.input, a.who, a.now);
  let transcript = msg.input.transcript_path;
  if (capture.send && a.agent === "cursor" && a.repoPath !== undefined && msg.input.session_id !== undefined) {
    const sessions = locateSessions(a.repoPath, a.historyRoots).sessions;
    transcript = sessions.find((session) => session.source === "cursor" && session.session === msg.input.session_id)?.file;
  }
  const read = capture.send && transcript !== undefined ? lastAgentTurn(transcript) : null;
  const priorTurn = read === null ? undefined : redact(read);
  return { stdout, said, capture, ...(priorTurn === undefined ? {} : { priorTurn }) };
}

/* --------------------------------------------------------------- the commands */

/** Where a checkout's launcher is: the `bsf` script, or `bsf.cmd` on Windows. */
export function launcherPath(repoPath: string, platform: NodeJS.Platform): string {
  const path = platform === "win32" ? win32 : posix;
  return path.join(repoPath, ".factory", "bin", platform === "win32" ? "bsf.cmd" : "bsf");
}

/**
 * The command an agent runs for one checkout.
 *
 * Quoted so a folder with a space in its name works. On Windows the launcher is
 * a `.cmd` file, which both `cmd.exe` and PowerShell can run when it is started
 * through `cmd /d /c` (Hermes, which splits the command itself, is the exception).
 *
 * - `agent`: which agent the command is for.
 * - `repo`: `OWNER/NAME`, where corrections go.
 * - `repoPath`: the checkout.
 * - `platform`: the computer's platform.
 */
export function agentCommand(agent: HookAgent, repo: string, repoPath: string, platform: NodeJS.Platform): string {
  const tail = `local-hook --agent ${agent} --repo ${repo} --repo-path "${repoPath}"`;
  const launcher = launcherPath(repoPath, platform);
  if (platform !== "win32") return `"${launcher}" ${tail}`;
  // Hermes splits the command itself, like a POSIX shell, and starts the program
  // directly: backslashes would be eaten and `cmd` is not needed to run a .cmd file.
  if (agent === "hermes-agent") {
    const flat = (p: string): string => p.replace(/\\/g, "/");
    return `"${flat(launcher)}" local-hook --agent ${agent} --repo ${repo} --repo-path "${flat(repoPath)}"`;
  }
  return `cmd /d /c ""${launcher}" ${tail}"`;
}

/* ----------------------------------------------------------------- Cursor */

interface CursorEntry {
  readonly command?: string;
  readonly [k: string]: unknown;
}

const CURSOR_EVENT = "beforeSubmitPrompt";

/** True when this hook entry is ours for this checkout (or any checkout when `repoPath` is null). */
function isOurs(command: string | undefined, repoPath: string | null, platform: NodeJS.Platform): boolean {
  if (command === undefined || !command.includes("local-hook --agent")) return false;
  if (repoPath === null) return true;
  const m = /--repo-path "([^"]*)"/.exec(command);
  return m !== null && folderKey(m[1] as string, platform) === folderKey(repoPath, platform);
}

/**
 * `hooks.json` with this checkout's Cursor hook added, or null when it is already there.
 *
 * The file is the person's own `~/.cursor/hooks.json`, never the project's
 * `.cursor/hooks.json`: a project file is committed, so it would send what
 * every teammate types, and it also runs in Cursor's cloud agents.
 */
export function withCursorHook(existing: unknown, command: string, repoPath: string, platform: NodeJS.Platform = process.platform): Record<string, unknown> | null {
  const base = (existing !== null && typeof existing === "object" ? existing : {}) as Record<string, unknown>;
  const hooks = (base["hooks"] !== null && typeof base["hooks"] === "object" ? base["hooks"] : {}) as Record<string, unknown>;
  const list = (Array.isArray(hooks[CURSOR_EVENT]) ? hooks[CURSOR_EVENT] : []) as CursorEntry[];
  if (list.some((e) => isOurs(e.command, repoPath, platform))) return null;
  return {
    version: 1,
    ...base,
    hooks: { ...hooks, [CURSOR_EVENT]: [...list, { command }] },
  };
}

/**
 * `hooks.json` with our Cursor hook taken out (for one checkout, or every
 * checkout when `repoPath` is null) and everything else left alone. Null when
 * there was nothing of ours to take out.
 */
export function withoutCursorHook(existing: unknown, repoPath: string | null, platform: NodeJS.Platform = process.platform): Record<string, unknown> | null {
  if (existing === null || typeof existing !== "object") return null;
  const base = existing as Record<string, unknown>;
  const hooks = base["hooks"] as Record<string, unknown> | undefined;
  const list = hooks?.[CURSOR_EVENT];
  if (hooks === undefined || hooks === null || !Array.isArray(list)) return null;
  const kept = (list as CursorEntry[]).filter((e) => !isOurs(e.command, repoPath, platform));
  if (kept.length === list.length) return null;
  const nextHooks: Record<string, unknown> = { ...hooks };
  if (kept.length === 0) delete nextHooks[CURSOR_EVENT];
  else nextHooks[CURSOR_EVENT] = kept;
  const next: Record<string, unknown> = { ...base, hooks: nextHooks };
  if (Object.keys(nextHooks).length === 0) delete next["hooks"];
  return next;
}

const cursorFile = (env: HookEnv): string => join(env.home, ".cursor", "hooks.json");

/* ------------------------------------------------------- Codex, Gemini CLI */

/**
 * Both agents keep a list of `{ hooks: [{ type: "command", command }] }` entries
 * under an event name, Codex at the top of `hooks.json` and Gemini CLI under
 * `hooks` in `settings.json`. Only the file and the event differ.
 */
interface NestedEntry {
  readonly matcher?: string;
  readonly hooks?: readonly { readonly type?: string; readonly command?: string }[];
  readonly [k: string]: unknown;
}

const CODEX_EVENT = "UserPromptSubmit";
const GEMINI_EVENT = "BeforeAgent";

const oursNested = (e: NestedEntry, repoPath: string | null, platform: NodeJS.Platform): boolean =>
  (e.hooks ?? []).some((h) => isOurs(h.command, repoPath, platform));

/**
 * The settings with this checkout's hook added under `event`, or null when it
 * is already there. `inside` is the key the events sit under, or null when
 * they sit at the top.
 */
export function withNestedHook(
  existing: unknown,
  inside: string | null,
  event: string,
  command: string,
  repoPath: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, unknown> | null {
  const base = (existing !== null && typeof existing === "object" ? existing : {}) as Record<string, unknown>;
  const holder = (inside === null ? base : base[inside] !== null && typeof base[inside] === "object" ? base[inside] : {}) as Record<string, unknown>;
  const list = (Array.isArray(holder[event]) ? holder[event] : []) as NestedEntry[];
  if (list.some((e) => oursNested(e, repoPath, platform))) return null;
  const nextHolder = { ...holder, [event]: [...list, { hooks: [{ type: "command", command }] }] };
  return inside === null ? nextHolder : { ...base, [inside]: nextHolder };
}

/** The settings with our entries taken out (one checkout, or all when `repoPath` is null). Null when none were there. */
export function withoutNestedHook(
  existing: unknown,
  inside: string | null,
  event: string,
  repoPath: string | null,
  platform: NodeJS.Platform = process.platform,
): Record<string, unknown> | null {
  if (existing === null || typeof existing !== "object") return null;
  const base = existing as Record<string, unknown>;
  const holder = (inside === null ? base : base[inside]) as Record<string, unknown> | undefined;
  const list = holder?.[event];
  if (holder === undefined || holder === null || typeof holder !== "object" || !Array.isArray(list)) return null;
  const kept = (list as NestedEntry[]).filter((e) => !oursNested(e, repoPath, platform));
  if (kept.length === list.length) return null;
  const nextHolder: Record<string, unknown> = { ...holder };
  if (kept.length === 0) delete nextHolder[event];
  else nextHolder[event] = kept;
  if (inside === null) return nextHolder;
  const next: Record<string, unknown> = { ...base, [inside]: nextHolder };
  if (Object.keys(nextHolder).length === 0) delete next[inside];
  return next;
}

const codexFile = (env: HookEnv): string => join(codexHomeOf(env), "hooks.json");
const geminiFile = (env: HookEnv): string => join(env.home, ".gemini", "settings.json");

/* ------------------------------------------------------------------ Hermes */

const HERMES_EVENT = "pre_llm_call";

/**
 * Hermes' `config.yaml` with this checkout's hook added, or null when it is
 * already there. Edits the text through a document that keeps the person's
 * comments and ordering; throws when the file is not valid YAML or `hooks` is
 * not a map, and the caller then leaves the file alone.
 *
 * Hermes asks the person to approve a new hook the first time it runs, which is
 * the second yes and is left to Hermes.
 */
export function withHermesHook(text: string, command: string, repoPath: string, platform: NodeJS.Platform = process.platform): string | null {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("config.yaml is not valid YAML");
  const hooks = doc.get("hooks", true);
  if (hooks !== undefined && hooks !== null && !isMap(hooks)) throw new Error("hooks in config.yaml is not a map");
  const list = doc.getIn(["hooks", HERMES_EVENT], true);
  if (list !== undefined && list !== null && !isSeq(list)) throw new Error(`hooks.${HERMES_EVENT} in config.yaml is not a list`);
  const existing = isSeq(list) ? (list.toJSON() as { command?: string }[]) : [];
  if (existing.some((e) => isOurs(e?.command, repoPath, platform))) return null;
  if (isSeq(list)) list.add(doc.createNode({ command, timeout: 5 }));
  else doc.setIn(["hooks", HERMES_EVENT], doc.createNode([{ command, timeout: 5 }]));
  return doc.toString({ lineWidth: 0 });
}

/** `config.yaml` with our hook entries taken out, or null when none were there. Everything else stays. */
export function withoutHermesHook(text: string, repoPath: string | null, platform: NodeJS.Platform = process.platform): string | null {
  const doc = parseDocument(text);
  if (doc.errors.length > 0) throw new Error("config.yaml is not valid YAML");
  const list = doc.getIn(["hooks", HERMES_EVENT], true);
  if (!isSeq(list)) return null;
  let removed = false;
  for (let i = list.items.length - 1; i >= 0; i--) {
    const item = list.items[i] as { toJSON?: () => unknown } | undefined;
    const entry = item?.toJSON?.() as { command?: string } | undefined;
    if (isOurs(entry?.command, repoPath, platform)) {
      list.items.splice(i, 1);
      removed = true;
    }
  }
  if (!removed) return null;
  if (list.items.length === 0) {
    doc.deleteIn(["hooks", HERMES_EVENT]);
    const hooks = doc.get("hooks", true);
    if (isMap(hooks) && hooks.items.length === 0) doc.delete("hooks");
  }
  // A file that held nothing but our hook goes back to holding nothing, not `{}`.
  if (isMap(doc.contents) && doc.contents.items.length === 0) return "";
  return doc.toString({ lineWidth: 0 });
}

const hermesFile = (env: HookEnv): string => join(env.hermesHome, "config.yaml");

/* ---------------------------------------------------------------- Pi, Kilo */

/**
 * The few lines shared by the Pi extension and the Kilo plugin.
 *
 * They read this computer's yes records, find the checkout the session is in,
 * and start `bsf local-hook` there without waiting for it: detached, with its
 * output thrown away, and every failure swallowed. Written as plain JavaScript
 * so neither agent needs a build step.
 */
const HAND_OVER_JS = `import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const flat = (p) => String(p).replace(/\\\\/g, "/").replace(/\\/+$/, "");
const fold = (p) => (process.platform === "win32" ? flat(p).toLowerCase() : flat(p));
const inside = (root, dir) => fold(dir) === fold(root) || fold(dir).startsWith(fold(root) + "/");

function handOver(agent, prompt, cwd, session) {
  try {
    if (typeof prompt !== "string" || prompt.trim() === "") return;
    const doc = JSON.parse(readFileSync(join(homedir(), ".config", "bsf", "local-hook.json"), "utf8"));
    const win = process.platform === "win32";
    for (const c of doc.consents ?? []) {
      if (c.agent !== agent || !inside(c.repoPath, cwd)) continue;
      const bsf = join(c.repoPath, ".factory", "bin", win ? "bsf.cmd" : "bsf");
      if (!existsSync(bsf)) continue;
      const args = ["local-hook", "--agent", agent, "--repo", c.repo, "--repo-path", c.repoPath];
      // On Windows the launcher is a .cmd file, which only a shell can start, so the
      // whole command is built here as one quoted string. Not "detached" there: a
      // detached shell with a piped stdin never sees the pipe close and hangs.
      const child = win
        ? spawn([bsf].concat(args).map((a) => '"' + a + '"').join(" "), { stdio: ["pipe", "ignore", "ignore"], shell: true, windowsHide: true })
        : spawn(bsf, args, { stdio: ["pipe", "ignore", "ignore"], detached: true });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify({ prompt, cwd, session_id: session }));
      child.unref();
    }
  } catch {}
}
`;

/** The file written to Pi's global extensions folder. Only a message the person typed counts. */
export const PI_EXTENSION_SOURCE = `// Written by \`bsf local-hook --install\`. Remove with \`bsf local-hook --uninstall\`.
// Sends a message that corrects the agent to the software factory, in the
// folders you turned it on for. Never changes your message or what Pi does.
${HAND_OVER_JS}
export default function (pi) {
  pi.on("input", async (event, ctx) => {
    try {
      if (event && event.source === "interactive") handOver("pi", event.text, (ctx && ctx.cwd) || process.cwd(), undefined);
    } catch {}
    return { action: "continue" };
  });
}
`;

/** The file written to Kilo Code's global plugin folder. Synthetic and ignored text parts are not the person's. */
export const KILO_PLUGIN_SOURCE = `// Written by \`bsf local-hook --install\`. Remove with \`bsf local-hook --uninstall\`.
// Sends a message that corrects the agent to the software factory, in the
// folders you turned it on for. Never changes your message or what Kilo does.
${HAND_OVER_JS}
const server = async (ctx) => ({
  "chat.message": async (input, output) => {
    try {
      const parts = (output && output.parts) || [];
      const text = parts
        .filter((p) => p && p.type === "text" && !p.synthetic && !p.ignored && typeof p.text === "string")
        .map((p) => p.text)
        .join("\\n");
      handOver("kilo-code", text, (ctx && ctx.directory) || process.cwd(), input && input.sessionID);
    } catch {}
  },
});

export default { id: "bsf-local-hook", server };
`;

const piFile = (env: HookEnv): string => join(env.piHome, "extensions", "bsf-local-hook.js");
const kiloFile = (env: HookEnv): string => join(env.kiloHome, "plugin", "bsf-local-hook.js");

/* ------------------------------------------------------ install and uninstall */

/**
 * What happened to one agent.
 *
 * - `agent`: which agent.
 * - `changed`: whether anything on disk is different now.
 * - `where`: the file that holds the hook, for the person to look at.
 * - `note`: one sentence for the person: what was done, or why nothing was.
 */
export interface AgentResult {
  readonly agent: HookAgent;
  readonly changed: boolean;
  readonly where: string;
  readonly note: string;
}

/** Claude Code's personal settings file, relative to the checkout. The only agent whose file lives inside the repository. */
const PERSONAL_FILE = ".claude/settings.local.json";
const EXCLUDE_MARK = "# software factory: personal correction hook (this computer only)";

const git = (repoPath: string, args: readonly string[]): string | null => {
  try {
    return execFileSync("git", ["-C", repoPath, ...args], { stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
  } catch {
    return null;
  }
};

const excludeFile = (repoPath: string): string | null => {
  const out = git(repoPath, ["rev-parse", "--git-path", "info/exclude"]);
  return out === null ? null : resolve(repoPath, out.trim());
};

/**
 * Keeps a personal settings file inside a checkout out of the team's commits, on this computer only.
 *
 * The hook sends what a person types, so it is one person's choice and must never reach the team. A file git does not
 * track is added to the checkout's own exclude list (`.git/info/exclude`, never committed). A file the repository already
 * tracks cannot be ignored that way, so git is told to leave its local edits out (`skip-worktree`). Neither changes
 * anything the team sees. Does nothing outside a git checkout.
 *
 * repoPath: the checkout.
 * file: the settings file, relative to it, with forward slashes.
 * returns: how it was kept out: "hidden" (tracked), "ignored" (untracked), or "none" (not a git checkout).
 */
export function keepPersonal(repoPath: string, file: string): "hidden" | "ignored" | "none" {
  if (git(repoPath, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") return "none";
  if (git(repoPath, ["ls-files", "--error-unmatch", "--", file]) !== null) {
    return git(repoPath, ["update-index", "--skip-worktree", "--", file]) === null ? "none" : "hidden";
  }
  if (git(repoPath, ["check-ignore", "-q", "--", file]) !== null) return "ignored";
  const path = excludeFile(repoPath);
  if (path === null) return "none";
  mkdirSync(dirname(path), { recursive: true });
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  if (!before.includes(EXCLUDE_MARK)) writeFileSync(path, `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${EXCLUDE_MARK}\n/${file}\n`);
  return "ignored";
}

/** Undoes {@link keepPersonal}: git sees local edits to the file again, and the exclude lines this added are removed. */
export function releasePersonal(repoPath: string, file: string): void {
  if (git(repoPath, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") return;
  if (git(repoPath, ["ls-files", "--error-unmatch", "--", file]) !== null) git(repoPath, ["update-index", "--no-skip-worktree", "--", file]);
  const path = excludeFile(repoPath);
  if (path === null || !existsSync(path)) return;
  const lines = readFileSync(path, "utf8").split("\n");
  const at = lines.indexOf(EXCLUDE_MARK);
  if (at < 0 || lines[at + 1] !== `/${file}`) return;
  lines.splice(at, 2);
  writeFileSync(path, lines.join("\n"));
}

const dump = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function readJson(path: string): unknown {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : {};
}

/** True when the settings object is what a fresh file would hold: nothing the person wrote. */
function isBare(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value).filter((k) => !(k === "version" && value[k] === 1));
  return keys.length === 0;
}

/**
 * Turn the hook on for one agent in one checkout.
 *
 * Writes the agent's own place for hooks and, for the four that need it,
 * records the yes. A settings file that cannot be read is left exactly as it
 * is. Safe to run twice.
 *
 * - `agent`: which agent.
 * - `env`: the computer.
 * - `repo`: `OWNER/NAME`, where corrections go.
 * - `repoPath`: the checkout.
 * - `at`: the time, for the yes record.
 */
export function installAgent(agent: HookAgent, a: { readonly env: HookEnv; readonly repo: string; readonly repoPath: string; readonly at: string }): AgentResult {
  const { env, repo, repoPath } = a;
  const label = AGENT_LABEL[agent];
  const record = (): void => {
    const path = consentPath(env.home);
    const now = readConsents(path);
    if (hasConsent(now, agent, repoPath, env.platform) && now.some((c) => c.agent === agent && folderKey(c.repoPath, env.platform) === folderKey(repoPath, env.platform))) return;
    writeConsents(path, [...now, { agent, repo, repoPath, at: a.at }]);
  };
  let where = "";
  try {
    switch (agent) {
      case "claude-code": {
        where = settingsPath(repoPath);
        const next = withHook(readSettings(where), hookCommand(repo));
        if (next === null) return { agent, changed: false, where, note: `${label}: already on here.` };
        mkdirSync(dirname(where), { recursive: true });
        writeFileSync(where, dump(next));
        const kept = keepPersonal(repoPath, PERSONAL_FILE);
        return {
          agent,
          changed: true,
          where,
          note: `${label}: on, in ${where}. ${kept === "none" ? "It is yours alone, not the team's." : "Git is told to keep it out of your commits (on this computer only), so it stays yours alone."}`,
        };
      }
      case "cursor": {
        where = cursorFile(env);
        const next = withCursorHook(readJson(where), agentCommand(agent, repo, repoPath, env.platform), repoPath, env.platform);
        record();
        if (next === null) return { agent, changed: false, where, note: `${label}: already on here.` };
        mkdirSync(dirname(where), { recursive: true });
        writeFileSync(where, dump(next));
        return { agent, changed: true, where, note: `${label}: on, in ${where}. It applies to this folder only.` };
      }
      case "hermes-agent": {
        where = hermesFile(env);
        const text = existsSync(where) ? readFileSync(where, "utf8") : "";
        const next = withHermesHook(text, agentCommand(agent, repo, repoPath, env.platform), repoPath, env.platform);
        record();
        if (next === null) return { agent, changed: false, where, note: `${label}: already on here.` };
        mkdirSync(dirname(where), { recursive: true });
        // Re-writing YAML keeps every comment and value but can tidy spacing. When
        // that would change a file the person wrote, keep their original beside it.
        const tidied = text !== "" && parseDocument(text).toString({ lineWidth: 0 }) !== text;
        if (tidied && !existsSync(`${where}.bsf-backup`)) writeFileSync(`${where}.bsf-backup`, text);
        writeFileSync(where, next);
        return {
          agent,
          changed: true,
          where,
          note: `${label}: on, in ${where}.${tidied ? ` Your original is kept as ${where}.bsf-backup.` : ""} Hermes will ask you to approve it the first time it runs.`,
        };
      }
      case "codex":
      case "gemini-cli": {
        const codex = agent === "codex";
        where = codex ? codexFile(env) : geminiFile(env);
        const next = withNestedHook(
          readJson(where),
          codex ? null : "hooks",
          codex ? CODEX_EVENT : GEMINI_EVENT,
          agentCommand(agent, repo, repoPath, env.platform),
          repoPath,
          env.platform,
        );
        record();
        if (next === null) return { agent, changed: false, where, note: `${label}: already on here.` };
        mkdirSync(dirname(where), { recursive: true });
        writeFileSync(where, dump(next));
        return {
          agent,
          changed: true,
          where,
          note: codex
            ? `${label}: on, in ${where}. Codex runs a new hook only after you approve it: open /hooks in Codex and trust it.`
            : `${label}: on, in ${where}. It applies to this folder only.`,
        };
      }
      case "pi":
      case "kilo-code": {
        where = agent === "pi" ? piFile(env) : kiloFile(env);
        const source = agent === "pi" ? PI_EXTENSION_SOURCE : KILO_PLUGIN_SOURCE;
        const had = env.exists(where) && readFileSync(where, "utf8") === source;
        record();
        if (!had) {
          mkdirSync(dirname(where), { recursive: true });
          writeFileSync(where, source);
        }
        return { agent, changed: !had, where, note: `${label}: on, in ${where}. It acts only in the folders you turned it on for.` };
      }
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { agent, changed: false, where, note: `${label}: left alone. Could not read ${where}: ${why}. Fix that file and run this again.` };
  }
}

/**
 * Turn the hook off for one agent in one checkout.
 *
 * Takes out only our own entry. When that was the last checkout using the
 * shared Pi or Kilo file, the file goes too.
 *
 * - `agent`: which agent.
 * - `env`: the computer.
 * - `repoPath`: the checkout to turn it off for.
 */
export function uninstallAgent(agent: HookAgent, a: { readonly env: HookEnv; readonly repoPath: string }): AgentResult {
  const { env, repoPath } = a;
  const label = AGENT_LABEL[agent];
  let where = "";
  const forget = (): number => {
    const path = consentPath(env.home);
    const all = readConsents(path);
    const kept = all.filter((c) => !(c.agent === agent && folderKey(c.repoPath, env.platform) === folderKey(repoPath, env.platform)));
    if (kept.length !== all.length) writeConsents(path, kept);
    return all.length - kept.length;
  };
  try {
    switch (agent) {
      case "claude-code": {
        where = settingsPath(repoPath);
        if (!existsSync(where)) return { agent, changed: false, where, note: `${label}: not on here.` };
        const next = withoutHook(readSettings(where));
        if (next === null) return { agent, changed: false, where, note: `${label}: not on here.` };
        writeFileSync(where, dump(next));
        releasePersonal(repoPath, PERSONAL_FILE);
        return { agent, changed: true, where, note: `${label}: removed from ${where}.` };
      }
      case "cursor": {
        where = cursorFile(env);
        const gone = forget();
        if (!existsSync(where)) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        const next = withoutCursorHook(readJson(where), repoPath, env.platform);
        if (next === null) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        if (isBare(next)) rmSync(where, { force: true });
        else writeFileSync(where, dump(next));
        return { agent, changed: true, where, note: `${label}: removed from ${where}.` };
      }
      case "hermes-agent": {
        where = hermesFile(env);
        const gone = forget();
        if (!existsSync(where)) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        const next = withoutHermesHook(readFileSync(where, "utf8"), repoPath, env.platform);
        if (next === null) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        writeFileSync(where, next);
        return { agent, changed: true, where, note: `${label}: removed from ${where}.` };
      }
      case "codex":
      case "gemini-cli": {
        const codex = agent === "codex";
        where = codex ? codexFile(env) : geminiFile(env);
        const gone = forget();
        if (!existsSync(where)) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        const next = withoutNestedHook(readJson(where), codex ? null : "hooks", codex ? CODEX_EVENT : GEMINI_EVENT, repoPath, env.platform);
        if (next === null) return { agent, changed: gone > 0, where, note: `${label}: not on here.` };
        if (isBare(next)) rmSync(where, { force: true });
        else writeFileSync(where, dump(next));
        return { agent, changed: true, where, note: `${label}: removed from ${where}.` };
      }
      case "pi":
      case "kilo-code": {
        where = agent === "pi" ? piFile(env) : kiloFile(env);
        const gone = forget();
        const stillUsed = readConsents(consentPath(env.home)).some((c) => c.agent === agent);
        const hadFile = existsSync(where);
        if (hadFile && !stillUsed) rmSync(where, { force: true });
        const changed = gone > 0 || (hadFile && !stillUsed);
        return { agent, changed, where, note: changed ? `${label}: removed.` : `${label}: not on here.` };
      }
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { agent, changed: false, where, note: `${label}: left alone. Could not read ${where}: ${why}.` };
  }
}

/** Turn the hook off for every agent in one checkout. */
export function uninstallAll(env: HookEnv, repoPath: string): readonly AgentResult[] {
  return HOOK_AGENTS.map((agent) => uninstallAgent(agent, { env, repoPath }));
}

/**
 * Whether anything of ours is installed for this checkout, for any agent.
 * `bsf uninstall` asks this before it deletes anything so it can say what it will remove.
 */
export function installedAgents(env: HookEnv, repoPath: string): readonly HookAgent[] {
  const found: HookAgent[] = [];
  const key = folderKey(repoPath, env.platform);
  try {
    const f = settingsPath(repoPath);
    if (existsSync(f) && withoutHook(readSettings(f)) !== null) found.push("claude-code");
  } catch {
    /* a broken file is not ours to judge */
  }
  for (const c of readConsents(consentPath(env.home))) {
    if (folderKey(c.repoPath, env.platform) === key && !found.includes(c.agent)) found.push(c.agent);
  }
  return HOOK_AGENTS.filter((a) => found.includes(a));
}

/**
 * Start the slow half of the hook in a separate process and return at once.
 *
 * The agent waits for its hook to finish, so telling the factory (a network
 * call) must not happen inside it. This starts `bsf local-hook --deliver` with
 * what to record on its stdin, detached and silent.
 *
 * - `runner`: how to start this same runner again: the node binary and the
 *   script it is running.
 * - `delivery`: what was said, which agent it was said to, the agent's prior
 *   turn when there was one to read, and the repository to record it on.
 */
export function deliverInBackground(
  runner: { readonly node: string; readonly script: string },
  delivery: {
    readonly repo: string;
    readonly key: string;
    readonly record: CorrectionRecord;
    readonly agent: string;
    readonly priorTurn?: string;
  },
): void {
  const child = spawn(runner.node, [runner.script, "local-hook", "--deliver", "--repo", delivery.repo], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  child.stdin.end(JSON.stringify(delivery));
  child.unref();
}