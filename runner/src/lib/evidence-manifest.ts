/**
 * The evidence manifest: what a role kept as evidence, and what each artifact
 * showed, in a shape the briefer, the renderer and the dashboard all read.
 *
 * A role writes it with `bsf evidence add`, one command per artifact. Roles
 * that write none (or runs from before it existed) get one derived from the
 * old `evidence/index.json`, so a ref like `@verifier/home.png` keeps
 * working. Nothing here requires an artifact: a change with nothing to watch
 * has an empty manifest. An artifact its author recorded as `does_not_hold` is
 * a failed check, though: it counts as a blocking problem unless the same
 * report names that file in a broken answer or a problem (`recordedNotHolding`).
 */
import { extname } from "node:path";
import { validate } from "./schema.js";

export type ArtifactKind = "screenshot" | "recording" | "capture" | "query_result" | "log" | "report";
export type Observed = "holds" | "does_not_hold" | "informational" | "not_viewed";
export type EvidenceRole = "verifier" | "builder" | "hardener";

export interface EvidenceArtifact {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly file: string;
  readonly commit: string;
  readonly check: string | null;
  readonly observed: Observed;
  readonly route: string | null;
  readonly viewport: string | null;
  readonly line: string;
  readonly role: EvidenceRole;
  /** A preview image for a recording, relative to the same media directory. */
  readonly poster?: string;
  /** The id of another artifact in the same record: a capture of the existing output, kept as extra context. Nothing is judged against it. */
  readonly compare?: string;
  /** The name of the picture surface this is a capture of, when it is one (see `bsf picture show`). */
  readonly surface?: string;
  /** Whether the author opened a stamped viewing copy and read its code (`bsf look`, `--seen`). Absent in older records. */
  readonly looked?: boolean;
  /** When the look was recorded. */
  readonly looked_at?: string;
  /** A contact sheet of a recording, relative to the same media directory. */
  readonly sheet?: string;
}

/** A receipt that a picture was shown with a code. Only a hash of the code is kept. */
export interface Look {
  /** Hash of the picture file's bytes: a retaken picture needs a new look. */
  readonly sha256: string;
  /** Hash of the picture hash and the code; the code itself is never stored. */
  readonly code_hash: string;
  readonly looked_at: string;
  /** The contact sheet that carried the code, when one did. */
  readonly sheet?: string;
}

export interface EvidenceManifest {
  readonly schema: "evidence-manifest/1";
  /** Where the files are on the media ref, when one prefix holds them all (else each role's stored prefix applies). */
  readonly media_prefix?: string;
  readonly artifacts: readonly EvidenceArtifact[];
  /** Receipts from `bsf look` and `bsf sheet`, newest last. Absent in older records. */
  readonly looks?: readonly Look[];
}

export const ARTIFACT_KINDS: readonly ArtifactKind[] = ["screenshot", "recording", "capture", "query_result", "log", "report"];
export const OBSERVED: readonly Observed[] = ["holds", "does_not_hold", "informational", "not_viewed"];
/** Where a role's manifest lives, relative to its media directory. */
export const MANIFEST_PATH = "evidence/manifest.json";

export function emptyManifest(): EvidenceManifest {
  return { schema: "evidence-manifest/1", artifacts: [] };
}

/** What a file is, by its name. */
export function artifactKindOf(file: string): ArtifactKind {
  const ext = extname(file).toLowerCase();
  if ([".mp4", ".webm", ".mov", ".gif"].includes(ext)) return "recording";
  if ([".png", ".jpg", ".jpeg", ".webp", ".svg"].includes(ext)) return "screenshot";
  if ([".log", ".txt"].includes(ext)) return "log";
  if ([".json", ".xml", ".csv", ".html"].includes(ext)) return "query_result";
  return "capture";
}

