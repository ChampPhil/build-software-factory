import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderShippedFile } from "@bsf/shared";
import { gunzipSync } from "node:zlib";
import type { GitHub } from "../lib/github.js";

/** The factory's own repository, which upgrades come from, as the schedule workflow names it. That file is the one place a person changes it. */
export function readTrustedFactoryRepo(repoDir: string): string | null {
  const wf = join(repoDir, ".github", "workflows", "factory-schedule.yml");
  if (!existsSync(wf)) return null;
  const m = /FACTORY_REPOSITORY:\s*([\w.-]+\/[\w.-]+)/.exec(readFileSync(wf, "utf8"));
  return m?.[1] ?? null;
}

/** The branch the installer writes an upgrade to. */
const UPGRADE_BRANCH = "factory/update";
const PACKED_RUNNER = ".factory/bin/runner.tgz";

export interface ChangedFile {
  readonly filename: string;
  readonly status?: string;
  /** The blob at the pull request's head. */
  readonly sha?: string;
  readonly previous_filename?: string;
}

interface PullFacts {
  readonly head?: { readonly ref?: string; readonly sha?: string; readonly repo?: { readonly full_name?: string } | null };
  readonly base?: { readonly repo?: { readonly default_branch?: string } };
}

interface Blob { readonly content?: string; readonly encoding?: string }

const lf = (text: string): string => text.replace(/\r\n/g, "\n");
const decode = (blob: Blob): Buffer => Buffer.from(blob.content ?? "", blob.encoding === "base64" ? "base64" : "utf8");

/** Where the factory keeps the file it installs at `path`, or null for files it does not own. */
function sourceOf(path: string): string | null {
  const bin = /^\.factory\/bin\/(bsf|bsf\.cmd|VERSION)$/.exec(path);
  if (bin) return `cli/runner/${bin[1]}`;
  if (path === ".factory/bin/MANIFEST") return "cli/assets/MANIFEST";
  const prompt = /^\.factory\/prompts\/([\w.-]+)$/.exec(path);
  if (prompt) return `cli/assets/prompts/${prompt[1]}`;
  const workflow = /^\.github\/workflows\/(factory-[\w.-]+\.ya?ml)$/.exec(path);
  return workflow ? `cli/assets/workflows/${workflow[1]}` : null;
}

/**
 * True when the archive holds plain files only, each once, and they are exactly
 * the runner that `digest` names. Anything extra, linked or renamed is refused.
 */
export function packedRunnerMatches(archive: Buffer, digest: string): boolean {
  let tar: Buffer;
  try { tar = gunzipSync(archive, { maxOutputLength: 64 * 1024 * 1024 }); } catch { return false; }
  const text = (from: number, length: number): string => tar.subarray(from, from + length).toString("utf8").replace(/\0.*$/s, "");
  const files = new Map<string, string>();
  let at = 0;
  while (at + 512 <= tar.length && tar[at] !== 0) {
    const name = text(at, 100);
    const size = Number.parseInt(text(at + 124, 12).trim(), 8);
    const type = text(at + 156, 1);
    const inTree = name === "bsf.mjs" || ((name.startsWith("schema/") || name.startsWith("vendor/")) && !name.split("/").includes(".."));
    if ((type !== "0" && type !== "") || text(at + 345, 155) !== "" || !inTree || files.has(name) || !Number.isInteger(size)) return false;
    files.set(name, createHash("sha256").update(tar.subarray(at + 512, at + 512 + size)).digest("hex"));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (files.size === 0 || tar.subarray(at).some((byte) => byte !== 0)) return false;
  const listing = [...files.keys()]
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((name) => `${files.get(name)}  ${name}\n`)
    .join("");
  return createHash("sha256").update(listing).digest("hex").startsWith(digest);
}

/** The versions of the factory an upgrade may come from: its latest release and its main branch. */
async function officialRefs(gh: GitHub, upstream: string): Promise<readonly string[]> {
  const refs: string[] = [];
  const release = await gh.get<{ tag_name?: string }>(`repos/${upstream}/releases/latest`).catch(() => null);
  if (release?.tag_name) refs.push(release.tag_name);
  const repo = await gh.get<{ default_branch?: string }>(`repos/${upstream}`);
  const head = await gh.get<{ sha: string }>(`repos/${upstream}/commits/${repo.default_branch ?? "main"}`);
  refs.push(head.sha);
  return refs;
}

/**
 * The files of a pull request that are exactly what the factory itself ships, so
 * an upgrade does not count as someone editing protected files. `upstream` must
 * come from the trusted base branch, never from the pull request.
 */
export async function officialUpgradeFiles(opts: {
  readonly gh: GitHub;
  readonly upstream: string;
  readonly pull: PullFacts;
  readonly files: readonly ChangedFile[];
}): Promise<ReadonlySet<string>> {
  const { gh, upstream, pull, files } = opts;
  const none = new Set<string>();
  if (pull.head?.ref !== UPGRADE_BRANCH || pull.head.repo?.full_name !== gh.repo) return none;
  const defaultBranch = pull.base?.repo?.default_branch;
  if (!defaultBranch) return none;

  const candidates = files.filter((f) => f.sha && f.status !== "removed" && f.status !== "renamed" && (f.filename === PACKED_RUNNER || sourceOf(f.filename) !== null));
  if (candidates.length === 0) return none;
  const headVersion = lf(decode(await gh.get<Blob>(`repos/${gh.repo}/contents/.factory/bin/VERSION?ref=${pull.head.sha}`)).toString("utf8")).trim();

  for (const ref of await officialRefs(gh, upstream)) {
    const read = async (path: string): Promise<string | null> => {
      const blob = await gh.get<Blob>(`repos/${upstream}/contents/${path}?ref=${ref}`).catch(() => null);
      return blob ? lf(decode(blob).toString("utf8")) : null;
    };
    if ((await read("cli/runner/VERSION"))?.trim() !== headVersion) continue;
    const digest = headVersion.split(/\s+/)[1] ?? "";
    const official = new Set<string>();
    for (const file of candidates) {
      const bytes = decode(await gh.get<Blob>(`repos/${gh.repo}/git/blobs/${file.sha}`));
      if (file.filename === PACKED_RUNNER) {
        if (/^[0-9a-f]{12,}$/.test(digest) && packedRunnerMatches(bytes, digest)) official.add(file.filename);
        continue;
      }
      const shipped = await read(sourceOf(file.filename)!);
      // The same blanks the installer fills in, and the owner's own cron times kept as they are in this very file.
      const text = lf(bytes.toString("utf8"));
      const expected = shipped === null ? undefined : renderShippedFile(shipped, { upstream, defaultBranch, current: text });
      if (expected !== undefined && text === expected) official.add(file.filename);
    }
    return official;
  }
  return none;
}
