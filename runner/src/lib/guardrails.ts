import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { GUARDRAIL_CHECK_PREFIX, NEW_GUARDRAIL_CHECK_PREFIX } from "@bsf/shared";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { assertValid } from "./schema.js";
import { matchesAny } from "./ui-paths.js";

/**
 * The guardrail list: the one place that says everything the code must keep,
 * in four kinds. Static rules and formal checks are enforced by code on every
 * change. Runtime checks are handed to the verifier, and code only confirms
 * each one got an answer. Prose rules are given to builders and read against
 * the code at setup and on every gardening run.
 */

export const GUARDRAILS_PATH = ".factory/guardrails/guardrails.yaml";
export const GUARDRAILS_MD_PATH = ".factory/guardrails/GUARDRAILS.md";
export const FORMAL_DIR = ".factory/guardrails/formal";
export const SEMGREP_DIR = ".factory/guardrails/semgrep";
export const CHECKS_DIR = ".factory/guardrails/checks";
export const RULES_DIR = ".factory/rules";

export type GuardrailKind = "static" | "formal" | "runtime" | "prose";
export const GUARDRAIL_KINDS: readonly GuardrailKind[] = ["static", "formal", "runtime", "prose"];

export interface Guardrail {
  readonly id: string;
  readonly kind: GuardrailKind;
  readonly title: string;
  readonly rule: string;
  readonly scope?: readonly string[];
  readonly why: string;
  readonly origin: "setup" | "hardening" | "guardrail_finder" | "practice" | "mining";
  readonly status: "active" | "proposed";
  readonly bad?: string;
  readonly good?: string;
  readonly tool?: {
    readonly id: string;
    readonly rule: string;
    readonly config?: string;
    /** Runs the checker on one file; `{file}` stands for the file. Exit non-zero means the rule is broken (2.0.4). */
    readonly command?: string;
    /** The extension the examples are written with, such as ".sh" (2.0.4). */
    readonly ext?: string;
  };
  readonly spec?: string;
  readonly covers?: readonly string[];
  readonly command?: string;
  readonly time_limit_s?: number;
  readonly seeded_violation?: string;
  readonly steps?: readonly string[];
  readonly must_be_true?: readonly string[];
}

export interface GuardrailList {
  readonly schema: "guardrails/1";
  readonly guardrails: readonly Guardrail[];
}

export const EMPTY_LIST: GuardrailList = { schema: "guardrails/1", guardrails: [] };

/** Parses and validates list text. An empty file is an empty list. */
export function parseGuardrails(text: string): GuardrailList {
  const doc = text.trim() === "" ? EMPTY_LIST : (parseYaml(text) as unknown);
  return assertValid<GuardrailList>("guardrails", doc);
}

/** The list on disk; empty when the repo has none yet. */
export function loadGuardrails(root: string): GuardrailList {
  const path = join(root, GUARDRAILS_PATH);
  return existsSync(path) ? parseGuardrails(readFileSync(path, "utf8")) : EMPTY_LIST;
}

/** The list as the text kept in the repo: one place decides how it is written, so a list read and written again does not change. */
export function renderGuardrailsYaml(list: GuardrailList): string {
  assertValid("guardrails", list);
  return stringifyYaml(list, { lineWidth: 0 });
}

export function writeGuardrails(root: string, list: GuardrailList): void {
  const path = join(root, GUARDRAILS_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderGuardrailsYaml(list));
}

/** Writes the list and the plain-words copy together, so neither is ever out of step with the other. */
export function writeGuardrailsWithCopy(root: string, list: GuardrailList): void {
  writeGuardrails(root, list);
  const md = join(root, GUARDRAILS_MD_PATH);
  mkdirSync(dirname(md), { recursive: true });
  writeFileSync(md, renderGuardrailsMd(list));
}

export const activeOf = (list: GuardrailList): readonly Guardrail[] => list.guardrails.filter((g) => g.status === "active");

/** Whether a guardrail has anything to say about these files or these parts of the product. */
export function appliesTo(g: Guardrail, sel: { readonly files?: readonly string[]; readonly surfaces?: readonly string[] }): boolean {
  const scope = g.scope ?? [];
  if (sel.files === undefined && sel.surfaces === undefined) return true;
  if (g.kind === "runtime") return (sel.surfaces ?? []).some((s) => scope.includes(s));
  const files = sel.files ?? [];
  const globs = g.kind === "formal" ? [...scope, ...(g.covers ?? [])] : scope;
  return files.some((f) => matchesAny(f, globs));
}

