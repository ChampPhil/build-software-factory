import type { RunFile, StoredRoleReport } from "./types";

export type EvidenceKind = "video" | "image" | "text";

export interface EvidenceItem {
  readonly kind: EvidenceKind;
  readonly file: string;
  readonly caption: string;
  /** Where on the media ref the file lives. */
  readonly path: string;
  readonly seconds: number | null;
  readonly bytes: number | null;
  /** A still or GIF to show before the video is loaded. */
  readonly posterPath: string | null;
}

const VIDEO = /\.(mp4|webm)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;

/**
 * Whether a report was made by this run. Reports are kept per request, so a
 * later run's verifier would otherwise show on an earlier run that never had one.
 */
export function reportOfRun(run: Pick<RunFile, "steps" | "started_at" | "ended_at">, role: string, report: StoredRoleReport): boolean {
  // Records from today's runner keep no step list: their proof is shown from the attempts instead.
  const steps: RunFile["steps"] | undefined = run.steps;
  if (!steps?.some((s) => s.role === role)) return false;
  const at = Date.parse(report.stored_at ?? "");
  return !Number.isFinite(at) || (at >= Date.parse(run.started_at) && at <= Date.parse(run.ended_at) + 60_000);
}

export const kindOf = (file: string): EvidenceKind =>
  VIDEO.test(file) ? "video" : IMAGE.test(file) ? "image" : "text";

/** The files a verifier report kept, videos first, because they are what a reviewer opens. */
export function evidenceOf(report: StoredRoleReport | null): readonly EvidenceItem[] {
  if (report === null) return [];
  const sizes = new Map((report.videos ?? []).map((v) => [v.file, v] as const));
  const items: EvidenceItem[] = [];
  for (const b of report.report.blocks ?? []) {
    if (b.type !== "file") continue;
    const f = b as { file: string; caption: string; poster?: string };
    const v = sizes.get(f.file);
    items.push({
      kind: kindOf(f.file),
      file: f.file,
      caption: f.caption,
      path: `${report.media_prefix}/${f.file}`,
      seconds: v?.seconds ?? null,
      bytes: v?.bytes ?? null,
      posterPath: f.poster === undefined ? null : `${report.media_prefix}/${f.poster}`,
    });
  }
  const rank = { video: 0, image: 1, text: 2 } as const;
  return dedupeEvidence(items.map((x, i) => ({ x, i })).sort((a, b) => rank[a.x.kind] - rank[b.x.kind] || a.i - b.i).map((e) => e.x));
}

/**
 * A few words for what a capture shows: its alt text and the label of a placeholder. The whole caption sits
 * below the picture, so this is never the caption itself. "FAIL:" and "PASS:" verdicts are left to the caption.
 *
 * caption: the caption or alt text as written.
 * words: the most words to keep.
 */
export function shortLabel(caption: string, words = 6): string {
  const clean = caption.replace(/^\s*(?:FAIL(?:ED)?|PASS(?:ED)?)\b\s*[:\-–—]?\s*/i, "").replace(/[`*_#>[\]()]/g, "").replace(/\s+/g, " ").trim();
  const first = clean.split(/(?<=[.!?])\s/)[0] ?? clean;
  const w = first.replace(/[.!?]+$/, "").split(" ").filter((x) => x !== "");
  if (w.length === 0) return "capture";
  return w.length <= words ? w.join(" ") : `${w.slice(0, words).join(" ")}…`;
}

/** "Screenshot", "Video" or "Image", by the file's extension, for a placeholder's first word. */
export const kindWord = (file: string): string => (VIDEO.test(file) ? "Video" : /\.(png|jpe?g|webp)$/i.test(file) ? "Screenshot" : "Image");

/** The placeholder text for a capture that cannot load: "Screenshot: waitlist at 390px, could not load". */
export const unavailableWords = (file: string, caption: string): string => `${kindWord(file)}: ${shortLabel(caption)}, could not load`;

/** Each file once, in order: the same capture listed twice in a report is shown once. */
export function dedupeEvidence(items: readonly EvidenceItem[]): readonly EvidenceItem[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.path) ? false : (seen.add(i.path), true)));
}

const nameOf = (url: string): string => {
  const last = url.split(/[?#]/)[0]!.split("/").pop() ?? "";
  try {
    return decodeURIComponent(last).toLowerCase();
  } catch {
    return last.toLowerCase();
  }
};

/** The file names of every image or video a Markdown text points at, lower-cased, so the same proof matches wherever it was uploaded. */
export function mediaNames(markdown: string | null | undefined): readonly string[] {
  const out: string[] = [];
  const media = (n: string): boolean => VIDEO.test(n) || IMAGE.test(n) || /\.mov$/i.test(n);
  for (const m of (markdown ?? "").matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)/g)) {
    const n = nameOf(m[1] ?? "");
    if (media(n)) out.push(n);
  }
  for (const m of (markdown ?? "").matchAll(/<(?:img|video|source)\b[^>]*\bsrc="([^"]+)"/gi)) {
    const n = nameOf(m[1] ?? "");
    if (n !== "") out.push(n);
  }
  return out;
}

/**
 * Whether a comment only repeats proof already on the page: it points at media, and every file it points at
 * was already shown (by the structured proof, the description or an earlier comment).
 *
 * body: the comment's Markdown.
 * seen: the file names already shown.
 */
export function repeatsProof(body: string | null | undefined, seen: ReadonlySet<string>): boolean {
  const names = mediaNames(body);
  return names.length > 0 && names.every((n) => seen.has(n));
}

/** The first few lines of a text, for a small preview; an ellipsis says there is more. */
export function previewLines(text: string, lines = 6, chars = 480): string {
  const head = text.split(/\r?\n/).slice(0, lines).join("\n");
  const cut = head.length > chars ? head.slice(0, chars) : head;
  return cut.length < text.trimEnd().length ? `${cut.trimEnd()}\n…` : cut;
}
