import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GitHub } from "../lib/github.js";
import { packRunner, runnerTreeDigest } from "../lib/pack-runner.js";
import { keptLine, mergePolicyPaths, mergeSettings, movedLine, showValue, type AddedSetting, type KeptSetting, type MovedSetting } from "../lib/settings-merge.js";

/**
 * `bsf upgrade` — how a new factory release reaches a repository that has the factory.
 *
 * WHAT IT SOLVES
 *
 * A release used to reach a repository only when its owner ran the setup skill
 * again by hand. The files a release changes are of two kinds. The workflow
 * files in `.github/workflows/` can only be written by a person: GitHub
 * refuses the factory's App that path. Everything else the factory's App may
 * write, and almost everything a release changes is of this second kind: the
 * runner, the text each agent reads (`.github/bsf/`, imported by the role
 * workflows when a run starts) and the settings. So a daily workflow looks for
 * a newer release, writes everything the App may write onto one branch, and
 * opens one pull request. The owner approves it once; it merges by itself
 * once the repository's own checks pass.
 *
 * THE THREE STEPS (the workflow runs them in this order)
 *
 *   plan   Is there a newer release than the one installed? Reads GitHub.
 *   apply  Write the new files into the checkout. Reads the release as data
 *          and never runs a line of it, and never calls GitHub.
 *   pr     Open or update the one pull request, and switch on auto-merge.
 *
 * Nothing here chooses a repository's name: the place releases come from is
 * the one the pin workflow names, and only a person can change that file. The
 * newest release and its commit are looked up at upgrade time. The commit goes
 * into the pull request's text, and the checks on the pull request compare
 * every file with exactly that commit, so a tag that moves later changes
 * nothing.
 */

export const UPGRADE_BRANCH = "factory/upgrade";
export const UPGRADE_TITLE = "Upgrade the software factory";
const RUNNER_DIR = ".factory/bin";
const PROMPT_DIR = ".github/bsf";
const WORKFLOW_DIR = ".github/workflows/";
const PIN_WORKFLOW = ".github/workflows/factory-runner-pin.yml";

/* ------------------------------------------------------------------ versions */

export interface Version {
  readonly core: readonly [number, number, number];
  /** The release candidate number, or null for a full release. */
  readonly rc: number | null;
}

/** `1.0.2`, `v1.0.2` or `1.0.3-rc.4`; anything else is null. */
export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/.exec(text.trim());
  if (m === null) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], rc: m[4] === undefined ? null : Number(m[4]) };
}

/** Negative when `a` is older than `b`, positive when newer. A candidate is older than its release. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const d = a.core[i]! - b.core[i]!;
    if (d !== 0) return d;
  }
  if (a.rc === b.rc) return 0;
  if (a.rc === null) return 1;
  if (b.rc === null) return -1;
  return a.rc - b.rc;
}

/** The installed runner's version: the first word of `.factory/bin/VERSION`. Null when nothing is installed. */
export function installedVersion(root: string): string | null {
  const file = join(root, RUNNER_DIR, "VERSION");
  if (!existsSync(file)) return null;
  const first = readFileSync(file, "utf8").trim().split(/\s+/)[0];
  return first === undefined || first === "" ? null : first;
}

/** The one repository this checkout trusts for releases, read from the pin workflow. Null when the file is missing or names none. */
export function trustedRepository(root: string): string | null {
  const file = join(root, PIN_WORKFLOW);
  if (!existsSync(file)) return null;
  const m = /^\s*FACTORY_REPOSITORY:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\s*$/m.exec(readFileSync(file, "utf8"));
  return m === null ? null : m[1]!;
}

/**
 * The line in the pull request's text that names the commit the release was
 * taken at. The checks on the pull request read it back with the same words.
 */
export const RELEASE_COMMIT_LABEL = "Release commit: ";

/** The commit a pull request's text names, or null. Only a full 40-letter hash counts. */
export function releaseCommitFromBody(body: string): string | null {
  const m = new RegExp(`^${RELEASE_COMMIT_LABEL}([0-9a-f]{40})$`, "m").exec(body.replace(/\r/g, ""));
  return m === null ? null : m[1]!;
}

/** Said when a release is a whole number ahead: the daily upgrade does not take that step. */
export const MAJOR_JUMP_SAY =
  'This release changes how guardrails work, so the setup skill runs its guardrail step again: ask your coding agent to "update the software factory".';

/* ---------------------------------------------------------------------- plan */

export type PlanState = "no-factory" | "no-source" | "no-release" | "current" | "newer" | "major";

