/**
 * `bsf evidence add`: record one artifact a role kept, in the role's evidence
 * manifest, with one command. The role states what it saw, and nothing here
 * judges whether it is true. It does refuse what no reviewer should have to
 * look at: a caption in the program's own names, a blank screenshot, one that
 * is mostly empty space. The role is still running, so it can take it again.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { captionProblem, screenshotProblem } from "../lib/artifact-honesty.js";
import {
  ARTIFACT_KINDS, MANIFEST_PATH, OBSERVED, addArtifact, emptyManifest, parseManifest,
  type ArtifactKind, type EvidenceManifest, type Observed,
} from "../lib/evidence-manifest.js";

import { REPORT_DIRS } from "../lib/agent-dirs.js";

export const DEFAULT_MEDIA_DIR = "/tmp/gh-aw/agent/bsf/media";

/** Where a role's evidence record goes by default: beside its report, which is where `bsf report store` reads it. */
export function defaultEvidenceDir(role: string | undefined): string {
  const dir = role === "builder" || role === "verifier" || role === "hardener" ? REPORT_DIRS[role] : undefined;
  return dir === undefined ? DEFAULT_MEDIA_DIR : `/tmp/gh-aw/agent/bsf/${dir}`;
}

export const EVIDENCE_USAGE =
  "usage: bsf evidence add --role verifier|builder|hardener --kind screenshot|recording|capture|query_result|log|report --file REL --observed holds|does_not_hold|informational|not_viewed --line \"one factual sentence\" [--check TEXT] [--route R] [--viewport WxH] [--id ID] [--surface NAME] [--compare ID] [--commit SHA] [--dir REPORT_DIR]";

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function headCommit(): string {
  const env = process.env["COMMIT"] ?? process.env["BSF_COMMIT"];
  if (env !== undefined && env !== "") return env;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** Add one artifact to the manifest under `dir`. Returns the manifest, or the reason it was refused. */
export function addToManifestFile(dir: string, a: Record<string, unknown>): { ok: true; manifest: EvidenceManifest; id: string } | { ok: false; error: string } {
  const role = str(a["role"]);
  const kind = str(a["kind"]);
  const file = str(a["file"]);
  const observed = str(a["observed"]);
  const line = str(a["line"]);
  if (role !== "verifier" && role !== "builder" && role !== "hardener") return { ok: false, error: "--role must be verifier, builder or hardener" };
  if (kind === undefined || !(ARTIFACT_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `--kind must be one of ${ARTIFACT_KINDS.join(", ")}` };
  if (file === undefined) return { ok: false, error: "--file is required" };
  if (observed === undefined || !(OBSERVED as readonly string[]).includes(observed)) return { ok: false, error: `--observed must be one of ${OBSERVED.join(", ")} (use not_viewed when you could not look at it)` };
  if (line === undefined) return { ok: false, error: "--line is required: one factual sentence about what the artifact shows" };
  const root = resolve(dir);
  const abs = resolve(root, file);
  if (abs !== root && !abs.startsWith(root + sep)) return { ok: false, error: `${file} is outside ${dir}` };
  if (!existsSync(abs)) return { ok: false, error: `${file} does not exist in ${dir}; take the artifact first, then record it` };
  // The checks a reviewer would make by eye, made here while the role can still fix the picture.
  const badLine = captionProblem(line);
  if (badLine !== null) return { ok: false, error: badLine };
  const badPicture = kind === "screenshot" && extname(file).toLowerCase() === ".png" ? screenshotProblem(file, abs) : null;
  if (badPicture !== null) return { ok: false, error: badPicture };

  const path = join(root, MANIFEST_PATH);
  let manifest = emptyManifest();
  if (existsSync(path)) {
    const parsed = parseManifest(readFileSync(path, "utf8"));
    if (!parsed.ok) return { ok: false, error: `${MANIFEST_PATH} is not a valid manifest: ${parsed.errors.join("; ")}` };
    manifest = parsed.manifest;
  }
  const id = str(a["id"]) ?? file;
  const compare = str(a["compare"]);
  if (compare !== undefined && !manifest.artifacts.some((x) => x.role === role && x.id === compare)) {
    return { ok: false, error: `--compare names ${compare}, which is not recorded yet. Record the capture of the existing output first, then name its id here` };
  }
  manifest = addArtifact(manifest, {
    id, kind: kind as ArtifactKind, file, commit: str(a["commit"]) ?? headCommit(), check: str(a["check"]) ?? null,
    observed: observed as Observed, route: str(a["route"]) ?? null, viewport: str(a["viewport"]) ?? null, line, role: role,
    ...(str(a["poster"]) === undefined ? {} : { poster: str(a["poster"])! }),
    ...(compare === undefined ? {} : { compare }),
    ...(str(a["surface"]) === undefined ? {} : { surface: str(a["surface"])! }),
  });
  const checked = parseManifest(JSON.stringify(manifest));
  if (!checked.ok) return { ok: false, error: checked.errors.join("; ") };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  return { ok: true, manifest, id };
}

export function evidenceCommand(second: string | undefined, args: Record<string, unknown>): number {
  if (second !== "add") {
    process.stderr.write(`${EVIDENCE_USAGE}\n`);
    return 2;
  }
  const dir = str(args["dir"]) ?? defaultEvidenceDir(str(args["role"]));
  const r = addToManifestFile(dir, args);
  if (!r.ok) {
    process.stderr.write(`bsf evidence add: ${r.error}\n${EVIDENCE_USAGE}\n`);
    return 2;
  }
  process.stdout.write(`recorded ${r.id} (${r.manifest.artifacts.length} artifact(s) in ${MANIFEST_PATH})\n`);
  return 0;
}
