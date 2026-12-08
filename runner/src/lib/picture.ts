/**
 * The picture of the repo: its surfaces and the context notes (feature map,
 * fundamentals, practices, history, journeys).
 *
 * An agent builds it by reading the code and proves each start command. It
 * is an observation of the code, not a setting, so it is stored on the
 * factory's data ref (`context/picture.json`, `context/<part>.md`), not in the
 * definition. Nothing waits on a person to merge it. A person's corrections
 * live in the definition as overrides, and the loader here applies them on
 * top, so every pipeline reads the same picture through one path.
 *
 * Nothing in this file knows what a repo looks like. The library-name lists in
 * `surfaces.ts` are only hints the agent may look at.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { assertValid } from "./schema.js";
import { matchesAny } from "./ui-paths.js";
import { SURFACE_KINDS, type Surface, type SurfaceKind } from "./surfaces.js";
import { ifBroken } from "./factory-fault.js";

export const PICTURE_PATH = "context/picture.json";
export const pictureNotePath = (part: string): string => `context/${part}.md`;

/** The notes the agent writes, in the order they are shown. */
export const PICTURE_PARTS = ["fundamentals", "feature-map", "practices", "history", "journeys"] as const;
export type PicturePart = (typeof PICTURE_PARTS)[number];

export const DEFAULT_REFRESH_DAYS = 4;

export interface ProvenSurface extends Surface {
  evidence: string;
  proof: { started: true; command: string; note?: string };
}

/** A surface the agent found and could not start. Kind and paths are there when it could say what it is and which files make it. */
export interface Unproven {
  name: string;
  kind?: SurfaceKind;
  paths?: string[];
  evidence?: string;
  why: string;
}

/** A surface to look at. `unstarted` is set when the picture agent found it but could not start it. */
export interface LookSurface extends Surface {
  unstarted?: { why: string; evidence?: string };
}

export interface Picture {
  schema: "picture/1";
  built_at: string;
  commit: string;
  top_dirs?: string[];
  parts?: string[];
  surfaces: ProvenSurface[];
  unproven?: Unproven[];
  not_mapped?: { what: string; why: string }[];
}

/** What the agent proposes, before the checks below keep or reject each surface. */
export interface DraftSurface extends Surface {
  evidence?: string;
  proof?: { started?: boolean; command?: string; note?: string };
}

export interface Rejected {
  name: string;
  kind?: SurfaceKind;
  paths?: string[];
  evidence?: string;
  why: string;
}

/**
 * The part of a not-started surface worth keeping: its kind, and the paths
 * that are named files of this repo. A catch-all, or a path that matches
 * nothing, says nothing about which files make the surface, so it goes.
 * Paths are kept only together with a kind: one without the other cannot be looked at.
 */
export function placement(kind: unknown, paths: unknown, files: readonly string[]): { kind?: SurfaceKind; paths?: string[] } {
  if (typeof kind !== "string" || !(SURFACE_KINDS as readonly string[]).includes(kind) || !Array.isArray(paths)) return {};
  const named = paths.filter((p): p is string => typeof p === "string" && p.trim() !== "" && !isCatchAll(p) && files.some((f) => matchesAny(f, [p])));
  return named.length === 0 ? {} : { kind: kind as SurfaceKind, paths: named };
}

/** An entry the agent wrote under `unproven`, with its kind and paths checked the same way. */
export function cleanUnproven(entry: Unproven, files: readonly string[]): Unproven {
  // Only the fields the stored picture knows: an agent that adds others (a start command it
  // could not prove, say) must not make the whole picture unstorable.
  return {
    name: String(entry.name),
    why: String(entry.why),
    ...(typeof entry.evidence === "string" ? { evidence: entry.evidence } : {}),
    ...placement(entry.kind, entry.paths, files),
  };
}

/** A glob that names a whole folder or the whole repo says nothing about what a surface is. */
export function isCatchAll(glob: string): boolean {
  const g = glob.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  return g === "" || g === "." || /^(\*\*?|\*\*\/\*+)$/.test(g) || /^(\*\*\/)+\*+\.?\*?$/.test(g);
}