/**
 * The one record of a role's proof: what it added with `bsf evidence add`, plus
 * every file its report shows that it did not add, such as the recordings the
 * runner attaches by itself. The PR and the dashboard's Proof view both read
 * this, so neither can show proof the other leaves out.
 */
export function everyProof(
  manifest: EvidenceManifest | undefined,
  shown: readonly { readonly file: string; readonly caption: string; readonly poster?: string }[],
  role: EvidenceRole,
  commit: string,
): EvidenceManifest {
  const base = manifest ?? emptyManifest();
  const listed = new Set(base.artifacts.map((a) => a.file));
  const added: EvidenceArtifact[] = [];
  for (const b of shown) {
    if (b.file.startsWith("@") || listed.has(b.file)) continue;
    listed.add(b.file);
    const verdict = /^\s*(FAIL(?:ED)?|PASS(?:ED)?)\b/i.exec(b.caption)?.[1];
    added.push({
      id: `@${role}/${b.file}`,
      kind: artifactKindOf(b.file),
      file: b.file,
      commit,
      check: null,
      observed: verdict === undefined ? "informational" : /^fail/i.test(verdict) ? "does_not_hold" : "holds",
      route: null,
      viewport: null,
      line: b.caption,
      role,
      ...(b.poster === undefined ? {} : { poster: b.poster }),
    });
  }
  return { ...base, artifacts: [...added, ...base.artifacts] };
}

export type ParseResult = { readonly ok: true; readonly manifest: EvidenceManifest } | { readonly ok: false; readonly errors: readonly string[] };

