/**
 * `bsf picture ...`: the picture of the repo.
 *
 *   bsf picture due [--force]         is a rebuild due? (step outputs: due, reason)
 *   bsf picture collect --out DIR     what the agent reads: the files, the hints, what was built last time and the commits since
 *   bsf picture write --dir DIR       check the agent's draft, then store the picture on the data ref (no pull request)
 *   bsf picture show [--part NAME]    the picture as every pipeline reads it, the owners' corrections applied
 *   bsf picture snapshot --out DIR    a read-only copy of the picture and its notes, for the agent's sandbox (which has no token)
 *
 * The picture is an observation of the code. It is stored on the factory's
 * data ref, so a rebuild needs neither a pull request nor a person.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FactoryStore, json } from "../lib/store.js";
import type { GitHub } from "../lib/github.js";
import { assertValid } from "../lib/schema.js";
import { discoverSurfaces, listFiles } from "../lib/surfaces.js";
import { guidanceFor } from "../lib/surface-guidance.js";
import {
  DEFAULT_REFRESH_DAYS, PICTURE_PARTS, PICTURE_PATH, checkSurfaces, chooseDataReader, snapshotPaths, cleanUnproven, diskRepo, loadContext, pictureNotePath, refreshDue, renderContext, topDirs,
  type ChangeSummary, type ContextSource, type DraftSurface, type Due, type LoadedContext, type Picture, type ProvenSurface, type Unproven,
} from "../lib/picture.js";
import { recordReport } from "./sandbox-reports.js";
import { MANIFEST_PATH } from "./sandbox.js";
import { factoryBroke, ifBroken } from "../lib/factory-fault.js";

const git = (root: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch {
    return null;
  }
};

/** What changed in the repo since a commit; null when git cannot say (a shallow clone, an unknown commit). */
export function changeSince(root: string, since: string, files: readonly string[]): ChangeSummary | null {
  const log = git(root, ["rev-list", "--count", `${since}..HEAD`]);
  if (log === null) return null;
  const names = git(root, ["diff", "--name-status", "-M", `${since}..HEAD`]) ?? "";
  const moved = names.split("\n").filter((l) => l.startsWith("R")).length;
  return { topDirs: topDirs(files), moved, commits: Number(log) || 0 };
}

export async function pictureDue(o: {
  store: FactoryStore;
  root: string;
  now: string;
  refreshDays: number;
  force?: boolean;
}): Promise<Due & { head: string }> {
  const head = git(o.root, ["rev-parse", "HEAD"]) ?? "unknown";
  const picture = await o.store.get<Picture>(PICTURE_PATH, "picture").catch(ifBroken("the saved picture of the product", null, "A new one is made."));
  const change = picture === null || picture.commit === head ? null : changeSince(o.root, picture.commit, listFiles(o.root));
  const due = refreshDue({ picture, now: o.now, refreshDays: o.refreshDays, head, change, ...(o.force === true ? { force: true } : {}) });
  return { ...due, head };
}

/** Everything the agent is given, as files: it reads them and the code, and runs the apps. */
export async function collect(o: { store: FactoryStore; root: string; out: string; since: string | null }): Promise<void> {
  mkdirSync(o.out, { recursive: true });
  const files = listFiles(o.root);
  const previous = await o.store.get<Picture>(PICTURE_PATH, "picture").catch(ifBroken("the saved picture of the product", null, "A new one is made from scratch."));
  const commits = o.since === null ? null : git(o.root, ["log", "--no-merges", "--format=%h %s", "--name-only", `${o.since}..HEAD`]);
  const brief = {
    head: git(o.root, ["rev-parse", "HEAD"]) ?? "unknown",
    since: o.since,
    top_dirs: topDirs(files),
    files,
    // Library names and manifests: hints about where to look, never an answer.
    hints: discoverSurfaces(o.root),
    previous,
  };
  writeFileSync(join(o.out, "brief.json"), json(brief));
  if (commits !== null) writeFileSync(join(o.out, "commits-since.txt"), `${commits}\n`);
  mkdirSync(join(o.out, "previous"), { recursive: true });
  for (const part of [...PICTURE_PARTS, "runbook"]) {
    const text = await o.store.data.read(pictureNotePath(part)).catch(ifBroken("the agent's note on a part of the product", null, "The note is left out."));
    if (text !== null) writeFileSync(join(o.out, "previous", `${part}.md`), text);
  }
}

export interface WriteResult {
  picture: Picture;
  rejected: { name: string; why: string }[];
  repairs: number;
}