export interface UpgradePlan {
  readonly state: PlanState;
  readonly installed: string | null;
  readonly repo: string | null;
  readonly tag: string | null;
  readonly sha: string | null;
  /** The open upgrade pull request, if there is one. */
  readonly openPull: number | null;
  /** One plain sentence on where things stand. */
  readonly say: string;
}

/** What the plan needs from GitHub: read a path. A test hands in a fake with this one method. */
/** The identity of one build of the factory: a digest of the list of files it installs (`.factory/bin/MANIFEST`). */
export function buildIdentity(manifest: string): string {
  return createHash("sha256").update(manifest.replace(/\r\n/g, "\n")).digest("hex");
}

/** The installed build's identity, or null when the list of installed files is missing. */
export function installedBuild(root: string): string | null {
  const file = join(root, RUNNER_DIR, "MANIFEST");
  return existsSync(file) ? buildIdentity(readFileSync(file, "utf8")) : null;
}

export interface GitHubReader {
  get<T>(path: string): Promise<T>;
  readonly repo: string;
}

/** The newest full release of a repository, with the commit its tag points at. Null when it has none. */
export async function latestRelease(gh: GitHubReader, repo: string): Promise<{ readonly tag: string; readonly sha: string } | null> {
  let tag: string;
  try {
    // "Latest" is GitHub's own answer: the newest published release that is not a draft or a candidate.
    tag = (await gh.get<{ tag_name?: string }>(`repos/${repo}/releases/latest`)).tag_name ?? "";
  } catch {
    return null;
  }
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) return null;
  const ref = await gh.get<{ object: { sha: string; type: string } }>(`repos/${repo}/git/ref/tags/${tag}`);
  let sha = ref.object.sha;
  // An annotated tag points at a tag object, which points at the commit.
  if (ref.object.type === "tag") sha = (await gh.get<{ object: { sha: string } }>(`repos/${repo}/git/tags/${sha}`)).object.sha;
  return /^[0-9a-f]{40}$/.test(sha) ? { tag, sha } : null;
}