/** The active guardrails a piece of work touches. No selection means all of them. */
export function selectGuardrails(
  list: GuardrailList,
  sel: { readonly files?: readonly string[]; readonly surfaces?: readonly string[]; readonly kinds?: readonly GuardrailKind[] } = {},
): readonly Guardrail[] {
  return activeOf(list).filter((g) => (sel.kinds === undefined || sel.kinds.includes(g.kind)) && appliesTo(g, sel));
}

/** A part of the product the picture names: what it is called and which files make it up. */
export interface PartRef {
  readonly name: string;
  readonly paths: readonly string[];
}

/**
 * The parts of the product, plus one for every name a runtime check puts itself
 * under that the picture does not know. A check must never sit unreachable
 * because it was worded differently from the picture: such a part counts any
 * changed file as a change to it, so the check still runs.
 */
export function withUnplacedChecks(list: GuardrailList, surfaces: readonly PartRef[]): readonly PartRef[] {
  const known = new Set(surfaces.map((s) => s.name));
  const extra: PartRef[] = [];
  for (const g of activeOf(list)) {
    if (g.kind !== "runtime") continue;
    for (const name of g.scope ?? []) {
      if (known.has(name)) continue;
      known.add(name);
      extra.push({ name, paths: ["**"] });
    }
  }
  return [...surfaces, ...extra];
}

/**
 * The names of the parts of the product a set of changed files touches, for
 * choosing which runtime checks apply. Every caller that asks "which checks
 * does this change owe?" comes here, so a check worded differently from the
 * picture is owed by a pull request just as it is by the nightly audit.
 */
export function touchedPartNames(
  list: GuardrailList,
  lookAt: readonly { readonly name: string; readonly kind: string; readonly paths: readonly string[] }[],
  changed: readonly string[],
): readonly string[] {
  const files = changed.map((f) => f.replace(/\\/g, "/"));
  return withUnplacedChecks(list, lookAt.filter((s) => s.kind !== "none"))
    .filter((p) => files.some((f) => matchesAny(f, [...p.paths])))
    .map((p) => p.name);
}

/** One runtime check as the promise text the verifier reads: its name, what to do, and what must then be true. */
const checkText = (g: Guardrail): string =>
  `${g.title}. Do: ${(g.steps ?? []).join("; ")}. ` + `Then this must be true: ${(g.must_be_true ?? []).join("; ")}.`;

/** The runtime checks for these parts of the product, as promise lines for the verifier. */
export function runtimePromises(list: GuardrailList, surfaces: readonly string[]): readonly { readonly id: string; readonly text: string }[] {
  return selectGuardrails(list, { surfaces, kinds: ["runtime"] }).map((g) => ({ id: g.id, text: checkText(g) }));
}

/**
 * The runtime checks for these parts of the product, as the promises the verifier must answer.
 *
 * Each is a promise like any other, marked as a guardrail check, so the same
 * code that asks for an answer to every promise asks for an answer to these.
 * The nightly audit uses this one: it has no change, so it goes part by part.
 */
export function guardrailChecks(list: GuardrailList, surfaces: readonly string[]): readonly string[] {
  return runtimePromises(list, surfaces).map((p) => `${GUARDRAIL_CHECK_PREFIX}${p.text}`);
}

/**
 * Every active runtime check, as the promises a pull request owes the verifier.
 *
 * Which checks a change can affect is for the verifier to say, not for a
 * guess from the names of the files it changed. So all of them are owed on
 * every pull request. A check's `scope` is only a hint, written into the
 * promise for the verifier to read.
 *
 * @param skip - ids to leave out: the checks that are new on this pull request, which are asked for separately
 */
export function everyRuntimeCheck(list: GuardrailList, skip: ReadonlySet<string> = new Set()): readonly string[] {
  return activeOf(list)
    .filter((g) => g.kind === "runtime" && !skip.has(g.id))
    .map((g) => `${GUARDRAIL_CHECK_PREFIX}${checkText(g)}${scopeHint(g)}`);
}

/** What the scope says, as a hint: the parts of the product the check was written for. It never decides whether the check is owed. */
const scopeHint = (g: Guardrail): string =>
  (g.scope ?? []).length === 0 ? "" : ` (Hint: this check was written for ${(g.scope ?? []).join(", ")}. Use that to judge whether the change can affect it.)`;