/**
 * Check the agent's draft and store it. A surface without evidence, with a
 * catch-all path, or with a start command that was not proven is reported and
 * not kept. A proven start the sandbox does not have yet is sent to the
 * existing sandbox repair path, which lands by itself only when it cannot
 * widen what an agent may reach.
 */
export async function writePicture(o: {
  store: FactoryStore;
  root: string;
  dir: string;
  now: string;
}): Promise<WriteResult> {
  const draftFile = join(o.dir, "draft.json");
  if (!existsSync(draftFile)) throw new Error("the agent wrote no draft.json, so there is no picture to store");
  const draft = JSON.parse(readFileSync(draftFile, "utf8")) as {
    surfaces?: DraftSurface[];
    unproven?: Unproven[];
    not_mapped?: { what: string; why: string }[];
  };
  const files = listFiles(o.root);
  const { kept, rejected } = checkSurfaces(draft.surfaces ?? [], files);
  const picture: Picture = {
    schema: "picture/1",
    built_at: o.now,
    commit: git(o.root, ["rev-parse", "HEAD"]) ?? "unknown",
    top_dirs: topDirs(files),
    surfaces: kept,
    ...(rejected.length + (draft.unproven?.length ?? 0) === 0 ? {} : { unproven: [...(draft.unproven ?? []).map((u) => cleanUnproven(u, files)), ...rejected] }),
    ...((draft.not_mapped?.length ?? 0) === 0 ? {} : { not_mapped: draft.not_mapped as { what: string; why: string }[] }),
  };
  const parts: string[] = [];
  const changes: { path: string; content: string | null }[] = [];
  for (const part of [...PICTURE_PARTS, "runbook"]) {
    const f = join(o.dir, `${part}.md`);
    if (!existsSync(f)) continue;
    const text = readFileSync(f, "utf8").trim();
    if (text === "") continue;
    parts.push(part);
    changes.push({ path: pictureNotePath(part), content: `${text}\n` });
  }
  picture.parts = parts;
  assertValid("picture", picture);
  changes.push({ path: PICTURE_PATH, content: json(picture) });
  await o.store.put(changes, `picture: built from ${picture.commit.slice(0, 7)}`);

  const repairs = await proposeRepairs(o.store, o.root, kept, o.now);
  return { picture, rejected, repairs };
}

function sandboxText(root: string): string | null {
  const dir = join(root, ".factory", "sandbox");
  if (!existsSync(dir)) return null;
  return readdirSync(dir).filter((n) => /^manifest\./.test(n)).map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
}

async function proposeRepairs(store: FactoryStore, root: string, kept: readonly ProvenSurface[], now: string): Promise<number> {
  const manifest = sandboxText(root);
  // No sandbox yet: setup builds it, and it starts from these surfaces.
  if (manifest === null) return 0;
  let n = 0;
  for (const s of kept) {
    if (manifest.includes(s.proof.command)) continue;
    await recordReport(store, {
      role: "picture",
      needs: `The sandbox starts "${s.proof.command}" (the ${s.name} surface)`,
      paths: [MANIFEST_PATH],
      why: `The picture agent started it by hand and it answered, but the sandbox's manifest does not run it. Evidence: ${s.evidence}`,
    }, undefined, now);
    n++;
  }
  return n;
}

/** The surfaces a builder or verifier looks at: sizes, the repo's own tools, and what is worth checking. */
export function surfaceGuidance(ctx: LoadedContext): string {
  const out = [ctx.freshness];
  if (ctx.lookAt.length === 0) out.push("No surface is mapped for this repo. If the change shows something a person sees, say so and read the code for how it starts.");
  for (const s of ctx.lookAt) {
    const sizes = s.sizes === null ? "sizes not stated by the repo" : s.sizes.map((z) => `${z.width} ${z.unit}`).join(", ");
    const ev = (s as { evidence?: string }).evidence;
    out.push(`${s.kind}  ${s.name}  [${s.paths.join(", ")}]  start: ${s.start ?? "unknown"}  ${sizes}`);
    if (s.unstarted !== undefined) {
      out.push(`  The picture agent could not start this one: ${s.unstarted.why}. It is still a surface a person sees, and a change to its files is looked at. Read the repo's own docs for how to run it, and use the sandbox's secrets and services if it has them.`);
    }
    if (ev !== undefined) out.push(`  Evidence: ${ev}`);
    else if (s.unstarted?.evidence !== undefined) out.push(`  Evidence: ${s.unstarted.evidence}`);
    if (s.repo_tools !== undefined && s.repo_tools.length > 0) out.push(`  The repo already runs: ${s.repo_tools.join(", ")}`);
    out.push(`  ${guidanceFor(s)}`);
  }
  return out.join("\n");
}

