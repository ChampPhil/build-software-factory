import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AmbiguousItem, ClassLabel } from "./mine-classify.js";

/**
 * Labels kept with the findings they are about.
 *
 * Mining labels each finding a rule, a one-off or noise. The rules become
 * proposed guardrails. The one-offs and the noise used to live only in a local file
 * that git ignored, so on any other machine, or after the file was deleted,
 * every finding was unlabelled again and every one was asked about a second
 * time.
 *
 * Every label now lives in a committed file next to the guardrail list,
 * `.factory/guardrails/labels.json`, keyed by the finding. Mining asks only
 * about findings that have no label yet.
 *
 * Privacy. A finding's id can hold the start of what a person typed, and the
 * label's quote is their words. Neither is stored. The key is a digest of the
 * id, and the record holds the kind of label, how it is enforced, where the
 * finding came from, when, and a short plain summary.
 */

export const LABELS_PATH = ".factory/guardrails/labels.json";

export interface LabelRecord {
  readonly kind: ClassLabel["kind"];
  readonly enforcement: ClassLabel["enforcement"];
  /** Where the finding came from. */
  readonly source: AmbiguousItem["source"];
  /** A short plain summary; never the person's words. */
  readonly summary: string;
  readonly labelled_at: string;
}

export interface LabelsFile {
  readonly schema: "mining-labels/1";
  readonly labels: Readonly<Record<string, LabelRecord>>;
}

const SOURCE_WORDS: Readonly<Record<AmbiguousItem["source"], string>> = {
  fix_commit: "a quick fix",
  review: "a review comment",
  bug: "a bug report",
  agent_chat: "a chat with an agent",
  prose_rule: "a rule written in the repository",
};

/** The key a finding's label is stored under: a digest of its id, so no text a person wrote is kept. */
export const labelKey = (id: string): string => createHash("sha256").update(id).digest("hex").slice(0, 16);

/** A short summary that holds none of the finding's words. */
export function summaryFor(item: AmbiguousItem, label: Pick<ClassLabel, "kind">): string {
  const what = label.kind === "rule" ? "a lasting rule" : label.kind === "once" ? "a one-off" : "not a rule";
  const when = item.at === null ? "" : ` on ${item.at.slice(0, 10)}`;
  return `${SOURCE_WORDS[item.source]}${when}, judged ${what}`;
}

export const emptyLabels = (): LabelsFile => ({ schema: "mining-labels/1", labels: {} });

/** The labels file; empty when there is none or it cannot be read. */
export function readLabels(path: string): LabelsFile {
  if (!existsSync(path)) return emptyLabels();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<LabelsFile>;
    if (parsed.schema === "mining-labels/1" && typeof parsed.labels === "object" && parsed.labels !== null) return parsed as LabelsFile;
  } catch {
    // an unreadable file holds no labels to keep
  }
  return emptyLabels();
}

/** The findings that have no label yet; only these are worth asking about. */
export function unlabelled(pending: readonly AmbiguousItem[], file: LabelsFile): readonly AmbiguousItem[] {
  return pending.filter((p) => file.labels[labelKey(p.id)] === undefined);
}

/** The file with these labels added. A finding labelled before keeps its first label. */
export function withLabels(file: LabelsFile, items: readonly AmbiguousItem[], labels: readonly ClassLabel[], now: string): LabelsFile {
  const byId = new Map(items.map((i) => [i.id, i] as const));
  const next: Record<string, LabelRecord> = { ...file.labels };
  for (const l of labels) {
    const item = byId.get(l.id);
    const key = labelKey(l.id);
    if (item === undefined || next[key] !== undefined) continue;
    next[key] = { kind: l.kind, enforcement: l.enforcement, source: item.source, summary: summaryFor(item, l), labelled_at: now };
  }
  return { ...file, labels: next };
}

export function writeLabels(path: string, file: LabelsFile): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
}
