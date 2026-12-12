import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  asRecord,
  defaultAdapter,
  isAllToolResults,
  pullText,
  roleOf,
  unwrapUserQuery,
  type HarnessAdapter,
  type Turn,
} from "./adapters/index.js";

/**
 * Purpose
 * -------
 * Find the Claude Code and Cursor chats that belong to one checkout, on any
 * repository, and install the pinned memex binary that reads a session by id.
 *
 * The factory used to ask memex `sessions --cwd <checkout>`. Memex names a
 * chat from the folder slug by splitting on hyphens, so a checkout whose name
 * contains an underscore never matches. The chats are still on disk. This
 * file encodes the checkout the way each tool named the folder, then lists
 * the session files inside that folder.
 *
 * Key terms
 * ---------
 * Checkout: the repository directory on this computer, whatever it is called.
 * Slug: the folder name a tool derives from that path. It is not the path.
 * Cursor slug: every run of punctuation becomes one hyphen, and a leading
 *   separator is dropped. `vibecoding_for_marketing` and `vibecoding-for-marketing`
 *   encode the same way. That collision is Cursor's, and the matcher does not
 *   special-case either name.
 * Claude slug: every character that is not an ASCII letter or digit becomes
 *   its own hyphen, including the drive colon, so `C:\` becomes `C--`.
 * Session file: one jsonl transcript. Its session id is the file's stem, or
 *   for Cursor the directory under `agent-transcripts`.
 *
 * Exports
 * -------
 * `encodeCursorProject`, `encodeClaudeProject` — the two slug rules.
 * `locateSessions` — the session files for one checkout.
 * `openingFromTranscript`, `userTurnsFromTranscript` — text from a session
 *   file. Listing uses only the opening. Mining uses the user turns.
 * `ensureMemex` — download the pinned memex build for this operating system
 *   when the command is not already there.
 *
 * What this file does not do
 * --------------------------
 * It does not decide which turns are corrections. It does not read Pi, Kilo,
 * or Hermes. It does not start a cloud agent.
 */

/** memex release the factory installs. The hashes are the release assets. */
export const MEMEX_VERSION = "0.36.0";

/**
 * One published memex archive.
 *
 * `platform` and `arch` are Node's `process.platform` and `process.arch`.
 * `file` is the asset name on the GitHub release.
 * `sha256` is the digest published next to that asset.
 */
export interface MemexAsset {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly file: string;
  readonly sha256: string;
}

/** The archives this factory will install. A platform that is not listed is refused. */
export const MEMEX_ASSETS: readonly MemexAsset[] = [
  {
    platform: "win32",
    arch: "x64",
    file: "memex-0.36.0-windows-x86_64.zip",
    sha256: "f834c651c27f5b4d0a17ba36d791841c262986c4f04cd7b3cf89bf83b74d5afe",
  },
  {
    platform: "linux",
    arch: "x64",
    file: "memex-0.36.0-linux-x86_64.tar.gz",
    sha256: "eafa2d1f215ba3a1c1dafd9bf16eb10f46a4fd7c66c2f9f4b34c20f756a70876",
  },
  {
    platform: "linux",
    arch: "arm64",
    file: "memex-0.36.0-linux-arm64.tar.gz",
    sha256: "43a99dd163cbf1fcabd0060c183d13f2915bc00aa0d9deeae0488f2cf84eb78a",
  },
  {
    platform: "darwin",
    arch: "arm64",
    file: "memex-0.36.0-macos-arm64.tar.gz",
    sha256: "ee917b059e7a6779ad92026126defb0c6bfccbf2e41f3cddd6325b8438bc82b7",
  },
];

/**
 * The archive for this computer, or null when that release has no build.
 *
 * `platform`: `process.platform`.
 * `arch`: `process.arch`.
 */
export function memexAsset(platform: NodeJS.Platform, arch: string): MemexAsset | null {
  return MEMEX_ASSETS.find((a) => a.platform === platform && a.arch === arch) ?? null;
}

/**
 * Cursor's project folder name for a checkout path.
 *
 * Punctuation runs collapse to one hyphen. A separator at either end adds
 * none. Letter case is kept; callers compare case-insensitively on Windows.
 *
 * `workspace`: absolute path of the checkout, with or without a trailing slash.
 */