/**
 * Keep a surface only when it cites evidence, covers only paths that exist and
 * are named, and had its start command proven in the sandbox. Anything else is
 * reported, not kept: a surface nobody could start is not a surface to test.
 */
export function checkSurfaces(
  draft: readonly DraftSurface[],
  files: readonly string[],
): { kept: ProvenSurface[]; rejected: Rejected[] } {
  const kept: ProvenSurface[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  for (const s of draft) {
    const no = (why: string): void => {
      rejected.push({ name: s.name, ...placement(s.kind, s.paths, files), ...(s.evidence === undefined || s.evidence.trim() === "" ? {} : { evidence: s.evidence }), why });
    };
    if (s.evidence === undefined || s.evidence.trim() === "") {
      no("it cites no evidence from the code");
      continue;
    }
    if (s.paths.length === 0) {
      no("it names no paths");
      continue;
    }
    const wide = s.paths.find(isCatchAll);
    if (wide !== undefined) {
      no(`its path "${wide}" covers the whole repo or folder instead of the files the evidence names`);
      continue;
    }
    if (!s.paths.some((p) => files.some((f) => matchesAny(f, [p])))) {
      no("none of its paths match a file in the repo");
      continue;
    }
    if (s.proof?.started !== true || s.proof.command === undefined || s.proof.command.trim() === "") {
      no("its start command was not proven by running it in the sandbox");
      continue;
    }
    const key = `${s.kind}|${s.name}`;
    if (seen.has(key)) {
      no("another surface has the same kind and name");
      continue;
    }
    seen.add(key);
    kept.push({ ...s, evidence: s.evidence, proof: { started: true, command: s.proof.command, ...(s.proof.note === undefined ? {} : { note: s.proof.note }) } });
  }
  return { kept, rejected };
}

/** The top-level folders of a file list. */
export function topDirs(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const f of files) {
    const i = f.indexOf("/");
    if (i > 0) dirs.add(f.slice(0, i));
  }
  return [...dirs].sort();
}

const DAY_MS = 86_400_000;

export function ageDays(builtAt: string, now: string): number {
  return Math.max(0, Math.floor((Date.parse(now) - Date.parse(builtAt)) / DAY_MS));
}

/** How many moved files (renames) count as "many files moved". */
export const MANY_MOVED = 25;

export interface ChangeSummary {
  /** Top-level folders now. */
  topDirs: readonly string[];
  /** Files renamed or moved since the picture's commit. */
  moved: number;
  /** Commits since the picture's commit. */
  commits: number;
}

/** A new top-level folder, a new app, or many files moved: the shape of the repo changed. */
export function bigChange(prev: Picture, now: ChangeSummary): string | null {
  const before = new Set(prev.top_dirs ?? []);
  if (before.size > 0) {
    const added = now.topDirs.filter((d) => !before.has(d));
    if (added.length > 0) return `a new top-level folder appeared: ${added.join(", ")}`;
  }
  if (now.moved >= MANY_MOVED) return `${now.moved} files were moved`;
  return null;
}

export interface Due {
  due: boolean;
  reason: string;
  /** The commit to read changes from, when this is an update and not a full build. */
  since: string | null;
}

/** Whether to rebuild now. A quiet repo that is not old enough costs nothing. */
export function refreshDue(o: {
  picture: Picture | null;
  now: string;
  refreshDays: number;
  head: string;
  change: ChangeSummary | null;
  force?: boolean;
}): Due {
  if (o.force === true) return { due: true, reason: "forced", since: o.picture?.commit ?? null };
  if (o.picture === null) return { due: true, reason: "there is no picture yet", since: null };
  if (o.picture.commit === o.head) return { due: false, reason: "no commit since the picture was built", since: o.picture.commit };
  if (o.change !== null) {
    const big = bigChange(o.picture, o.change);
    if (big !== null) return { due: true, reason: `early, because ${big}`, since: o.picture.commit };
  }
  const age = ageDays(o.picture.built_at, o.now);
  if (age >= o.refreshDays) return { due: true, reason: `the picture is ${age} days old (refresh every ${o.refreshDays})`, since: o.picture.commit };
  return { due: false, reason: `the picture is ${age} days old (refresh every ${o.refreshDays})`, since: o.picture.commit };
}