/** The identity of the build a release holds, read from its list of installed files. Null when it cannot be read. */
export async function releaseBuild(gh: GitHubReader, repo: string, sha: string): Promise<string | null> {
  try {
    const f = await gh.get<{ content?: string; encoding?: string }>(`repos/${repo}/contents/skill/assets/MANIFEST?ref=${sha}`);
    if (typeof f.content !== "string" || f.encoding !== "base64") return null;
    return buildIdentity(Buffer.from(f.content, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/** The open pull request on the upgrade branch, or null. */
export async function openUpgradePull(gh: GitHubReader): Promise<number | null> {
  const owner = gh.repo.split("/")[0] ?? "";
  const open = await gh.get<{ number: number }[]>(`repos/${gh.repo}/pulls?state=open&head=${owner}:${UPGRADE_BRANCH}`);
  return open[0]?.number ?? null;
}

export async function planUpgrade(opts: { readonly root: string; readonly gh: GitHubReader }): Promise<UpgradePlan> {
  const installed = installedVersion(opts.root);
  const base = { installed, repo: null, tag: null, sha: null, openPull: null } as const;
  if (installed === null) return { ...base, state: "no-factory", say: "No factory is installed here (there is no .factory/bin/VERSION), so there is nothing to upgrade." };
  const have = parseVersion(installed);
  const source = trustedRepository(opts.root);
  if (source === null || have === null) {
    return {
      ...base,
      state: "no-source",
      say: "The factory cannot tell where its releases come from: the file .github/workflows/factory-runner-pin.yml is missing, or it does not name a repository. Run the setup skill once to put it back.",
    };
  }
  const openPull = await openUpgradePull(opts.gh);
  const latest = await latestRelease(opts.gh, source);
  if (latest === null) {
    return { ...base, state: "no-release", repo: source, openPull, say: `${source} has no published release to upgrade to.` };
  }
  const newest = parseVersion(latest.tag)!;
  // The number does not change when the factory does (the owner keeps every change on one
  // version), so a release with the same number can still be a newer build. The list of
  // files it installs tells: if it differs from the one installed, there is something to take.
  if (compareVersions(newest, have) === 0) {
    const mine = installedBuild(opts.root);
    const theirs = mine === null ? null : await releaseBuild(opts.gh, source, latest.sha);
    if (mine !== null && theirs !== null && mine !== theirs) {
      return {
        ...base,
        state: "newer",
        repo: source,
        tag: latest.tag,
        sha: latest.sha,
        openPull,
        say: `A newer build of ${latest.tag} is out. This repository has the same version number (${installed}), but its files are not the release's files.`,
      };
    }
  }
  if (compareVersions(newest, have) <= 0) {
    return { ...base, state: "current", repo: source, tag: latest.tag, sha: latest.sha, openPull, say: `The factory is up to date: ${installed} is the newest release.` };
  }
  if (newest.core[0] > have.core[0]) {
    return { ...base, state: "major", repo: source, tag: latest.tag, sha: latest.sha, openPull, say: MAJOR_JUMP_SAY };
  }
  return {
    ...base,
    state: "newer",
    repo: source,
    tag: latest.tag,
    sha: latest.sha,
    openPull,
    say: `A newer factory release is out: ${latest.tag} (this repository has ${installed}).`,
  };
}

/* --------------------------------------------------------------------- apply */

export interface WorkflowChanges {
  /** False when the installed copy has no record of what it was installed from, so nothing can be compared. */
  readonly known: boolean;
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface UpgradeResult {
  readonly status: "applied" | "nothing" | "refused";
  /** Why it did nothing or refused, in plain words. */
  readonly say: string;
  readonly from: string | null;
  readonly to: string | null;
  /** Every path written or removed, relative to the checkout. */
  readonly written: readonly string[];
  readonly removed: readonly string[];
  /** Paths that must be executable in git. */
  readonly executable: readonly string[];
  readonly moved: readonly MovedSetting[];
  readonly kept: readonly KeptSetting[];
  readonly added: readonly AddedSetting[];
  readonly policyAdded: readonly { readonly list: string; readonly path: string }[];
  readonly workflows: WorkflowChanges;
  readonly problems: readonly string[];
  /** The commit of the release the files came from; null when nothing was written. */
  readonly sha: string | null;
  readonly body: string;
}

const EMPTY_WORKFLOWS: WorkflowChanges = { known: true, changed: [], added: [], removed: [] };

function refuse(say: string, from: string | null, to: string | null = null): UpgradeResult {
  return { status: "refused", say, from, to, written: [], removed: [], executable: [], moved: [], kept: [], added: [], policyAdded: [], workflows: EMPTY_WORKFLOWS, problems: [], sha: null, body: "" };
}

const lf = (s: string): string => s.replace(/\r\n/g, "\n");

/** Every regular file under a folder, as forward-slash paths relative to it. A link is refused: a release is data, never a way to read another file. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(join(dir, r));
      if (st.isSymbolicLink()) throw new Error(`${r} is a link, which a release never contains`);
      if (st.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk("");
  return out;
}

/** The record of what a release installs: `<sha256>  <path>` lines. */
export function parseManifest(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of lf(text).split("\n")) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    if (m !== null) out.set(m[2]!, m[1]!);
  }
  return out;
}

/**
 * Which workflow files a release changes, compared with the release this
 * repository was installed from. The two records of what each release ships
 * are compared, not the files on disk: a repository's role workflow carries
 * its own sandbox hosts, so it never equals the release's file, but it still
 * equals what the old release shipped plus the same edit.
 */
export function workflowChanges(oldManifest: string | null, newManifest: string): WorkflowChanges {
  if (oldManifest === null) return { known: false, changed: [], added: [], removed: [] };
  const before = parseManifest(oldManifest);
  const after = parseManifest(newManifest);
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [path, hash] of after) {
    if (!path.startsWith(WORKFLOW_DIR)) continue;
    if (!before.has(path)) added.push(path);
    else if (before.get(path) !== hash) changed.push(path);
  }
  for (const path of before.keys()) if (path.startsWith(WORKFLOW_DIR) && !after.has(path)) removed.push(path);
  return { known: true, changed: changed.sort(), added: added.sort(), removed: removed.sort() };
}

/** The part of a changelog between two versions, newest first, as lines of Markdown. */
export function releaseNotes(changelog: string, from: string | null, to: string, limit = 8000): string[] {
  const sections = lf(changelog).split(/\n(?=## )/).filter((x) => x.startsWith("## "));
  const version = (x: string): string | undefined => /^## \[?v?(\d+\.\d+\.\d+[\w.-]*)/.exec(x)?.[1];
  const wanted = to.replace(/^v/, "");
  const first = sections.findIndex((x) => version(x) === wanted);
  if (first < 0) return [];
  const out: string[] = [];
  for (const x of sections.slice(first)) {
    if (from !== null && version(x) === from.replace(/^v/, "")) break;
    out.push(x.trim().replace(/^## /, "#### ").replace(/^### /gm, "##### "), "");
    if (from === null) break;
  }
  const joined = out.join("\n").trim();
  return (joined.length > limit ? `${joined.slice(0, limit)}\n\n[cut: the rest is in the CHANGELOG]` : joined).split("\n");
}

export interface DefinitionMerge {
  readonly moved: readonly MovedSetting[];
  readonly kept: readonly KeptSetting[];
  readonly added: readonly AddedSetting[];
  readonly policyAdded: readonly { readonly list: string; readonly path: string }[];
  readonly problems: readonly string[];
}

/**
 * Bring the repository's definition files up to a release's, writing through `put`.
 * A file the release adds is added. `factory.yaml` moves each setting that is
 * still an old default (see settings-merge.ts), and `policy.yaml` gains the
 * protections no earlier release had. Every other file is the owner's and is
 * not touched.
 */
export function mergeDefinition(root: string, assets: string, put: (rel: string, data: Buffer) => void): DefinitionMerge {
  let moved: readonly MovedSetting[] = [];
  let kept: readonly KeptSetting[] = [];
  let added: readonly AddedSetting[] = [];
  let policyAdded: readonly { list: string; path: string }[] = [];
  const problems: string[] = [];
  for (const f of filesUnder(join(assets, "definition"))) {
    const rel = `.factory/definition/${f}`;
    const data = readFileSync(join(assets, "definition", f));
    const have = existsSync(join(root, rel)) ? readFileSync(join(root, rel)) : null;
    if (have === null) {
      put(rel, data);
    } else if (f === "factory.yaml") {
      const merged = mergeSettings(lf(have.toString("utf8")), lf(data.toString("utf8")));
      if (merged.problem !== undefined) problems.push(merged.problem);
      moved = merged.moved;
      kept = merged.kept;
      added = merged.added;
      if (merged.text !== lf(have.toString("utf8"))) put(rel, Buffer.from(merged.text));
    } else if (f === "policy.yaml") {
      const merged = mergePolicyPaths(lf(have.toString("utf8")), lf(data.toString("utf8")));
      if (merged.problem !== undefined) problems.push(merged.problem);
      policyAdded = merged.added;
      if (merged.text !== lf(have.toString("utf8"))) put(rel, Buffer.from(merged.text));
    }
  }
  return { moved, kept, added, policyAdded, problems };
}

/**
 * Only the definition step, written straight into a checkout. The setup
 * skill's installer runs this on an update, so a repository that is brought up
 * to date by hand has its settings moved by the same rule as one brought up
 * by the daily pull request.
 */
export function mergeDefinitionInto(root: string, assets: string, dryRun = false): DefinitionMerge & { readonly written: readonly string[] } {
  const written: string[] = [];
  const merged = mergeDefinition(root, assets, (rel, data) => {
    if (rel.startsWith(WORKFLOW_DIR) || rel.includes("..")) throw new Error(`the upgrade tried to write ${rel}`);
    written.push(rel);
    if (dryRun) return;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  });
  return { ...merged, written };
}

/** The settings part of a pull request's text, one line each, as plain sentences. */
export function settingsSection(r: Pick<DefinitionMerge, "moved" | "kept" | "added" | "problems">): string[] {
  const lines = [
    ...r.moved.map((m) => `- ${capital(movedLine(m))}.`),
    ...r.added.map((a) => `- New setting, ${a.label}: ${showValue(a.value)}.`),
    ...r.kept.map((k) => `- ${capital(keptLine(k))}.`),
  ];
  const out = lines.length === 0 ? ["Your settings already match this release. Nothing was changed."] : lines;
  for (const p of r.problems) out.push("", p);
  return out;
}

/**
 * Write a release's files into a checkout. Reads the release only as files.
 *
 * root: the repository's checkout.
 * release: a checkout of the factory's repository at the release (it holds `skill/`).
 * sha: the commit that checkout is at. It goes into the pull request's text, where the checks read it.
 * dryRun: work out and report everything, write nothing.
 *
 * It writes only where the App may: never under `.github/workflows/`. A
 * release that changes a workflow file gets that said in the result (and in
 * the pull request), and the file is left for a person.
 */
export function applyUpgrade(opts: { readonly root: string; readonly release: string; readonly sha: string; readonly dryRun?: boolean }): UpgradeResult {
  const { root, release, sha } = opts;
  const dry = opts.dryRun === true;
  const runnerSrc = join(release, "skill/runner");
  const assets = join(release, "skill/assets");
  const from = installedVersion(root);
  if (from === null) return refuse("No factory is installed here, so there is nothing to upgrade.", null);
  if (!existsSync(join(runnerSrc, "VERSION")) || !existsSync(join(runnerSrc, "bsf.mjs")) || !existsSync(assets)) {
    return refuse("The release folder is missing the factory's files (skill/runner or skill/assets), so nothing was changed.", from);
  }
  const versionLine = readFileSync(join(runnerSrc, "VERSION"), "utf8").trim();
  const to = versionLine.split(/\s+/)[0] ?? "";
  const next = parseVersion(to);
  const have = parseVersion(from);
  if (next === null || have === null) return refuse(`The versions could not be read (${from} installed, ${to === "" ? "none" : to} in the release), so nothing was changed.`, from, to);
  if (!/^[0-9a-f]{40}$/.test(sha)) return refuse("The release's commit is not a full commit hash, so nothing was changed.", from, to);
  if (compareVersions(next, have) < 0) {
    return { ...refuse(`This repository already has ${from}; the release holds ${to}, which is not newer.`, from, to), status: "nothing" };
  }
  if (compareVersions(next, have) === 0) {
    // Same number: take the release only if it is a different build, by the list of files it installs.
    const mine = installedBuild(root);
    const manifestFile = join(assets, "MANIFEST");
    const theirs = existsSync(manifestFile) ? buildIdentity(readFileSync(manifestFile, "utf8")) : null;
    if (mine === null || theirs === null || mine === theirs) {
      return { ...refuse(`This repository already has this build of ${from}, so there is nothing newer to take.`, from, to), status: "nothing" };
    }
  }
  if (next.core[0] > have.core[0]) return refuse(MAJOR_JUMP_SAY, from, to);
  // The runner is checked against the fingerprint its own VERSION records, so a release
  // that was cut half-way, or altered, stops here and is never packed into the repository.
  const recorded = versionLine.split(/\s+/)[1];
  if (recorded === undefined || !runnerTreeDigest(runnerSrc).startsWith(recorded)) {
    return refuse("The release's runner does not match the fingerprint it says it has, so nothing was changed.", from, to);
  }

  const written: string[] = [];
  const removed: string[] = [];
  const problems: string[] = [];
  const bytes = (rel: string): Buffer | null => (existsSync(join(root, rel)) ? readFileSync(join(root, rel)) : null);
  const same = (a: Buffer | null, b: Buffer): boolean => a !== null && lf(a.toString("latin1")) === lf(b.toString("latin1"));
  const put = (rel: string, data: Buffer): void => {
    // The one rule that matters most here: the App is refused this folder, and the
    // upgrade does not try. A workflow change is reported, never written.
    if (rel.startsWith(WORKFLOW_DIR) || rel.includes("..")) throw new Error(`the upgrade tried to write ${rel}`);
    if (same(bytes(rel), data)) return;
    written.push(rel);
    if (dry) return;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), data);
  };
  const putIfAbsent = (rel: string, data: Buffer): void => {
    if (!existsSync(join(root, rel))) put(rel, data);
  };
  /**
   * Files the factory ships into a folder: replaced, and removed when the
   * release no longer ships them. `mine` says which files already there are
   * the factory's to remove. A folder the repository also writes to (its own
   * rule packs sit beside the shipped ones) passes one, so that a file the
   * factory never shipped is the owner's and stays.
   */
  const replaceFolder = (src: string, dest: string, mine: (name: string) => boolean = () => true): void => {
    const shipped = new Set<string>();
    for (const f of filesUnder(src)) {
      shipped.add(`${dest}/${f}`);
      put(`${dest}/${f}`, readFileSync(join(src, f)));
    }
    for (const f of filesUnder(join(root, dest))) {
      const rel = `${dest}/${f}`;
      if (shipped.has(rel) || !mine(f)) continue;
      removed.push(rel);
      if (!dry) rmSync(join(root, rel));
    }
  };

  // What the installed release shipped, read before it is replaced.
  const oldManifest = existsSync(join(root, RUNNER_DIR, "MANIFEST")) ? readFileSync(join(root, RUNNER_DIR, "MANIFEST"), "utf8") : null;
  const newManifestFile = join(assets, "MANIFEST");
  const newManifest = existsSync(newManifestFile) ? readFileSync(newManifestFile, "utf8") : "";
  const workflows = newManifest === "" ? { known: false, changed: [], added: [], removed: [] } : workflowChanges(oldManifest, newManifest);

  // 1. The runner: launchers and VERSION as they are, the rest as one archive.
  for (const f of ["bsf", "bsf.cmd", "VERSION"]) put(`${RUNNER_DIR}/${f}`, readFileSync(join(runnerSrc, f)));
  const packed = packRunner(runnerSrc);
  // The archive's bytes depend on the compressor, so it is rewritten only when VERSION changed (it has: the release is newer).
  if (!dry) {
    mkdirSync(join(root, RUNNER_DIR), { recursive: true });
    writeFileSync(join(root, `${RUNNER_DIR}/runner.tgz`), packed);
  }
  written.push(`${RUNNER_DIR}/runner.tgz`);
  if (newManifest !== "") put(`${RUNNER_DIR}/MANIFEST`, Buffer.from(newManifest));
  const shippedBin = new Set(["bsf", "bsf.cmd", "VERSION", "runner.tgz", "MANIFEST"]);
  for (const f of filesUnder(join(root, RUNNER_DIR))) {
    if (shippedBin.has(f)) continue;
    removed.push(`${RUNNER_DIR}/${f}`);
    if (!dry) rmSync(join(root, RUNNER_DIR, f));
  }
  if (!dry && process.platform !== "win32") chmodSync(join(root, RUNNER_DIR, "bsf"), 0o755);

  // 2. What each agent reads, and the shipped rule packs: the factory's own, replaced whole.
  replaceFolder(join(assets, "bsf"), PROMPT_DIR);
  const shippedBefore = oldManifest === null ? new Map<string, string>() : parseManifest(oldManifest);
  replaceFolder(join(assets, "rules"), ".factory/rules", (name) => shippedBefore.has(`.factory/rules/${name}`));

  // 3. The definition: the owner's files stay theirs; defaults move only where the owner never chose.
  const definition = mergeDefinition(root, assets, put);
  const { moved, kept, added, policyAdded } = definition;
  problems.push(...definition.problems);
  // 4. New guardrail files, request forms and gh-aw pins are added when the repository has none; never replaced.
  for (const [src, dest] of [["guardrails", ".factory/guardrails"], ["issue-forms", ".github/ISSUE_TEMPLATE"], ["aw", ".github/aw"]] as const) {
    for (const f of filesUnder(join(assets, src))) putIfAbsent(`${dest}/${f}`, readFileSync(join(assets, src, f)));
  }

  const notesFile = join(assets, "CHANGELOG.md");
  const notes = existsSync(notesFile) ? releaseNotes(readFileSync(notesFile, "utf8"), from, to) : [];
  const result: UpgradeResult = {
    status: "applied",
    say: `Upgraded the files from ${from} to ${to}.`,
    from,
    to,
    written,
    removed,
    executable: [`${RUNNER_DIR}/bsf`],
    moved,
    kept,
    added,
    policyAdded,
    workflows,
    problems,
    sha,
    body: "",
  };
  return { ...result, body: upgradeBody(result, notes) };
}

/* ----------------------------------------------------------------- the words */

/** The line that tells the owner what to do, when GitHub will merge the pull request by itself. */
export const WHAT_TO_DO_AUTO =
  "**What to do: press Approve. That is all.** When your repository's usual checks pass, it merges by itself. It skips no rule your repository already has.";

/** The same line when the owner has to press Merge too, saying why in plain words. */
export function whatToDoByHand(why: string): string {
  return `**What to do: press Approve, then press Merge once the checks pass.** ${why}`;
}

/** Why GitHub will not merge it by itself, when the repository has auto-merge turned off. */
export const AUTO_MERGE_OFF =
  "It cannot merge by itself because this repository has auto-merge turned off. To let these pull requests merge by themselves from now on, turn on Settings → General → Allow auto-merge.";

/** GitHub's own words when it refuses to turn on auto-merge for a repository whose branch has no rule. */
export const NO_BRANCH_RULE =
  "It cannot merge by itself because the main branch has no rule that asks for checks, and GitHub only merges by itself when there is one. To turn it on, add a branch rule for the main branch that requires the factory's checks (Settings → Branches).";

/**
 * What GitHub said when a call failed, in its own words. The first line of an
 * error only names the call, so the reason is read from the rest: a `message`
 * in GitHub's JSON, or else the last line the command printed.
 */
export function githubSaid(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const quoted = [...text.matchAll(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? "");
  const last = text.split("\n").map((l) => l.replace(/^gh:\s*/, "").trim()).filter((l) => l !== "").pop();
  const said = quoted.pop() ?? last ?? text;
  return /protected branch rules not configured/i.test(said) ? NO_BRANCH_RULE : said;
}

/** The command that updates the skill, as the project's own README gives it. */
export const SKILL_UPDATE_COMMAND = "npx skills update -g";

/**
 * The pull request's text. Plain English, starting from what the thing is,
 * with the one thing the owner does stated near the top.
 */
export function upgradeBody(r: UpgradeResult, notes: readonly string[]): string {
  const to = r.to ?? "the new release";
  // The number does not change when the factory does, so say "build" when it is the same number.
  const sameNumber = r.from !== null && r.to !== null && r.from === r.to;
  const out: string[] = [
    sameNumber ? `## The factory has a newer build of ${to}` : `## The factory has a new release: ${to}`,
    "",
    `The factory is the set of files in your repository that run your agents. This repository has ${sameNumber ? `an older build of ${r.from}` : (r.from ?? "an older release")}. A newer copy has been published, and this pull request brings yours up to date.`,
    "",
    WHAT_TO_DO_AUTO,
    "",
    "### What changes in your files",
    "",
    "- The factory's program (in `.factory/bin`) is replaced with the one from this release.",
  ];
  const prompts = r.written.filter((p) => p.startsWith(`${PROMPT_DIR}/`)).length;
  const goneRules = r.written.filter((p) => p.startsWith(".factory/rules/")).length;
  if (prompts > 0) out.push(`- The text each agent reads before it works (in \`.github/bsf\`): ${prompts} file${prompts === 1 ? "" : "s"} updated.`);
  if (goneRules > 0) out.push(`- The rule packs the factory ships (in \`.factory/rules\`): ${goneRules} file${goneRules === 1 ? "" : "s"} updated.`);
  for (const p of r.policyAdded) {
    if (p.list === "pipelines.gardening.may_change") out.push("- Gardening can now add or tighten guardrails. The usual checks still apply.");
    else out.push(`- A new protection is added to your policy: changes to \`${p.path}\` need a trusted person's approval, as workflow files already do.`);
  }
  const fresh = r.written.filter((p) => /^\.factory\/(definition|guardrails)\//.test(p) && !["factory.yaml", "policy.yaml"].some((f) => p.endsWith(`/${f}`)));
  if (fresh.length > 0) out.push(`- New files this release adds: ${fresh.map((f) => `\`${f}\``).join(", ")}.`);
  if (r.removed.length > 0) out.push(`- ${r.removed.length} file${r.removed.length === 1 ? "" : "s"} the release no longer ships ${r.removed.length === 1 ? "is" : "are"} removed.`);

  out.push("", "### Your settings", "", ...settingsSection(r));

  if (!r.workflows.known) {
    out.push(
      "",
      "### One thing this pull request cannot do",
      "",
      "Your copy has no record of the release it came from, so the factory cannot tell whether this release changes any workflow file. The factory's GitHub App is not allowed to change those files. To be sure they are current, run `" +
        SKILL_UPDATE_COMMAND +
        "` once on your computer, then tell your coding agent: \"update the software factory\".",
    );
  } else if (r.workflows.changed.length + r.workflows.added.length + r.workflows.removed.length > 0) {
    const all = [...r.workflows.changed, ...r.workflows.added, ...r.workflows.removed].map((p) => p.slice(WORKFLOW_DIR.length));
    const shown = all.slice(0, 8).map((f) => `\`${f}\``).join(", ");
    out.push(
      "",
      "### One thing this pull request cannot do",
      "",
      `This release also changes workflow files (${shown}${all.length > 8 ? `, and ${all.length - 8} more` : ""}). GitHub does not let the factory's App change those, so they are not in this pull request. After you merge it, run \`${SKILL_UPDATE_COMMAND}\` once on your computer, then tell your coding agent: "update the software factory". Until you do, those workflow files stay as they are.`,
    );
  }
  if (r.sha !== null) {
    out.push(
      "",
      "### How this pull request is checked",
      "",
      "The checks on this pull request fetch the release from the repository your default branch trusts, at exactly this commit, and compare every changed file with it. Do not edit this line.",
      "",
      `${RELEASE_COMMIT_LABEL}${r.sha}`,
    );
  }
  if (notes.length > 0) out.push("", "### What the release says", "", ...notes);
  out.push("");
  return out.join("\n");
}

function capital(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}

/* ------------------------------------------------------------------------ pr */

export interface UpgradePrResult {
  readonly number: number;
  readonly url: string;
  readonly created: boolean;
  readonly autoMerge: boolean;
  /** Why auto-merge could not be switched on, when it could not. */
  readonly autoMergeWhy: string | null;
}

/** What opening the pull request needs from GitHub. */
export type GitHubWriter = Pick<GitHub, "get" | "send" | "repo">;

interface PullRef {
  readonly number: number;
  readonly html_url: string;
  readonly node_id: string;
}

/**
 * Open the upgrade pull request, or bring the open one up to date, and ask
 * GitHub to merge it once the repository's own rules allow. Auto-merge is
 * GitHub's: it waits for every required check and review, so it never goes
 * around a rule the repository has set.
 */
export async function openOrUpdateUpgradePr(opts: { readonly gh: GitHubWriter; readonly base: string; readonly body: string; readonly title?: string }): Promise<UpgradePrResult> {
  const { gh } = opts;
  const owner = gh.repo.split("/")[0] ?? "";
  const title = opts.title ?? UPGRADE_TITLE;
  const open = await gh.get<PullRef[]>(`repos/${gh.repo}/pulls?state=open&head=${owner}:${UPGRADE_BRANCH}`);
  let pull: PullRef;
  let created = false;
  if (open[0] === undefined) {
    pull = await gh.send<PullRef>("POST", `repos/${gh.repo}/pulls`, { title, head: UPGRADE_BRANCH, base: opts.base, body: opts.body });
    created = true;
  } else {
    pull = open[0];
    await gh.send("PATCH", `repos/${gh.repo}/pulls/${pull.number}`, { title, body: opts.body });
  }
  let why: string | null = null;
  let on = false;
  // The repository's own setting is the usual reason, so it is read first and said as it is.
  const allowed = await gh.get<{ allow_auto_merge?: boolean }>(`repos/${gh.repo}`).then((x) => x.allow_auto_merge, () => undefined);
  if (allowed === false) why = AUTO_MERGE_OFF;
  for (const method of allowed === false ? [] : ["SQUASH", "MERGE", "REBASE"]) {
    try {
      const res = await gh.send<{ errors?: { message?: string }[] }>("POST", "graphql", {
        query: "mutation($id: ID!, $m: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $m }) { pullRequest { number } } }",
        variables: { id: pull.node_id, m: method },
      });
      const err = res.errors?.[0]?.message;
      if (err === undefined) {
        on = true;
        break;
      }
      // Left on by an earlier run: the pull request is already set to merge.
      if (/already/i.test(err)) {
        on = true;
        why = null;
        break;
      }
      // GitHub only turns on "merge when ready" for a pull request that is not ready yet. One that
      // already meets every rule has nothing to wait for, so it is merged now: the same result the
      // owner asked for by allowing auto-merge, and the rules it met are the ones GitHub enforces.
      if (/clean status/i.test(err)) {
        try {
          await gh.send("PUT", `repos/${gh.repo}/pulls/${pull.number}/merge`, { merge_method: method.toLowerCase() });
          on = true;
          why = null;
          break;
        } catch (e) {
          why = githubSaid(e);
          if (!/merge method/i.test(why)) break;
          continue;
        }
      }
      why = err;
      // Another merge method may be the one the repository allows; any other answer will not change by trying again.
      if (!/merge method/i.test(err)) break;
    } catch (e) {
      why = githubSaid(e);
      break;
    }
  }
  if (!on) {
    // The top line is the one the owner acts on, so it is the one that changes.
    const reason = why === AUTO_MERGE_OFF || why === NO_BRANCH_RULE ? why : `GitHub would not set it to merge by itself (${why ?? "it gave no reason"}).`;
    const body = opts.body.includes(WHAT_TO_DO_AUTO) ? opts.body.replace(WHAT_TO_DO_AUTO, whatToDoByHand(reason)) : `${opts.body}\n\n${whatToDoByHand(reason)}\n`;
    await gh.send("PATCH", `repos/${gh.repo}/pulls/${pull.number}`, { body });
  }
  return { number: pull.number, url: pull.html_url, created, autoMerge: on, autoMergeWhy: on ? null : why };
}

/** Close an upgrade pull request that is no longer needed, saying why on it. */
export async function closeUpgradePr(gh: GitHubWriter, number: number, installed: string): Promise<void> {
  await gh.send("POST", `repos/${gh.repo}/issues/${number}/comments`, {
    body: `This repository is already on factory release ${installed}, so this upgrade is not needed any more. Closing it.`,
  });
  await gh.send("PATCH", `repos/${gh.repo}/pulls/${number}`, { state: "closed" });
}