export function encodeCursorProject(workspace: string): string {
  let slug = "";
  for (const c of stripPath(workspace)) {
    if (isAsciiAlnum(c)) slug += c;
    else if (slug !== "" && !slug.endsWith("-")) slug += "-";
  }
  return slug.replace(/-+$/, "");
}

/**
 * Claude Code's project folder name for a checkout path.
 *
 * Each character outside ASCII letters and digits becomes a hyphen. Runs are
 * not collapsed, so a Windows drive (`C:\`) contributes two hyphens.
 *
 * `workspace`: absolute path of the checkout, with or without a trailing slash.
 */
export function encodeClaudeProject(workspace: string): string {
  return [...stripPath(workspace)].map((c) => (isAsciiAlnum(c) ? c : "-")).join("");
}

/** One transcript that belongs to the checkout. */
export interface LocatedSession {
  /** Session id, the stem memex is asked to read. */
  readonly session: string;
  /** Which tool wrote the file. `claude` or `cursor`. */
  readonly source: "claude" | "cursor";
  /** Absolute path of the jsonl file. */
  readonly file: string;
}

/**
 * Where transcripts live. Tests pass a temporary home. Production omits this
 * and the real home directory is used.
 *
 * `home`: the directory that contains `.cursor` and `.claude`.
 * `platform`: how folder names are compared. Windows ignores case.
 */
export interface HistoryRoots {
  readonly home: string;
  readonly platform?: NodeJS.Platform;
}

/** Sessions for one checkout, and every folder that was considered. */
export interface HistoryLook {
  readonly sessions: readonly LocatedSession[];
  readonly lookedIn: readonly string[];
}

/**
 * List Claude Code and Cursor transcripts for one checkout.
 *
 * Any checkout works the same way: encode its path, find that folder under
 * the tool's projects directory, and list the session files. A folder that
 * is not there is still named in `lookedIn`, so an empty result says where
 * it looked.
 *
 * `repoPath`: the checkout.
 * `roots`: override the home directory. Omit it on the real machine.
 */
export function locateSessions(repoPath: string, roots?: HistoryRoots): HistoryLook {
  const home = roots?.home ?? homedir();
  const platform = roots?.platform ?? process.platform;
  const paths = pathVariants(repoPath);
  const cursorRoot = join(home, ".cursor", "projects");
  const claudeRoots = claudeProjectRoots(home, roots !== undefined);
  const lookedIn: string[] = [];
  const sessions: LocatedSession[] = [];
  const seen = new Set<string>();

  const add = (session: LocatedSession): void => {
    const key = folderKey(session.file, platform);
    if (seen.has(key)) return;
    seen.add(key);
    sessions.push(session);
  };

  for (const path of paths) {
    const cursorSlug = encodeCursorProject(path);
    const cursorDir = join(cursorRoot, cursorSlug);
    lookedIn.push(join(cursorDir, "agent-transcripts"));
    const cursorFound = resolveEncodedDir(cursorRoot, cursorSlug, platform);
    if (cursorFound !== null) for (const s of cursorSessions(cursorFound)) add(s);

    const claudeSlug = encodeClaudeProject(path);
    for (const root of claudeRoots) {
      const dir = join(root, claudeSlug);
      lookedIn.push(dir);
      const found = resolveEncodedDir(root, claudeSlug, platform);
      if (found !== null) for (const s of claudeSessions(found)) add(s);
    }
  }

  return { sessions, lookedIn: [...new Set(lookedIn)] };
}

/**
 * The first thing the person typed in a transcript, trimmed for the consent list.
 *
 * Only the start of the file is read. Later turns stay on disk until mining.
 *
 * `file`: a session jsonl path.
 */
export function openingFromTranscript(file: string): string {
  const turns = userTurnsFromTranscript(file, 256 * 1024);
  return (turns[0] ?? "").slice(0, 160).trim();
}

/** Stop reading a transcript this large; a session that big is read for nothing this small. */
const LAST_TURN_FILE_CAP = 20 * 1024 * 1024;

/**
 * The last thing the agent itself said in a transcript, read from the end
 * backwards, so the correction hook can save what the person was reacting to.
 *
 * Looks for a record either harness marks as the assistant's own role,
 * whichever shape it writes it in ({@link roleOf}), skipping a tool-result
 * turn and an empty one. Null when the file cannot be read, is too large, or
 * has no such record.
 *
 * `file`: a session jsonl path.
 */