const sameLines = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * The runtime checks that are new on a pull request: in the pull request's
 * list and not in its copy at the branch point, or there with other steps or
 * other things that must be true. A check that was only waiting (proposed) and
 * is now active is new too. Only active checks count.
 *
 * @param before - the list where the branch left the default branch
 * @param after - the list on the pull request
 */
export function newRuntimeChecks(before: GuardrailList, after: GuardrailList): readonly Guardrail[] {
  const was = new Map(before.guardrails.map((g) => [g.id, g]));
  return activeOf(after).filter((g) => {
    if (g.kind !== "runtime") return false;
    const b = was.get(g.id);
    return b === undefined || b.kind !== "runtime" || b.status !== "active" || !sameLines(b.steps, g.steps) || !sameLines(b.must_be_true, g.must_be_true);
  });
}

/** The new checks as the promises the verifier must answer: each starts "New guardrail check:". */
export function newGuardrailChecks(before: GuardrailList, after: GuardrailList): readonly { readonly id: string; readonly promise: string }[] {
  return newRuntimeChecks(before, after).map((g) => ({ id: g.id, promise: `${NEW_GUARDRAIL_CHECK_PREFIX}${checkText(g)}${scopeHint(g)}` }));
}

/** A formal check whose covered code changed while its proof did not. */
export interface UnsyncedProof {
  readonly guardrail: Guardrail;
  /** The changed files the proof covers. */
  readonly files: readonly string[];
}

/**
 * The formal checks a change may have left behind: some code a proof covers
 * changed, and nothing in that proof's folder did. Whether the proof still
 * holds is for the one who made the change to say; this only finds the cases.
 */
export function unsyncedProofs(list: GuardrailList, changed: readonly string[]): readonly UnsyncedProof[] {
  const out: UnsyncedProof[] = [];
  for (const g of activeOf(list)) {
    if (g.kind !== "formal" || g.spec === undefined) continue;
    const folder = `${g.spec.replace(/\/+$/, "")}/`;
    if (changed.some((f) => f.startsWith(folder))) continue;
    const files = changed.filter((f) => !f.startsWith(folder) && matchesAny(f, [...(g.scope ?? []), ...(g.covers ?? [])]));
    if (files.length > 0) out.push({ guardrail: g, files });
  }
  return out;
}

const KIND_HEADS: Readonly<Record<GuardrailKind, string>> = {
  static: "Checked automatically on every change",
  formal: "Proven by a checker on every change that touches the code it covers",
  runtime: "Checked by using the app, every time the part of the app it covers changes",
  prose: "Rules the code must live by (checked by reading it)",
};

function block(g: Guardrail): string[] {
  const lines = [`### ${g.title}`, "", g.rule, "", `Why: ${g.why}`];
  if (g.scope !== undefined) lines.push(`Where: ${g.scope.join(", ")}`);
  if (g.kind === "formal") lines.push(`Proven for: ${(g.covers ?? []).join(", ")}. If you change that code, change the proof in the same pull request: ${g.spec ?? ""}`);
  if (g.bad !== undefined) lines.push("", "Breaks the rule:", "```", g.bad.trimEnd(), "```");
  if (g.good !== undefined) lines.push("", "Keeps the rule:", "```", g.good.trimEnd(), "```");
  if (g.kind === "runtime") {
    lines.push("", "Do:", ...(g.steps ?? []).map((s) => `- ${s}`), "", "Must be true:", ...(g.must_be_true ?? []).map((s) => `- ${s}`));
  }
  return [...lines, ""];
}