export function contextSource(store: FactoryStore, root: string): ContextSource {
  return { data: (p) => store.data.read(p), repo: diskRepo(root) };
}

/**
 * Write the files `loadContext` reads from the data ref (the picture and the
 * notes on its parts) into `out`, under their data-ref paths, and nothing else.
 * Runs on the runner, with a token, before the agent starts: the agent's
 * sandbox has no token and reads this copy instead. Returns what it wrote.
 * With no picture it writes nothing and says so.
 */
export async function snapshotPicture(o: { store: FactoryStore; out: string }): Promise<string[]> {
  mkdirSync(o.out, { recursive: true });
  const picture = await o.store.data.read(PICTURE_PATH);
  if (picture === null) return [];
  const wrote: string[] = [];
  for (const path of snapshotPaths()) {
    const text = path === PICTURE_PATH ? picture : await o.store.data.read(path).catch(ifBroken("the agent's note on a part of the product", null, "The note is left out."));
    if (text === null) continue;
    mkdirSync(dirname(join(o.out, path)), { recursive: true });
    writeFileSync(join(o.out, path), text);
    wrote.push(path);
  }
  return wrote;
}

export async function pictureCommand(
  second: string | undefined,
  args: Record<string, unknown>,
  deps: { gh: GitHub; refreshDays: number; now: string; setOutput: (k: string, v: string) => void; snapshotDir?: string },
): Promise<number> {
  const root = typeof args["root"] === "string" ? args["root"] : process.cwd();
  const store = new FactoryStore(deps.gh);
  if (second === "snapshot") {
    if (typeof args["out"] !== "string") {
      process.stderr.write("usage: bsf picture snapshot --out DIR\n");
      return 2;
    }
    const wrote = await snapshotPicture({ store, out: args["out"] });
    process.stdout.write(
      wrote.length === 0
        ? "There is no picture of this repo yet, so the agent starts without one.\n"
        : `Gave the agent a read-only copy of the picture: ${wrote.join(", ")}.\n`,
    );
    return 0;
  }
  if (second === "due") {
    const r = await pictureDue({ store, root, now: deps.now, refreshDays: deps.refreshDays, ...(args["force"] === true || args["force"] === "true" ? { force: true } : {}) });
    process.stdout.write(`${r.due ? "due" : "not due"}: ${r.reason}\n`);
    deps.setOutput("due", String(r.due));
    deps.setOutput("reason", r.reason);
    deps.setOutput("since", r.since ?? "");
    return 0;
  }
  if (second === "collect") {
    if (typeof args["out"] !== "string") {
      process.stderr.write("usage: bsf picture collect --out DIR [--since COMMIT]\n");
      return 2;
    }
    await collect({ store, root, out: args["out"], since: typeof args["since"] === "string" && args["since"] !== "" ? args["since"] : null });
    return 0;
  }
  if (second === "write") {
    if (typeof args["dir"] !== "string") {
      process.stderr.write("usage: bsf picture write --dir DIR\n");
      return 2;
    }
    const r = await writePicture({ store, root, dir: args["dir"], now: deps.now });
    process.stdout.write(`stored the picture: ${r.picture.surfaces.length} surface(s), ${(r.picture.parts ?? []).length} note(s)\n`);
    for (const x of r.rejected) process.stdout.write(`not kept: ${x.name} -- ${x.why}\n`);
    if (r.repairs > 0) process.stdout.write(`${r.repairs} start command(s) sent to the sandbox repair path\n`);
    return 0;
  }
  if (second === "show") {
    // The factory's stored picture cannot be read: show what the checkout alone says, and say so.
    // Inside the agent's sandbox there is no token: it reads the copy a trusted step left for it.
    const source = { ...contextSource(store, root), data: chooseDataReader((p) => store.data.read(p), deps.snapshotDir) };
    const ctx = await loadContext(source, deps.now).catch(async (err: unknown) => {
      factoryBroke(`could not read the factory's stored picture (${err instanceof Error ? err.message.split("\n")[0]! : String(err)}). This shows only what the checkout says, without the owners' corrections.`);
      return loadContext({ data: async () => null, repo: diskRepo(root) }, deps.now);
    });
    if (args["guidance"] === true) {
      process.stdout.write(`${surfaceGuidance(ctx)}\n`);
      return 0;
    }
    const part = typeof args["part"] === "string" ? args["part"] : null;
    process.stdout.write(`${part === null ? renderContext(ctx) : `${ctx.freshness}\n\n${ctx.notes[part] ?? "(nothing written for this part)"}`}\n`);
    return 0;
  }
  process.stderr.write("usage: bsf picture due | collect | write | show\n");
  return 2;
}

export { DEFAULT_REFRESH_DAYS };