/** Parse and validate a manifest's text: the schema, then ids unique per role. */
export function parseManifest(text: string): ParseResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`the manifest is not valid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  return checkManifest(doc);
}

/** Validate an already-parsed manifest. */
export function checkManifest(doc: unknown): ParseResult {
  const r = validate("evidence-manifest", doc);
  if (!r.ok) return { ok: false, errors: r.errors.map((e) => `${e.path} ${e.message}`) };
  const manifest = doc as EvidenceManifest;
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const a of manifest.artifacts) {
    const key = `${a.role}/${a.id}`;
    if (seen.has(key)) errors.push(`two artifacts have the id ${a.id} for the ${a.role}`);
    seen.add(key);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, manifest };
}

/**
 * Add an artifact. An artifact with the same role and id replaces the earlier
 * one, so recording the same file again after a retake updates its entry.
 */
export function addArtifact(manifest: EvidenceManifest, artifact: EvidenceArtifact): EvidenceManifest {
  const rest = manifest.artifacts.filter((a) => !(a.role === artifact.role && a.id === artifact.id));
  return { ...manifest, artifacts: [...rest, artifact] };
}

/** Combine manifests (one per role) into one; a later duplicate role and id wins. */
export function mergeManifests(list: readonly EvidenceManifest[]): EvidenceManifest {
  return list.reduce<EvidenceManifest>((acc, m) => m.artifacts.reduce(addArtifact, acc), emptyManifest());
}

/** The shape `evidence/index.json` has today, one entry per picture or probe a role stored. */
export interface IndexEntry {
  readonly ref: string;
  readonly role: string;
  readonly caption: string;
  readonly path?: string | null;
  readonly kind: "image" | "video" | "text";
}

const TEXT_KIND = new Map<string, ArtifactKind>([[".json", "query_result"], [".log", "log"], [".txt", "capture"], [".md", "report"]]);

/**
 * Derive a manifest from the old evidence index, for roles that wrote none.
 * The id is the file the ref names, so `@verifier/home.png` resolves. Nothing
 * is known about what the artifact showed, so it is `informational`, and its
 * caption stands as its line.
 *
 * @param index - the parsed `evidence/index.json`
 * @param opts.commit - the commit each role judged, by role name
 */
export function fromIndex(index: readonly IndexEntry[], opts: { readonly commit?: Readonly<Record<string, string>> } = {}): EvidenceManifest {
  let m = emptyManifest();
  for (const e of index) {
    const ref = /^@([a-z-]+)\/(.+)$/.exec(e.ref);
    const named = ref?.[1] ?? e.role;
    const role: EvidenceRole = named === "builder" ? "builder" : named === "hardener" ? "hardener" : "verifier";
    const file = ref?.[2] ?? e.ref;
    const kind: ArtifactKind = e.kind === "image" ? "screenshot" : e.kind === "video" ? "recording" : (TEXT_KIND.get(extname(file).toLowerCase()) ?? "capture");
    m = addArtifact(m, {
      id: file, kind, file, commit: opts.commit?.[role] ?? "", check: null, observed: "informational",
      route: null, viewport: null, line: e.caption, role,
    });
  }
  return m;
}

/**
 * Find the artifact a reference names. A reference is `@role/id` (the form a
 * briefer's gallery block uses; the file name also matches, which is what an
 * index-derived id is) or a bare id.
 *
 * @returns the artifact, or null when none matches
 */
export function resolveRef(manifest: EvidenceManifest, ref: string): EvidenceArtifact | null {
  const m = /^@([a-z-]+)\/(.+)$/.exec(ref);
  const role = m?.[1];
  const rest = m?.[2] ?? ref;
  const hits = manifest.artifacts.filter((a) => (role === undefined || a.role === role) && (a.id === rest || a.file === rest));
  return hits.find((a) => a.id === rest) ?? hits[0] ?? null;
}

/**
 * The artifacts an author itself recorded (`bsf evidence add`) as not holding.
 *
 * These are failed checks, and `judged` counts each as a blocking problem unless
 * the report explains it. Entries the factory derived from a caption (their id
 * starts with `@role/`) are not the author's own statement and are left out.
 */
export function recordedNotHolding(manifest: EvidenceManifest | undefined): readonly { readonly file: string; readonly line: string; readonly route: string | null }[] {
  return (manifest?.artifacts ?? [])
    .filter((a) => a.observed === "does_not_hold" && !a.id.startsWith("@"))
    .map((a) => ({ file: a.file, line: a.line, route: a.route }));
}

const POSITIVE = /\b(works?|working|holds?|passes|passed|passing|correct(ly)?|as expected|looks? (fine|good|right)|succe(ss|eds|eded)|fixed|resolved|confirms?|proves?)\b/i;
const NEGATING = /\b(fail(s|ed|ing|ure)?|does ?n[o']t|do ?n[o']t|did ?n[o']t|not (hold|work|pass|fixed|shown)|broken|bug|wrong|missing|still|cut off|clipped|empty)\b/i;

/**
 * Whether a briefer's caption claims success for an artifact its author
 * recorded as not holding. A rough test on purpose: it flags a caption to a
 * reader; it never blocks.
 */
export function captionContradicts(artifact: EvidenceArtifact, caption: string): boolean {
  if (artifact.observed !== "does_not_hold") return false;
  return POSITIVE.test(caption) && !NEGATING.test(caption);
}

/** What to print under a briefer's caption: the author's own line, and any flag. */
export function noteFor(artifact: EvidenceArtifact, caption: string): string[] {
  const out: string[] = [];
  const who = artifact.role === "verifier" ? "Verifier" : artifact.role === "hardener" ? "Hardener" : "Builder";
  if (artifact.line.trim() !== "" && artifact.line.trim() !== caption.trim()) out.push(`${who}'s note: ${artifact.line.trim()}`);
  if (artifact.observed === "does_not_hold") {
    out.push(captionContradicts(artifact, caption)
      ? `Check this: the ${who.toLowerCase()} recorded that this does not hold, and the caption above says otherwise.`
      : `The ${who.toLowerCase()} recorded that this does not hold.`);
  }
  if (artifact.observed === "not_viewed") out.push(`The ${who.toLowerCase()} did not view this, so nobody has looked at it.`);
  return out;
}
