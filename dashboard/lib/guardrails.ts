/**
 * Purpose:
 *   What the Guardrails page shows. A guardrail is a rule the code must keep. The repository holds
 *   one list of them (`.factory/guardrails/guardrails.yaml`), in four kinds. This file reads that
 *   list defensively, names each kind by what it does for a person, and works out the other things
 *   the page shows: where each rule came from, how many old cases are left to clear, and when the
 *   whole codebase was last checked against the list. All pure, so the page only lays them out.
 *
 * Exports:
 *   - `GuardrailEntry`, `GuardKind`, `GUARD_KINDS`: one list entry, and the four kinds with their plain words.
 *   - `parseGuardrailList`: the list from the file's text; null when there is no readable list.
 *   - `groupByKind`, `proposedOf`: the active entries by kind, and the ones waiting for a person.
 *   - `originWords`, `scopeWords`: where an entry came from and where it applies, in plain words.
 *   - `oldCasesFor`, `oldCasesTotal`: how many old violations are left for a rule, and in all.
 *   - `GardenAudit`, `parseAudit`, `auditSummary`: the last whole-codebase check, read defensively.
 */
import { parse as parseYaml } from "yaml";
import type { BaselinesFile } from "./types";

export type GuardKind = "static" | "formal" | "runtime" | "prose";

/** One entry of the list, with only what the page reads. */
export interface GuardrailEntry {
  readonly id: string;
  readonly kind: GuardKind;
  readonly title: string;
  readonly rule: string;
  readonly why: string;
  readonly origin: string;
  readonly status: "active" | "proposed" | "disabled";
  readonly scope: readonly string[];
  /** The tool's own rule name, for a rule checked on every change. It ties the entry to its old cases. */
  readonly toolRule: string | null;
  /** v2 static/formal/runtime check command or check description, when present. */
  readonly command?: string | null;
  readonly check?: string | null;
}

/** The four kinds in the order the page lists them: a heading and a line saying what each one does, by its effect. */
export const GUARD_KINDS: readonly { readonly id: GuardKind; readonly label: string; readonly note: string; readonly guards: string }[] = [
  { id: "static", label: "Checked on every change", note: "A tool reads each change and refuses it when it breaks the rule.", guards: "Guards the code itself." },
  { id: "formal", label: "Proven by a checker", note: "A program proves the rule holds, however the pieces are used together.", guards: "Guards a property that must never fail." },
  { id: "runtime", label: "Checked by using the app", note: "The factory uses the app the way a person would, and each answer must be yes.", guards: "Guards how the app behaves." },
  { id: "prose", label: "Rules the code must live by", note: "Written in words. Every builder reads them first, and the code is read against them often.", guards: "Guards the way the code is written." },
];

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const strings = (v: unknown): readonly string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s !== "") : []);

/**
 * The list from the file's text, one entry at a time. An entry that is not an object, or has no id
 * or a kind that is not one of the four, is skipped rather than failing the page. Null when the text
 * is not a list at all.
 *
 * source: the contents of `guardrails.yaml`.
 */
export function parseGuardrailList(source: string | null): readonly GuardrailEntry[] | null {
  if (source === null) return null;
  let doc: unknown;
  try {
    doc = parseYaml(source);
  } catch {
    return null;
  }
  const raw = (doc as { guardrails?: unknown } | null)?.guardrails;
  if (!Array.isArray(raw)) return null;
  const out: GuardrailEntry[] = [];
  for (const r of raw as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const e = r as Record<string, unknown>;
    const kind = GUARD_KINDS.find((k) => k.id === e["kind"])?.id;
    const id = text(e["id"]);
    if (kind === undefined || id === "") continue;
    const tool = e["tool"];
    const toolRule = typeof tool === "object" && tool !== null ? text((tool as Record<string, unknown>)["rule"]) : "";
    const rawStatus = e["status"];
    const status: GuardrailEntry["status"] =
      rawStatus === "proposed" ? "proposed" : rawStatus === "disabled" ? "disabled" : "active";
    const paths = strings(e["paths"]);
    const scope = paths.length > 0 ? paths : strings(e["scope"]);
    const command = text(e["command"]);
    const check = text(e["check"]);
    out.push({
      id,
      kind,
      title: text(e["title"]) || id,
      rule: text(e["rule"]),
      why: text(e["why"]),
      origin: text(e["origin"]),
      status,
      scope,
      toolRule: toolRule === "" ? null : toolRule,
      ...(command !== "" ? { command } : {}),
      ...(check !== "" ? { check } : {}),
    });
  }
  return out;
}

/** The active entries sorted into their kinds. A kind with none is left out. */
export function groupByKind(list: readonly GuardrailEntry[]): readonly { readonly kind: (typeof GUARD_KINDS)[number]; readonly items: readonly GuardrailEntry[] }[] {
  return GUARD_KINDS.map((kind) => ({ kind, items: list.filter((g) => g.status === "active" && g.kind === kind.id) })).filter((g) => g.items.length > 0);
}