/** What an agent about to change code is told: every guardrail that touches it, all four kinds. */
export function renderBrief(list: GuardrailList, sel: { readonly files?: readonly string[]; readonly surfaces?: readonly string[] } = {}): string {
  const picked = selectGuardrails(list, sel);
  const out = [
    "# Guardrails for this change",
    "",
    "Your change must comply with every guardrail below. They are checked by the factory.",
    "If you change code that a proof covers, change the proof in the same pull request.",
    "",
  ];
  if (picked.length === 0) out.push("No guardrail covers what you are touching.", "");
  for (const kind of GUARDRAIL_KINDS) {
    const of = picked.filter((g) => g.kind === kind);
    if (of.length === 0) continue;
    out.push(`## ${KIND_HEADS[kind]}`, "");
    for (const g of of) out.push(...block(g));
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/** The whole list in plain words, for people and for a local agent. Committed; regenerated when the list changes. */
export function renderGuardrailsMd(list: GuardrailList): string {
  const out = [
    "# What this repository's code must keep",
    "",
    "This file is written by the software factory from its list of guardrails. Do not edit it by hand.",
    "Each guardrail is a rule the code must keep. The factory checks them for you.",
    "",
  ];
  const active = activeOf(list);
  if (active.length === 0) out.push("There are no guardrails yet.", "");
  for (const kind of GUARDRAIL_KINDS) {
    const of = active.filter((g) => g.kind === kind);
    if (of.length === 0) continue;
    out.push(`## ${KIND_HEADS[kind]}`, "");
    for (const g of of) out.push(...block(g));
  }
  const waiting = list.guardrails.filter((g) => g.status === "proposed");
  if (waiting.length > 0) {
    out.push("## Waiting for a person to accept", "");
    for (const g of waiting) out.push(`- ${g.title}: ${g.rule}`);
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/* ------------------------------------------------------------------ check */

/**
 * How many separate occasions a text lists, one per line that starts with a
 * dash, a star or a number. A line that starts "Confirmed by" counts as two:
 * a person who stood behind the rule is the evidence it is wanted.
 */
export function occasionsIn(text: string): number {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(\S.*)$/.exec(line);
    if (item?.[1] === undefined) continue;
    n += /^confirmed by\b/i.test(item[1]) ? 2 : 1;
  }
  return n;
}

/** What hardening needs before a prose rule can stand: the rule has come up twice, or a person confirmed it. */
export const PROSE_EVIDENCE_MINIMUM = 2;

export interface ToolRuleSource {
  /** Every rule an installed pack, a semgrep file or a check script defines, as `tool/rule`: what a list entry may point at. */
  readonly rules: ReadonlySet<string>;
  /**
   * The rules this repo wrote for itself (semgrep files and check scripts under
   * .factory/guardrails). Installed packs are a catalogue of every language's
   * presets, not rules the repo enforces, so only these must be in the list.
   */
  readonly own: ReadonlySet<string>;
}

/** Every static rule a tool config in this repo defines, as `tool/rule`. */
export function toolRulesOf(root: string): ToolRuleSource {
  const rules = new Set<string>();
  const own = new Set<string>();
  const packs = join(root, RULES_DIR);
  if (existsSync(packs)) {
    for (const f of readdirSync(packs).filter((n) => /\.ya?ml$/.test(n))) {
      const pack = parseYaml(readFileSync(join(packs, f), "utf8")) as { rules?: { id: string; tool: string }[] } | null;
      for (const r of pack?.rules ?? []) rules.add(`${r.tool}/${r.id}`);
    }
  }
  const semgrep = join(root, SEMGREP_DIR);
  if (existsSync(semgrep)) {
    for (const f of readdirSync(semgrep).filter((n) => /\.ya?ml$/.test(n))) {
      const doc = parseYaml(readFileSync(join(semgrep, f), "utf8")) as { rules?: { id: string }[] } | null;
      for (const r of doc?.rules ?? []) {
        rules.add(`semgrep/${r.id}`);
        own.add(`semgrep/${r.id}`);
      }
    }
  }
  const checks = join(root, CHECKS_DIR);
  if (existsSync(checks)) {
    for (const f of readdirSync(checks)) {
      const key = `script/${f.replace(/\.[^.]+$/, "")}`;
      rules.add(key);
      own.add(key);
    }
  }
  return { rules, own };
}

/** Problems with the list, in plain words. Empty means the list is sound and in step with the tools. */
export function checkGuardrails(root: string, list: GuardrailList): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const g of list.guardrails) {
    if (seen.has(g.id)) problems.push(`two guardrails share the id ${g.id}`);
    seen.add(g.id);
  }
  const tools = toolRulesOf(root);
  const listed = new Set<string>();
  for (const g of list.guardrails) {
    if (g.kind === "static" && g.tool !== undefined) {
      const key = `${g.tool.id}/${g.tool.rule}`;
      listed.add(key);
      if (g.status === "active" && !tools.rules.has(key)) problems.push(`${g.id}: no rule ${g.tool.rule} exists in ${g.tool.id}'s config here`);
    }
    // An idea waiting for a person has no spec yet; it is checked when it is built.
    if (g.kind === "prose" && g.status === "active" && g.origin === "hardening" && occasionsIn(g.why) < PROSE_EVIDENCE_MINIMUM) {
      problems.push(
        `${g.id}: a prose rule hardening adds must list at least ${PROSE_EVIDENCE_MINIMUM} separate occasions in its "why", one line each starting with "- " (the date and where it came up), or one line starting "- Confirmed by" and a person's name`,
      );
    }
    if (g.kind === "formal" && g.status === "active") {
      const spec = join(root, g.spec ?? "");
      if (!(g.spec ?? "").startsWith(`${FORMAL_DIR}/`)) problems.push(`${g.id}: the spec must live under ${FORMAL_DIR}/`);
      else if (!existsSync(spec) || !statSync(spec).isDirectory()) problems.push(`${g.id}: the spec folder ${g.spec} does not exist`);
      else if (!existsSync(join(spec, g.seeded_violation ?? ""))) problems.push(`${g.id}: the seeded violation ${g.seeded_violation} is missing from ${g.spec}`);
    }
  }
  for (const key of tools.own) {
    if (!listed.has(key)) problems.push(`${key} is configured in a tool but is not in the guardrail list`);
  }
  const md = join(root, GUARDRAILS_MD_PATH);
  // With no list yet there is nothing to render.
  if (list.guardrails.length > 0 && (!existsSync(md) || readFileSync(md, "utf8").replace(/\r\n/g, "\n") !== renderGuardrailsMd(list))) {
    problems.push(`${GUARDRAILS_MD_PATH} is out of date; run bsf guardrails brief`);
  }
  return problems;
}

/* -------------------------------------------------------------- weakening */

export interface GuardrailWeakening {
  readonly kind: "guardrail_removed" | "guardrail_loosened" | "rule_loosened";
  readonly id: string;
  readonly detail: string;
}

const shrunk = (before: readonly string[] | undefined, after: readonly string[] | undefined): string[] =>
  (before ?? []).filter((b) => !(after ?? []).includes(b));

/**
 * What a change to the list made weaker. Adding or tightening is free for any
 * pipeline. Removing an entry, turning an active one into a proposal, shrinking
 * where it applies, dropping a runtime step or expectation, raising a time
 * limit, or pointing a static rule at another tool rule needs a person.
 */
export function guardrailWeakening(before: GuardrailList, after: GuardrailList): readonly GuardrailWeakening[] {
  const found: GuardrailWeakening[] = [];
  const now = new Map(after.guardrails.map((g) => [g.id, g]));
  for (const b of before.guardrails) {
    if (b.status !== "active") continue;
    const a = now.get(b.id);
    const kind = b.kind === "static" ? "rule_loosened" : "guardrail_loosened";
    if (a === undefined) {
      found.push({ kind: "guardrail_removed", id: b.id, detail: `${b.kind} guardrail ${b.id} was removed` });
      continue;
    }
    if (a.status !== "active") found.push({ kind: "guardrail_removed", id: b.id, detail: `${b.id} is no longer active` });
    if (a.kind !== b.kind) found.push({ kind, id: b.id, detail: `${b.id} changed kind from ${b.kind} to ${a.kind}` });
    const lostScope = shrunk(b.scope, a.scope);
    if (lostScope.length > 0) found.push({ kind, id: b.id, detail: `${b.id} no longer applies to ${lostScope.join(", ")}` });
    if (b.kind === "formal") {
      const lost = shrunk(b.covers, a.covers);
      if (lost.length > 0) found.push({ kind, id: b.id, detail: `${b.id}'s proof no longer covers ${lost.join(", ")}` });
      if ((a.time_limit_s ?? 0) > (b.time_limit_s ?? 0)) found.push({ kind, id: b.id, detail: `${b.id}'s time limit rose from ${b.time_limit_s} to ${a.time_limit_s}` });
    }
    if (b.kind === "runtime") {
      const lostSteps = shrunk(b.steps, a.steps);
      const lostTrue = shrunk(b.must_be_true, a.must_be_true);
      if (lostSteps.length > 0) found.push({ kind, id: b.id, detail: `${b.id} dropped ${lostSteps.length} step(s)` });
      if (lostTrue.length > 0) found.push({ kind, id: b.id, detail: `${b.id} dropped ${lostTrue.length} expectation(s)` });
    }
    if (b.kind === "static" && (b.tool?.id !== a.tool?.id || b.tool?.rule !== a.tool?.rule)) {
      found.push({ kind, id: b.id, detail: `${b.id} now points at a different tool rule` });
    }
  }
  return found;
}

/** The list at a git ref or on disk, read through a loader's text. Empty when the file is missing or unreadable. */
export function listFromText(text: string | null): GuardrailList {
  if (text === null) return EMPTY_LIST;
  try {
    return parseGuardrails(text);
  } catch {
    return EMPTY_LIST;
  }
}