export function lastAgentTurn(file: string): string | null {
  try {
    if (statSync(file).size > LAST_TURN_FILE_CAP) return null;
  } catch {
    return null;
  }
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const rec = asRecord(parsed);
    if (rec === null || roleOf(rec) !== "assistant" || isAllToolResults(rec)) continue;
    const text = pullText(rec);
    if (text !== null && text.trim() !== "") return text.trim().slice(0, 2000);
  }
  return null;
}

/**
 * The person's own messages in a transcript, in order.
 *
 * Only turns the harness itself marked as the person's are returned. Harness-injected text, tool results, other agents' text and
 * `unknown` turns are left out. A `<user_query>` block is unwrapped.
 *
 * `file`: a session jsonl path.
 * `maxBytes`: stop reading after this many bytes. Omit it to read the file.
 * `adapter`: the harness reader. Omit it to sniff the shape.
 */
export function userTurnsFromTranscript(
  file: string,
  maxBytes?: number,
  adapter: HarnessAdapter = defaultAdapter,
): readonly string[] {
  return turnsFromTranscript(file, adapter, maxBytes)
    .filter(isMinable)
    .map((t) => t.text);
}

/**
 * Path of the pinned memex binary, downloading it when it is not there yet.
 *
 * The official installer script refuses Windows and always takes the latest
 * tag. This uses the asset for this operating system at {@link MEMEX_VERSION}
 * and checks the published sha256 before unpacking.
 *
 * `home`: where `.config/bsf/memex` is created. Omit it for the real home.
 */
export async function ensureMemex(home = homedir()): Promise<string> {
  const asset = memexAsset(process.platform, process.arch);
  if (asset === null) {
    throw new Error(
      `memex ${MEMEX_VERSION} has no build for ${process.platform}/${process.arch}`,
    );
  }
  const dir = join(home, ".config", "bsf", "memex", MEMEX_VERSION);
  const binary = join(dir, process.platform === "win32" ? "memex.exe" : "memex");
  if (await memexVersionOk(binary)) return binary;

  mkdirSync(dir, { recursive: true });
  const archive = join(tmpdir(), asset.file);
  const url = `https://github.com/nicosuave/memex/releases/download/v${MEMEX_VERSION}/${asset.file}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`memex download failed: ${response.status} ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== asset.sha256) {
    throw new Error(`memex archive hash is ${digest}, the release says ${asset.sha256}`);
  }
  const { writeFileSync } = await import("node:fs");
  writeFileSync(archive, bytes);
  await run("tar", ["-xf", archive, "-C", dir]);
  const found = findBinary(dir);
  if (found === null) throw new Error(`memex archive unpacked but no binary was in ${dir}`);
  if (found !== binary) {
    const { renameSync } = await import("node:fs");
    renameSync(found, binary);
  }
  if (process.platform !== "win32") {
    const { chmodSync } = await import("node:fs");
    chmodSync(binary, 0o755);
  }
  if (!(await memexVersionOk(binary))) throw new Error(`memex at ${binary} did not run`);
  return binary;
}

/* ----------------------------------------------------------------- encoding */

function isAsciiAlnum(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9");
}

/** Drop a trailing slash and a `\\?\` prefix so the same checkout encodes once. */
function stripPath(workspace: string): string {
  let path = workspace.trim();
  if (path.startsWith("\\\\?\\")) path = path.slice(4);
  return path.replace(/[\\/]+$/, "");
}

function pathVariants(repoPath: string): readonly string[] {
  const primary = stripPath(repoPath);
  const out = [primary];
  try {
    const real = stripPath(realpathSync(primary));
    if (real !== primary) out.push(real);
  } catch {
    // The checkout does not have to exist for the slug to be computed.
  }
  return out;
}

function claudeProjectRoots(home: string, isolated: boolean): readonly string[] {
  const roots = [join(home, ".claude", "projects")];
  if (isolated) return roots;
  const env = process.env["CLAUDE_CONFIG_DIR"];
  if (env !== undefined && env !== "") roots.push(join(env, "projects"));
  const alt = join(home, ".config", "claude", "projects");
  if (existsSync(alt)) roots.push(alt);
  return roots;
}

