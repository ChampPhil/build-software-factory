import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { activeOf, type Guardrail, type GuardrailList } from "./guardrails.js";
import { matchesAny } from "./ui-paths.js";

/**
 * The audit record: what the nightly run already knows is in order, so each
 * night pays only for what changed.
 *
 * It lives on the data ref at `garden/audit.json`. A file read against the
 * prose rules is remembered by the hash that was read and by a fingerprint of
 * the prose rules that apply to it. A part of the product is remembered by the
 * commit at which every runtime check for it last held. Nothing here asks a
 * model anything: it only decides what is worth asking.
 */

export const AUDIT_PATH = "garden/audit.json";

export interface GardenAudit {
  readonly schema: "garden-audit/1";
  readonly commit: string;
  readonly list_version: string;
  readonly audited_at?: string;
  readonly files: Readonly<Record<string, { readonly hash: string; readonly list_version: string }>>;
  readonly parts: Readonly<Record<string, string>>;
  /** Files still waiting to be read against the prose rules, as counted when this record was written. */
  readonly files_behind?: number;
  readonly last_run?: {
    readonly at: string;
    readonly found: number;
    readonly filed: number;
    readonly waiting: number;
    readonly note?: string;
  };
}

const short = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** A fingerprint of everything one guardrail says, so a changed rule is a different rule. */
export function ruleVersion(g: Guardrail): string {
  return short(JSON.stringify([g.id, g.kind, g.rule, g.scope ?? [], g.bad ?? "", g.good ?? "", g.steps ?? [], g.must_be_true ?? [], g.covers ?? []]));
}

/** A fingerprint of the whole active list. */
export function listVersion(list: GuardrailList): string {
  return short(activeOf(list).map(ruleVersion).sort().join(","));
}

/** The active prose rules that apply to a file. A rule that names no paths applies to none. */
export function proseRulesFor(list: GuardrailList, path: string): readonly Guardrail[] {
  return activeOf(list).filter((g) => g.kind === "prose" && (g.scope ?? []).length > 0 && matchesAny(path, g.scope ?? []));
}

/** A fingerprint of the prose rules that apply to one file: it changes when a rule is added or changed for that file. */
export function fileListVersion(rules: readonly Guardrail[]): string {
  return short(rules.map(ruleVersion).sort().join(","));
}

/** Every tracked file with the hash git holds for its content, so a change is seen without reading anything. */
export function trackedHashes(root: string): ReadonlyMap<string, string> {
  const out = execFileSync("git", ["ls-files", "-s", "-z"], { cwd: root, maxBuffer: 256 * 1024 * 1024 }).toString("utf8");
  const files = new Map<string, string>();
  for (const entry of out.split("\0")) {
    // "<mode> <hash> <stage>\t<path>"; a link or a folder of another repo is not something to read.
    const m = /^(\d+) ([0-9a-f]+) \d\t(.+)$/s.exec(entry);
    if (m === null || m[1] === "160000" || m[1] === "120000") continue;
    files.set(m[3]!, m[2]!);
  }
  return files;
}

const NOT_TEXT = /\.(png|jpe?g|gif|webp|ico|bmp|tiff?|svgz|pdf|zip|gz|tgz|bz2|xz|7z|rar|jar|war|class|o|a|so|dll|dylib|exe|bin|wasm|woff2?|ttf|otf|eot|mp[34]|mov|webm|mkv|avi|wav|ogg|flac|psd|sketch|ai|parquet|sqlite3?|db|lockb?)$/i;
const NOT_WORTH = /(^|\/)(node_modules|vendor|dist|build|coverage|\.next|\.git)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$|\.min\.(js|css)$|\.map$/;

/** Whether a file is worth reading against prose rules: text a person wrote, not media, locks or build output. */
export function worthReading(path: string): boolean {
  return !NOT_TEXT.test(path) && !NOT_WORTH.test(path);
}

export interface ProseWork {
  readonly path: string;
  readonly hash: string;
  readonly rules: readonly Guardrail[];
  readonly version: string;
  /** Why it is read: never read before, changed since, or a rule that covers it is new or changed. */
  readonly why: "new" | "changed" | "rule";
}

const WHY_ORDER: Readonly<Record<ProseWork["why"], number>> = { new: 0, rule: 1, changed: 2 };

/**
 * The files that must be read against the prose rules tonight: the ones never
 * read, the ones whose hash changed, and every one a rule added or changed
 * since now covers. Anything else was read against exactly these rules and has
 * not moved.
 *
 * @param skip - files an open cleanup already claims; they are not read until it merges or closes
 */
export function proseToRead(
  list: GuardrailList,
  tracked: ReadonlyMap<string, string>,
  audit: GardenAudit | null,
  skip: ReadonlySet<string> = new Set(),
): readonly ProseWork[] {
  if (activeOf(list).every((g) => g.kind !== "prose")) return [];
  const work: ProseWork[] = [];
  for (const [path, hash] of tracked) {
    if (skip.has(path) || !worthReading(path)) continue;
    const rules = proseRulesFor(list, path);
    if (rules.length === 0) continue;
    const version = fileListVersion(rules);
    const before = audit?.files[path];
    if (before === undefined) work.push({ path, hash, rules, version, why: "new" });
    else if (before.hash !== hash) work.push({ path, hash, rules, version, why: "changed" });
    else if (before.list_version !== version) work.push({ path, hash, rules, version, why: "rule" });
  }
  // What was never read goes first, so what a night could not cover is what the next night starts with.
  return work.sort((a, b) => WHY_ORDER[a.why] - WHY_ORDER[b.why] || a.path.localeCompare(b.path));
}

/** The record with these files marked as read against the rules they were read against, and files that no longer exist forgotten. */
export function withFilesChecked(
  audit: GardenAudit,
  checked: readonly { readonly path: string; readonly hash: string; readonly version: string }[],
  tracked: ReadonlyMap<string, string>,
): GardenAudit {
  const files: Record<string, { hash: string; list_version: string }> = {};
  for (const [path, entry] of Object.entries(audit.files)) if (tracked.has(path)) files[path] = { ...entry };
  for (const c of checked) files[c.path] = { hash: c.hash, list_version: c.version };
  return { ...audit, files };
}

/** `git diff --name-only <from> <to>`; null when the older commit is not in this clone, which means anything may have changed. */
export function changedBetween(root: string, from: string, to = "HEAD"): readonly string[] | null {
  try {
    const out = execFileSync("git", ["diff", "--name-only", "-z", `${from}`, to], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
    return out.split("\0").filter((f) => f !== "");
  } catch {
    return null;
  }
}

/** The commit a checkout is at. */
export function headCommit(root: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString("utf8").trim();
}