/** The entries waiting for a person to accept or turn them down. */
export const proposedOf = (list: readonly GuardrailEntry[]): readonly GuardrailEntry[] => list.filter((g) => g.status === "proposed");

/** What the person sees for where an entry came from. Never the raw name. */
export function originWords(origin: string): string {
  switch (origin) {
    case "setup": return "Written when the factory was set up";
    case "hardening": return "Added after a mistake was corrected";
    case "guardrail_finder": return "Spotted by the factory while reading the code";
    case "practice": return "Written by a person from their own session";
    case "mining": return "Suggested from corrections people made to an agent";
    default: return "";
  }
}

/** Where an entry applies, in words: "Everywhere" when the list names no paths or parts. */
export function scopeWords(g: Pick<GuardrailEntry, "kind" | "scope">): string {
  if (g.scope.length === 0) return "Everywhere";
  const shown = g.scope.slice(0, 3).join(", ");
  const more = g.scope.length > 3 ? ` and ${g.scope.length - 3} more` : "";
  return `${g.kind === "runtime" ? "Parts of the app" : "Files"}: ${shown}${more}`;
}

/** How many old violations of a rule are still to be cleared. Null when no record names that rule. */
export function oldCasesFor(g: Pick<GuardrailEntry, "toolRule">, baselines: BaselinesFile | null): number | null {
  if (g.toolRule === null || baselines === null) return null;
  const r = baselines.rules[g.toolRule];
  return r === undefined ? null : r.retired === true ? 0 : r.count;
}

/** Old violations left across every rule. */
export function oldCasesTotal(baselines: BaselinesFile | null): number {
  return Object.values(baselines?.rules ?? {}).reduce((n, r) => n + (r.retired === true ? 0 : r.count), 0);
}

/** The last whole-codebase check, as the gardening run writes it. */
export interface GardenAudit {
  readonly commit: string;
  readonly listVersion: string;
  /** The version of the list each file was last checked under, by path. */
  readonly files: Readonly<Record<string, string>>;
  /** Files still waiting to be read, as the run that wrote the record counted them; null in a record that predates the count. */
  readonly filesBehind: number | null;
  /** The commit each part of the product was last tried at, by part. */
  readonly parts: Readonly<Record<string, string>>;
}

const stringMap = (v: unknown, pick: (x: unknown) => string): Readonly<Record<string, string>> => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pick(x)]));
};

/**
 * How many files the run that wrote the record said were still waiting. A record from before the count was kept has only the
 * last run's "waiting" (files and parts together), which setup writes as 0 and which is the best answer there is.
 */
function waitingFiles(a: Record<string, unknown>): number | null {
  const own = a["files_behind"];
  if (typeof own === "number" && own >= 0) return own;
  const waiting = (a["last_run"] as { waiting?: unknown } | null | undefined)?.waiting;
  return typeof waiting === "number" && waiting >= 0 ? waiting : null;
}

/** Reads `garden/audit.json` without trusting its shape. Null when it is missing or is not an audit. */
export function parseAudit(raw: unknown): GardenAudit | null {
  if (typeof raw !== "object" || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (a["schema"] !== "garden-audit/1") return null;
  const version = a["list_version"];
  return {
    commit: text(a["commit"]),
    listVersion: typeof version === "number" || typeof version === "string" ? String(version) : "",
    files: stringMap(a["files"], (x) => {
      const v = (x as { list_version?: unknown } | null)?.list_version;
      return typeof v === "number" || typeof v === "string" ? String(v) : "";
    }),
    filesBehind: waitingFiles(a),
    parts: stringMap(a["parts"], text),
  };
}

/** The audit as one plain sentence and the numbers behind it. `null` audit means it has not run yet. */
export function auditSummary(audit: GardenAudit | null): { readonly said: string; readonly files: number; readonly current: number; readonly parts: number; readonly partNames: readonly string[] } {
  if (audit === null) return { said: "Not yet audited. The first check of the whole codebase runs with the next night's upkeep.", files: 0, current: 0, parts: 0, partNames: [] };
  const paths = Object.keys(audit.files);
  // Each file's own list_version covers only the rules that apply to that file, so it is never equal to the whole list's. The run that wrote the record counted what is still waiting.
  const behind = Math.min(paths.length, audit.filesBehind ?? 0);
  const current = paths.length - behind;
  const at = audit.commit === "" ? "" : ` at change ${audit.commit.slice(0, 7)}`;
  const said =
    paths.length === 0
      ? `The whole codebase was last checked${at}.`
      : behind === 0
        ? `All ${paths.length} files were checked against today's list${at}.`
        : `${current} of ${paths.length} files were checked against today's list${at}. ${behind} ${behind === 1 ? "is" : "are"} waiting for the next pass.`;
  return { said, files: paths.length, current, parts: Object.keys(audit.parts).length, partNames: Object.keys(audit.parts) };
}