/* -------------------------------------------------------------- the loader */

export const OVERRIDE_DIR = ".factory/definition/context";
export const OVERRIDE_PROFILE = ".factory/definition/capture-profile.json";

export interface LoadedContext {
  picture: Picture | null;
  /** The surfaces the agent proved by starting them, with the person's overrides applied on top. Anything that boots a surface reads this. */
  surfaces: Surface[];
  /**
   * Every surface a person sees or reads that is known, started or not: the
   * proven ones, and the ones the agent found but could not start (which
   * carry `unstarted`). Anything that decides whether something was looked at
   * reads this, so a repo that needs secrets to run is looked at like any other.
   */
  lookAt: LookSurface[];
  /** Each part's text: the agent's note, then the owners' corrections. */
  notes: Record<string, string>;
  /** Days since the picture was built; null when none has been. */
  ageDays: number | null;
  /** One sentence telling a reader how old the picture is. */
  freshness: string;
}

export interface ContextSource {
  /** A file on the factory's data ref, or null when it is not there. */
  data(path: string): Promise<string | null>;
  /** A file in the repo checkout (the definition), or null when it is not there. */
  repo(path: string): string | null;
}

export function diskRepo(root: string): (path: string) => string | null {
  return (path) => {
    const full = join(root, path);
    return existsSync(full) ? readFileSync(full, "utf8") : null;
  };
}

/**
 * Where a trusted step leaves the agent a read-only copy of the picture.
 *
 * The agent's container has no GitHub token on purpose, so it cannot read the
 * data ref. A step that runs before the agent, with a token, writes the
 * picture and its notes here (`bsf picture snapshot`), under the same paths
 * they have on the data ref. The folder is under /tmp/gh-aw, which the agent
 * can see (see agent-visible.ts).
 */
export const PICTURE_SNAPSHOT_DIR = "/tmp/gh-aw/agent/bsf/data";

/** The data-ref paths a picture snapshot holds: the picture and every note. Nothing else is copied. */
export const snapshotPaths = (): string[] => [PICTURE_PATH, ...[...PICTURE_PARTS, "runbook"].map(pictureNotePath)];

/**
 * A reader for the copy in `dir`, or null when there is no such folder (the
 * step that makes it did not run). A file the copy does not hold reads as
 * absent, exactly like a file missing from the data ref. It never reads a token.
 */
export function snapshotReader(dir: string = PICTURE_SNAPSHOT_DIR): ((path: string) => Promise<string | null>) | null {
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const base = resolve(dir);
  return async (path) => {
    const full = resolve(base, path);
    if (!full.startsWith(`${base}${sep}`) || !existsSync(full)) return null;
    return readFileSync(full, "utf8");
  };
}

/**
 * The one choice of where a role reads the factory's picture from: the copy
 * when there is one (inside the agent's sandbox), otherwise the data ref.
 */
export function chooseDataReader(
  fromStore: (path: string) => Promise<string | null>,
  dir: string = PICTURE_SNAPSHOT_DIR,
): (path: string) => Promise<string | null> {
  return snapshotReader(dir) ?? fromStore;
}

export function parsePicture(text: string | null): Picture | null {
  if (text === null) return null;
  try {
    const doc: unknown = JSON.parse(text);
    assertValid("picture", doc);
    return doc as Picture;
  } catch (err) {
    // A picture that does not read is the same as none: the next refresh
    // rewrites it, and every reader falls back to the person's files. It is said.
    return ifBroken("the saved picture of the product (it does not match its shape)", null, "It is treated as if there were no picture.")(err);
  }
}

/** The surfaces found but not started that still say what they are and which files make them. */
export function unstartedSurfaces(picture: Picture | null, taken: readonly Surface[]): LookSurface[] {
  const names = new Set(taken.map((s) => s.name));
  const out: LookSurface[] = [];
  for (const u of picture?.unproven ?? []) {
    if (u.kind === undefined || u.paths === undefined || u.paths.length === 0 || names.has(u.name)) continue;
    names.add(u.name);
    out.push({
      kind: u.kind, name: u.name, paths: u.paths, start: null, sizes: null,
      ...(u.kind === "other" ? { description: u.evidence ?? u.name } : {}),
      unstarted: { why: u.why, ...(u.evidence === undefined ? {} : { evidence: u.evidence }) },
    });
  }
  return out;
}

