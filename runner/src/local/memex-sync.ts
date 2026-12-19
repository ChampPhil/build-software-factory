import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { alreadySent, captureLocal, markSent, readSent, renderSent, forgetSaid, saidPath, seenPath } from "../commands/local-hook.js";
import { ensureMemex } from "./memex-bin.js";
import type { FactoryStore } from "../state/store.js";

const HOOK_START = "# software factory: local-hook start";
const HOOK_END = "# software factory: local-hook end";
const THROTTLE_MS = 5 * 60_000;
/** A commit-time sync reads only the newest sessions; learning from the past, once at setup, reads far more. */
const SESSIONS_PER_SYNC = 25;
const SESSIONS_PAST = 400;

export interface LocalConsent {
  readonly repo: string;
  readonly repoPath: string;
  readonly allowPublic: boolean;
  readonly withChecks: boolean;
  readonly installedAt: string;
  readonly lastSyncAt?: string;
}

export const consentFilePath = (home = homedir()): string => join(home, ".config", "bsf", "local-hook.json");

export function readLocalConsents(home = homedir()): readonly LocalConsent[] {
  const file = consentFilePath(home);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { consents?: LocalConsent[] };
    return Array.isArray(parsed.consents) ? parsed.consents : [];
  } catch {
    return [];
  }
}

