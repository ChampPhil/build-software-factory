import { evidenceOf, kindOf, mediaNames } from "./evidence";
import type { StoredRoleReport } from "./types";

/**
 * The Proof view's data: the verifier's and builder's evidence manifest (`reports/<id>/manifest.json` on the
 * data ref), grouped by the acceptance check each artifact addresses. When a run has no manifest the same
 * shape is derived from the stored reports, so older runs still open onto their evidence.
 */

export type ArtifactKind = "screenshot" | "recording" | "capture" | "query_result" | "log" | "report";
export type Observed = "holds" | "does_not_hold" | "informational" | "not_viewed";

export interface ProofArtifact {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly file: string;
  /** The code commit it was taken against; null when unknown. */
  readonly commit: string | null;
  readonly check: string | null;
  readonly observed: Observed;
  readonly route: string | null;
  readonly viewport: string | null;
  /** The one factual line the author wrote. */
  readonly line: string;
  readonly role: "verifier" | "builder";
  /** Where the file lives on the media ref. */
  readonly path: string;
  readonly posterPath: string | null;
  readonly seconds: number | null;
  readonly bytes: number | null;
}

export interface EvidenceManifest {
  readonly schema: "evidence-manifest/1";
  readonly media_prefix?: string;
  readonly artifacts: readonly {
    readonly id: string;
    readonly kind: ArtifactKind;
    readonly file: string;
    readonly commit: string | null;
    readonly check: string | null;
    readonly observed: Observed;
    readonly route?: string | null;
    readonly viewport?: string | null;
    readonly line: string;
    readonly role: "verifier" | "builder";
    readonly poster?: string;
  }[];
}

type Reports = readonly { readonly role: string; readonly report: StoredRoleReport }[];

const OBSERVED: readonly Observed[] = ["holds", "does_not_hold", "informational", "not_viewed"];

/** The badge words for what an author saw. Red is only ever for "does not hold". */
export const OBSERVED_WORDS: Record<Observed, string> = {
  holds: "Holds",
  does_not_hold: "Does not hold",
  informational: "Informational",
  not_viewed: "Not viewed",
};

/** What stands under an artifact whose author did not look at it. Never "looks fine". */
export const NOT_VIEWED_WORDS = "Not viewed: the author took this but did not look at it, so it is unreviewed.";

export const observedWords = (o: Observed): string => OBSERVED_WORDS[o];

/** Whether a stored object is a usable manifest. */
export function isManifest(x: unknown): x is EvidenceManifest {
  const m = x as EvidenceManifest | null;
  return m !== null && typeof m === "object" && m.schema === "evidence-manifest/1" && Array.isArray(m.artifacts);
}

const kindByName = (file: string): ArtifactKind => {
  const k = kindOf(file);
  return k === "video" ? "recording" : k === "image" ? "screenshot" : /\.log$/i.test(file) ? "log" : "capture";
};

/**
 * The artifacts of a manifest, with each file's media path. A file is read from the manifest's own `media_prefix`,
 * else from the stored report of the role that took it.
 *
 * reports: the stored role reports, for the prefix each role's files live under.
 */
export function artifactsFromManifest(manifest: EvidenceManifest, reports: Reports): readonly ProofArtifact[] {
  const prefixOf = (role: string): string => manifest.media_prefix ?? reports.find((r) => r.role === role)?.report.media_prefix ?? reports[0]?.report.media_prefix ?? "";
  return manifest.artifacts.map((a) => {
    const prefix = prefixOf(a.role);
    const at = (f: string): string => (prefix === "" ? f : `${prefix}/${f}`);
    return {
      id: a.id,
      kind: a.kind,
      file: a.file,
      commit: a.commit ?? null,
      check: a.check ?? null,
      observed: OBSERVED.includes(a.observed) ? a.observed : "not_viewed",
      route: a.route ?? null,
      viewport: a.viewport ?? null,
      line: a.line,
      role: a.role,
      path: at(a.file),
      posterPath: a.poster === undefined ? null : at(a.poster),
      seconds: null,
      bytes: null,
    };
  });
}

/** What a caption's leading verdict says, for a report with no manifest: FAIL does not hold, PASS holds, else informational. */
function observedOfCaption(caption: string): Observed {
  const m = /^\s*(FAIL(?:ED)?|PASS(?:ED)?)\b/i.exec(caption);
  return m === null ? "informational" : /^fail/i.test(m[1] ?? "") ? "does_not_hold" : "holds";
}