function overrideSurfaces(text: string | null): Surface[] {
  if (text === null) return [];
  try {
    const doc = JSON.parse(text) as { surfaces?: Surface[] };
    return Array.isArray(doc.surfaces) ? doc.surfaces : [];
  } catch {
    return [];
  }
}

/** A person's surface replaces the agent's of the same name; the rest are added. */
export function applyOverrides(agent: readonly Surface[], person: readonly Surface[]): Surface[] {
  const names = new Set(person.map((s) => s.name));
  return [...agent.filter((s) => !names.has(s.name)), ...person];
}

export function freshnessLine(p: Picture | null, now: string): string {
  if (p === null) {
    return "No picture of this repo has been built from the code yet, so what follows is what the owners wrote. Read the code for the rest.";
  }
  const days = ageDays(p.built_at, now);
  const when = days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`;
  return `This picture was built from the code ${when} (commit ${p.commit.slice(0, 7)}). Anything newer than that is not in it: check the code for it.`;
}

/**
 * The one way any pipeline reads the picture: the agent's notes and surfaces
 * from the data ref, with the person's override files applied on top.
 */
export async function loadContext(src: ContextSource, now: string): Promise<LoadedContext> {
  const picture = parsePicture(await src.data(PICTURE_PATH).catch(ifBroken("the saved picture of the product", null, "The conversation goes without it.")));
  const surfaces = applyOverrides(picture?.surfaces ?? [], overrideSurfaces(src.repo(OVERRIDE_PROFILE)));
  const notes: Record<string, string> = {};
  const parts = new Set<string>([...PICTURE_PARTS, "runbook"]);
  for (const part of parts) {
    const agent = picture === null ? null : await src.data(pictureNotePath(part)).catch(ifBroken("the agent's note on a part of the product", null, "The note is left out."));
    const person = src.repo(`${OVERRIDE_DIR}/${part}.md`);
    const a = agent?.trim() ?? "";
    const p = person?.trim() ?? "";
    if (a === "" && p === "") continue;
    notes[part] =
      a === ""
        ? p
        : p === ""
          ? a
          : `${a}\n\n### The owners' corrections (these win where they differ)\n\n${p}`;
  }
  return {
    picture,
    surfaces,
    lookAt: [...surfaces, ...unstartedSurfaces(picture, surfaces)],
    notes,
    ageDays: picture === null ? null : ageDays(picture.built_at, now),
    freshness: freshnessLine(picture, now),
  };
}

/** The picture as text for a prompt or a role to read. */
export function renderContext(ctx: LoadedContext, limits: Readonly<Record<string, number>> = {}): string {
  const out = [ctx.freshness];
  if (ctx.surfaces.length > 0) {
    out.push("", "## Surfaces");
    for (const s of ctx.surfaces) {
      const ev = (s as { evidence?: string }).evidence;
      out.push(`- ${s.kind} "${s.name}" covers ${s.paths.join(", ")}; starts with ${s.start ?? "an unknown command"}${ev === undefined ? "" : `. Evidence: ${ev}`}`);
    }
  }
  const unstarted = ctx.lookAt.filter((s) => s.unstarted !== undefined);
  if (unstarted.length > 0) {
    out.push("", "## Surfaces found but not started by the picture agent");
    for (const s of unstarted) out.push(`- ${s.kind} "${s.name}" covers ${s.paths.join(", ")}. It could not be started: ${s.unstarted?.why}`);
  }
  const missing = ctx.picture?.not_mapped ?? [];
  if (missing.length > 0) {
    out.push("", "## Not mapped");
    for (const m of missing) out.push(`- ${m.what}: ${m.why}`);
  }
  for (const [part, text] of Object.entries(ctx.notes)) {
    const limit = limits[part];
    out.push("", `## ${part}`, limit !== undefined && text.length > limit ? `${text.slice(0, limit)}\n[cut here; run \`bsf picture show --part ${part}\` for the rest]` : text);
  }
  return out.join("\n");
}