export function writeLocalConsents(consents: readonly LocalConsent[], home = homedir()): void {
  const file = consentFilePath(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ consents }, null, 2)}\n`, "utf8");
}

function resolveGitHooksDir(repoPath: string): string {
  try {
    const custom = execFileSync("git", ["config", "--get", "core.hooksPath"], { cwd: repoPath, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (custom) return resolve(repoPath, custom);
  } catch { /* default */ }
  return join(repoPath, ".git", "hooks");
}

function removeGitHookBlock(content: string): string {
  return content.replace(new RegExp(`\\r?\\n?${HOOK_START}[\\s\\S]*?${HOOK_END}\\r?\\n?`, "g"), "\n");
}

function injectGitHook(hookFile: string, snippet: string): void {
  mkdirSync(dirname(hookFile), { recursive: true });
  const existing = existsSync(hookFile) ? readFileSync(hookFile, "utf8") : "#!/bin/sh\n";
  const next = `${removeGitHookBlock(existing).trimEnd()}\n\n${HOOK_START}\n${snippet}\n${HOOK_END}\n`;
  writeFileSync(hookFile, next, "utf8");
  if (process.platform !== "win32") chmodSync(hookFile, 0o755);
}

export function installLocalHook(opts: {
  readonly repo: string; readonly repoPath: string; readonly isPublic?: boolean;
  readonly allowPublic?: boolean; readonly withChecks?: boolean; readonly home?: string;
}): string {
  if (opts.isPublic && !opts.allowPublic) {
    throw new Error(`Refusing to install local-hook on public repository ${opts.repo} without --allow-public.`);
  }
  const absRepo = resolve(opts.repoPath);
  const consents = readLocalConsents(opts.home).filter((c) => resolve(c.repoPath) !== absRepo);
  consents.push({ repo: opts.repo, repoPath: absRepo, allowPublic: Boolean(opts.allowPublic), withChecks: Boolean(opts.withChecks), installedAt: new Date().toISOString() });
  writeLocalConsents(consents, opts.home);

  const hooksDir = resolveGitHooksDir(absRepo);
  const launcher = "./.factory/bin/bsf";
  const posixRepo = absRepo.replace(/\\/g, "/");
  injectGitHook(join(hooksDir, "post-commit"), `if [ -x "${launcher}" ]; then ("${launcher}" local-hook --sync --repo "${opts.repo}" --repo-path "${posixRepo}" >/dev/null 2>&1 &); fi`);
  if (opts.withChecks) {
    injectGitHook(join(hooksDir, "pre-push"), `if [ -x "${launcher}" ]; then "${launcher}" check-local || exit 1; fi`);
  }
  return `Installed universal memex local-hook for ${opts.repo} (covers all 21+ harnesses via background git hook).`;
}

export function uninstallLocalHook(repoPath: string, home = homedir()): string {
  const absRepo = resolve(repoPath);
  writeLocalConsents(readLocalConsents(home).filter((c) => resolve(c.repoPath) !== absRepo), home);
  const hooksDir = resolveGitHooksDir(absRepo);
  for (const name of ["post-commit", "pre-push"]) {
    const file = join(hooksDir, name);
    if (!existsSync(file)) continue;
    writeFileSync(file, removeGitHookBlock(readFileSync(file, "utf8")), "utf8");
  }
  return `Removed local-hook for ${absRepo}.`;
}

export interface MemexSyncResult {
  readonly scannedSessions: number;
  readonly captured: number;
  readonly skippedReason?: string;
}

export interface CapturedCorrection { readonly key: string; readonly title: string; readonly text: string; readonly at: string; readonly by: string }

/** Add captured corrections to the factory's shared record in one commit, keeping the newest 200. */
export async function uploadCorrection(store: FactoryStore, recs: CapturedCorrection | readonly CapturedCorrection[]): Promise<void> {
  const list: readonly CapturedCorrection[] = Array.isArray(recs) ? recs : [recs as CapturedCorrection];
  if (list.length === 0) return;
  const receivedAt = new Date().toISOString();
  await store.data.updateJson<{ records?: Array<Record<string, unknown>>; last_hardened_at?: string }, void>(
    "hooks/said.json",
    (cur) => ({
      next: {
        ...(cur?.last_hardened_at ? { last_hardened_at: cur.last_hardened_at } : {}),
        records: [
          ...(cur?.records ?? []),
          // `at` is when it was said; hardening needs to know when it arrived, which can be much later.
          ...list.map((rec) => ({ key: rec.key, at: rec.at, received_at: receivedAt, by: rec.by, kind: "local_hook", title: rec.title, text: rec.text.slice(0, 2000) })),
        ].slice(-200),
      },
      result: undefined,
    }),
    list.length === 1 ? `hooks: sync local correction (${list[0]!.key.slice(0, 8)})` : `hooks: sync ${list.length} local corrections`,
  );
}

type MemexSession = { id?: string; updated_at?: string };
type MemexMessage = { role?: string; content?: string; timestamp?: string };

/**
 * Reads this checkout's sessions through memex and keeps the messages that read as a person
 * correcting an agent. `sinceMs` keeps only what was said from then on (0 keeps everything).
 */
async function findCorrections(opts: {
  readonly repoPath: string; readonly sinceMs: number; readonly maxSessions: number; readonly indexTimeoutMs: number; readonly home?: string | undefined;
}): Promise<{ readonly scannedSessions: number; readonly found: readonly CapturedCorrection[]; readonly skippedReason?: string }> {
  let memexBin: string | null = null;
  try { memexBin = await ensureMemex(opts.home); } catch { memexBin = null; }
  if (!memexBin) return { scannedSessions: 0, found: [], skippedReason: "memex binary unavailable" };

  try { execFileSync(memexBin, ["--non-interactive", "--no-update-check", "index"], { stdio: "ignore", timeout: opts.indexTimeoutMs }); } catch { /* ignore */ }
  let sessionsRaw = "[]";
  try {
    sessionsRaw = execFileSync(memexBin, ["--non-interactive", "--no-update-check", "sessions", "--cwd", opts.repoPath, "--origin", "regular", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
  } catch { return { scannedSessions: 0, found: [], skippedReason: "no memex sessions" }; }

  let sessions: MemexSession[] = [];
  try { const parsed = JSON.parse(sessionsRaw) as unknown; sessions = Array.isArray(parsed) ? (parsed as MemexSession[]) : []; }
  catch { return { scannedSessions: 0, found: [], skippedReason: "invalid memex json" }; }

  const found: CapturedCorrection[] = [];
  const seen = new Set<string>();
  for (const s of sessions.slice(0, opts.maxSessions)) {
    if (!s.id || (opts.sinceMs > 0 && s.updated_at && Date.parse(s.updated_at) < opts.sinceMs)) continue;
    let detail: { messages?: MemexMessage[] };
    try {
      const raw = execFileSync(memexBin, ["--non-interactive", "--no-update-check", "session", s.id, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20_000 });
      detail = JSON.parse(raw) as { messages?: MemexMessage[] };
    } catch { continue; }
    for (const msg of detail.messages ?? []) {
      if (msg.role !== "user" || typeof msg.content !== "string") continue;
      // A session that goes on after the cut-off still holds older messages; those stay out.
      if (opts.sinceMs > 0 && msg.timestamp && Date.parse(msg.timestamp) < opts.sinceMs) continue;
      const at = msg.timestamp ?? new Date().toISOString();
      const res = captureLocal({ prompt: msg.content }, "local-user", at);
      if (!res.send || !res.key || !res.record || seen.has(res.key) || alreadySent(res.key, seenPath(opts.home))) continue;
      seen.add(res.key);
      const title = res.record.text.split(/\r?\n/)[0]?.slice(0, 120) ?? "Local correction";
      found.push({ key: res.key, title, text: res.record.text, at, by: res.record.by });
    }
  }
  return { scannedSessions: sessions.length, found };
}

/** Uploads in one call and marks each sent only once that worked, so a failure is retried next time. */
async function deliver(found: readonly CapturedCorrection[], repo: string, onCapture: (records: readonly CapturedCorrection[]) => Promise<void>, home?: string): Promise<boolean> {
  if (found.length === 0) return true;
  try { await onCapture(found); } catch { return false; }
  for (const rec of found) markSent(rec.key, seenPath(home), { at: rec.at, title: rec.title, repo });
  return true;
}

/**
 * The local hook, after each commit: corrections said since the hook was turned on. It never
 * reads what came before; that is a separate choice (`learnFromPastSessions`).
 */
export async function syncMemexCorrections(opts: {
  readonly repo: string; readonly repoPath: string; readonly force?: boolean; readonly home?: string;
  /** Called once with everything new this sync found, as one upload. */
  readonly onCapture: (records: readonly CapturedCorrection[]) => Promise<void>;
}): Promise<MemexSyncResult> {
  const absRepo = resolve(opts.repoPath);
  const consents = readLocalConsents(opts.home);
  const consent = consents.find((c) => resolve(c.repoPath) === absRepo);
  if (!consent) return { scannedSessions: 0, captured: 0, skippedReason: "not consented" };
  if (!opts.force && consent.lastSyncAt && Date.now() - Date.parse(consent.lastSyncAt) < THROTTLE_MS) {
    return { scannedSessions: 0, captured: 0, skippedReason: "throttled" };
  }
  const startedAt = new Date().toISOString();
  const sinceMs = Date.parse(consent.lastSyncAt ?? consent.installedAt) || Date.now();
  const res = await findCorrections({ repoPath: absRepo, sinceMs, maxSessions: SESSIONS_PER_SYNC, indexTimeoutMs: 60_000, home: opts.home });
  if (res.skippedReason) return { scannedSessions: res.scannedSessions, captured: 0, skippedReason: res.skippedReason };
  if (!(await deliver(res.found, opts.repo, opts.onCapture, opts.home))) {
    return { scannedSessions: res.scannedSessions, captured: 0, skippedReason: "upload failed; will retry" };
  }
  writeLocalConsents(consents.map((c) => (resolve(c.repoPath) === absRepo ? { ...c, lastSyncAt: startedAt } : c)), opts.home);
  return { scannedSessions: res.scannedSessions, captured: res.found.length };
}

/**
 * Setup, once, when the person said yes to "learn from past coding sessions": reads every past
 * session for this checkout (newest first, up to SESSIONS_PAST) and records the corrections, so
 * setup can turn the ones that generalize into guardrails before any work starts. It installs
 * nothing that keeps running; the hook is its own question.
 */
export async function learnFromPastSessions(opts: {
  readonly repo: string; readonly repoPath: string; readonly home?: string;
  readonly onCapture: (records: readonly CapturedCorrection[]) => Promise<void>;
}): Promise<MemexSyncResult> {
  // The first index covers every past session on the machine, so it gets longer.
  const res = await findCorrections({ repoPath: resolve(opts.repoPath), sinceMs: 0, maxSessions: SESSIONS_PAST, indexTimeoutMs: 600_000, home: opts.home });
  if (res.skippedReason) return { scannedSessions: res.scannedSessions, captured: 0, skippedReason: res.skippedReason };
  if (!(await deliver(res.found, opts.repo, opts.onCapture, opts.home))) {
    return { scannedSessions: res.scannedSessions, captured: 0, skippedReason: "upload failed" };
  }
  return { scannedSessions: res.scannedSessions, captured: res.found.length };
}

export interface SharedCorrection { readonly at?: string; readonly kind?: string; readonly title?: string; readonly text?: string }

/**
 * What `bsf learn-from-past` prints for setup: every correction from people's own coding sessions
 * that the factory holds for this repository, already redacted, oldest first. Setup reads this to
 * turn the lessons that generalize into guardrails before any work starts.
 */
export function renderLocalCorrections(records: readonly SharedCorrection[]): string {
  const local = records.filter((r) => r.kind === "local_hook" && typeof r.text === "string" && r.text.trim() !== "");
  if (local.length === 0) return "No corrections from past coding sessions were found.";
  const lines = [`${local.length} correction(s) from past coding sessions, oldest first:`, ""];
  local.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.at ? `[${r.at.slice(0, 10)}] ` : ""}${(r.text ?? "").trim().replace(/\r?\n+/g, " / ")}`);
  });
  return lines.join("\n");
}

export { readSent, renderSent, forgetSaid, saidPath };