/** Artifacts derived from the stored reports, for a run with no manifest. Nothing is tied to a check and no commit is known. */
export function artifactsFromReports(reports: Reports): readonly ProofArtifact[] {
  const out: ProofArtifact[] = [];
  const seen = new Set<string>();
  for (const r of reports) {
    for (const e of evidenceOf(r.report)) {
      // A briefing names other roles' files (`@verifier/home.png`); those are listed under the role that took them.
      if (seen.has(e.path) || e.file.startsWith("@")) continue;
      seen.add(e.path);
      out.push({
        id: `@${r.role}/${e.file}`,
        kind: kindByName(e.file),
        file: e.file,
        commit: null,
        check: null,
        observed: observedOfCaption(e.caption),
        route: null,
        viewport: null,
        line: e.caption,
        role: r.role === "builder" ? "builder" : "verifier",
        path: e.path,
        posterPath: e.posterPath,
        seconds: e.seconds,
        bytes: e.bytes,
      });
    }
  }
  return out;
}

/** The manifest's artifacts when there is one, else those derived from the reports. */
export function proofArtifacts(manifest: unknown, reports: Reports): readonly ProofArtifact[] {
  return isManifest(manifest) ? artifactsFromManifest(manifest, reports) : artifactsFromReports(reports);
}

/**
 * The label for an artifact taken against code that has since changed, or null when it is current (or its commit is unknown).
 *
 * head: the pull request's head commit.
 */
export function currencyLabel(a: Pick<ProofArtifact, "commit">, head: string | null): string | null {
  if (a.commit === null || a.commit === "" || head === null || head === "") return null;
  const same = head.startsWith(a.commit) || a.commit.startsWith(head);
  return same ? null : "Taken earlier; code changed since";
}

export interface ProofGroup {
  readonly check: string;
  readonly artifacts: readonly ProofArtifact[];
}

export interface ProofSummary {
  /** One group per acceptance check in first-seen order; artifacts tied to no check but used in the description sit in {@link OTHER_CHECK}. */
  readonly groups: readonly ProofGroup[];
  /** Every artifact not in a group: kept, collapsed, never dropped. */
  readonly rest: readonly ProofArtifact[];
  /** Artifacts showing a check does not hold. */
  readonly failing: number;
}

export const OTHER_CHECK = "Not tied to a check";

/**
 * Group artifacts by acceptance check. An artifact tied to no check goes to the collapsed rest unless the briefer used it.
 *
 * body: the pull request's description, whose pictures are the ones the briefer used.
 */
export function groupProof(artifacts: readonly ProofArtifact[], body: string | null = null): ProofSummary {
  const used = new Set(mediaNames(body));
  const byCheck = new Map<string, ProofArtifact[]>();
  const rest: ProofArtifact[] = [];
  for (const a of artifacts) {
    const key = a.check !== null && a.check.trim() !== "" ? a.check : used.has((a.file.split("/").pop() ?? "").toLowerCase()) ? OTHER_CHECK : null;
    if (key === null) rest.push(a);
    else byCheck.set(key, [...(byCheck.get(key) ?? []), a]);
  }
  const groups = [...byCheck.entries()].map(([check, list]) => ({ check, artifacts: list }));
  return { groups, rest, failing: artifacts.filter((a) => a.observed === "does_not_hold").length };
}

/** One thing in the briefer's own account of the proof, in the order the briefer chose. */
export type BriefedItem =
  | { readonly kind: "diagram"; readonly title: string; readonly source: string }
  | { readonly kind: "artifact"; readonly artifact: ProofArtifact };

export interface Briefed {
  readonly items: readonly BriefedItem[];
  /** The ids of the artifacts the briefer showed, so they are not listed a second time. */
  readonly used: ReadonlySet<string>;
  /** The briefer's two longer write-ups, as Markdown; empty when it wrote none. */
  readonly technical: string;
  readonly conceptual: string;
}

/**
 * The proof as the briefer laid it out, which is what the pull request on GitHub shows: its diagrams, and the files it chose
 * with its own caption in place of the author's line. A file it names that cannot be found is left to the grouped list below.
 *
 * reports: the stored role reports.
 * artifacts: every artifact the run produced.
 */
export function briefedProof(reports: Reports, artifacts: readonly ProofArtifact[]): Briefed {
  const report = reports.find((r) => r.role === "briefer")?.report.report as
    | { blocks?: readonly { type: string; title?: string; mermaid?: string; file?: string; caption?: string }[]; technical?: string; conceptual?: string }
    | undefined;
  const items: BriefedItem[] = [];
  const used = new Set<string>();
  for (const b of report?.blocks ?? []) {
    if (b.type === "diagram" && typeof b.mermaid === "string" && b.mermaid.trim() !== "") {
      items.push({ kind: "diagram", title: b.title ?? "", source: b.mermaid });
    } else if (b.type === "file" && typeof b.file === "string") {
      const name = b.file.replace(/^@[a-z-]+\//, "");
      const found = artifacts.find((a) => a.id === b.file || a.id === name || a.file === name);
      if (found === undefined || used.has(found.id)) continue;
      used.add(found.id);
      items.push({ kind: "artifact", artifact: typeof b.caption === "string" && b.caption !== "" ? { ...found, line: b.caption } : found });
    }
  }
  return { items, used, technical: report?.technical ?? "", conceptual: report?.conceptual ?? "" };
}