function folderKey(path: string, platform: NodeJS.Platform): string {
  const flat = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? flat.toLowerCase() : flat;
}

/**
 * The child of `parent` whose name is `slug`.
 *
 * On Windows the compare ignores case, because Cursor has written both
 * `c-Users-...` and `c-users-...` for paths that differ only by case.
 */
function resolveEncodedDir(parent: string, slug: string, platform: NodeJS.Platform): string | null {
  if (!existsSync(parent)) return null;
  const want = platform === "win32" ? slug.toLowerCase() : slug;
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return null;
  }
  for (const name of names) {
    const got = platform === "win32" ? name.toLowerCase() : name;
    if (got === want) return join(parent, name);
  }
  return null;
}

function cursorSessions(projectDir: string): readonly LocatedSession[] {
  const root = join(projectDir, "agent-transcripts");
  if (!existsSync(root)) return [];
  const out: LocatedSession[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const nested = join(root, entry.name, `${entry.name}.jsonl`);
      if (existsSync(nested)) out.push({ session: entry.name, source: "cursor", file: nested });
      continue;
    }
    if (entry.name.endsWith(".jsonl")) {
      out.push({
        session: entry.name.slice(0, -".jsonl".length),
        source: "cursor",
        file: join(root, entry.name),
      });
    }
  }
  return out;
}

function claudeSessions(projectDir: string): readonly LocatedSession[] {
  if (!existsSync(projectDir)) return [];
  let names: string[];
  try {
    names = readdirSync(projectDir);
  } catch {
    return [];
  }
  const out: LocatedSession[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(projectDir, name);
    try {
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    out.push({ session: name.slice(0, -".jsonl".length), source: "claude", file });
  }
  return out;
}

/* --------------------------------------------------------------- transcripts */

function turnFromLine(line: string, adapter: HarnessAdapter): Turn | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const rec = value as Record<string, unknown>;
  const said = adapter.attribute(rec);
  if (said === null) return null;
  const text = (said.text ?? pullText(rec) ?? "").trim();
  if (text === "" && said.author === "person") return null;
  return { text, author: said.author, confidence: said.confidence };
}

/**
 * Every message in a transcript, labelled with who wrote it.
 *
 * `file`: a session jsonl path.
 * `adapter`: the harness reader. Omit it to sniff the shape.
 * `maxBytes`: stop reading after this many bytes. Omit it to read the file.
 */
export function turnsFromTranscript(
  file: string,
  adapter: HarnessAdapter = defaultAdapter,
  maxBytes?: number,
): readonly Turn[] {
  let raw: string;
  try {
    if (maxBytes === undefined) raw = readFileSync(file, "utf8");
    else raw = readFileSync(file).subarray(0, maxBytes).toString("utf8");
  } catch {
    return [];
  }
  // A capped read can split the last line. Drop that fragment.
  const lines = raw.split(/\r?\n/);
  if (maxBytes !== undefined && !/\n$/.test(raw)) lines.pop();
  const turns: Turn[] = [];
  for (const line of lines) {
    const turn = turnFromLine(line, adapter);
    if (turn !== null) turns.push(turn);
  }
  return turns;
}

/** Whether mining may use this turn: the harness itself marked it as the person's own words. */
export function isMinable(turn: Turn): boolean {
  return turn.author === "person" && turn.confidence === "marked" && turn.text !== "";
}

/**
 * The words the person typed, without the harness wrapper around them.
 *
 * `raw`: one user message as the transcript stored it.
 */
export function visibleUserText(raw: string): string {
  return unwrapUserQuery(raw);
}

/* -------------------------------------------------------------------- memex */

function memexVersionOk(binary: string): Promise<boolean> {
  if (!existsSync(binary)) return Promise.resolve(false);
  return run(binary, ["--version"])
    .then((out) => out.includes(MEMEX_VERSION))
    .catch(() => false);
}

function findBinary(dir: string): string | null {
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) stack.push(path);
      else if (entry.name === "memex" || entry.name === "memex.exe") return path;
    }
  }
  return null;
}

function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      out += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(err.trim() || `${command} exited ${code}`));
    });
  });
}

/** Directory that holds the pinned binary. A failure message names this path. */
export function memexInstallDir(home = homedir()): string {
  return join(home, ".config", "bsf", "memex", MEMEX_VERSION);
}
