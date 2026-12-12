import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, LEDGER, json, workItemPath, type Ledger } from "../lib/store.js";
import { openItemText } from "../lib/open-item-text.js";
import type { Change } from "../lib/dataref.js";
import { workItemId } from "../lib/ids.js";
import { LIMITS, limit } from "../lib/limits.js";
import { withUnplacedChecks, type PartRef } from "../lib/guardrails.js";
export { withUnplacedChecks, type PartRef };
import { filesNamedIn, knownScopesOverlap, scopeOf, type GardenScope } from "../lib/scope.js";
import {
  activeOf, selectGuardrails, type Guardrail, type GuardrailKind, type GuardrailList,
} from "../lib/guardrails.js";
import {
  AUDIT_PATH, changedBetween, headCommit, listVersion, proseToRead, trackedHashes, withFilesChecked,
  fileListVersion, proseRulesFor, worthReading,
  type GardenAudit,
} from "../lib/garden-audit.js";
import { auditProse, type ProseAuditResult } from "../lib/garden-prose.js";
import type { ToolRunResult } from "../lib/tools.js";
import { matchesAny } from "../lib/ui-paths.js";
import type { Complete } from "./chief-of-staff.js";
import { dispatchRun } from "./dispatch-run.js";
import { fingerprint, sourceKind } from "./intake.js";
import { runCommand, type Run } from "./guardrails-prove.js";
import { readStoredReport } from "./pr-report.js";
import { auditPromises } from "./verdict.js";
import { recordReport } from "./sandbox-reports.js";

/**
 * `bsf garden`: the nightly run that keeps the whole codebase in full
 * compliance with every guardrail, and pays only for what changed.
 *
 *   1. Static and formal: every static tool runs over the default branch and
 *      every violation counts. Formal checks run again only when their spec or
 *      the code they cover changed since the audit record's commit.
 *   2. Prose: a small model flags possible violations file by file, and a
 *      stronger one confirms each. Only files that changed, or that a new or
 *      changed rule now covers, are read.
 *   3. Runtime: parts of the product whose code changed since their last audit
 *      get one verifier run that answers every runtime check for them.
 *   4. Fix: every confirmed violation becomes cleanup work, one class per pull
 *      request and at most twenty files, built by the builder. There is no cap
 *      on how many: the target is zero, inside the gardening share of the budget.
 *
 * What the budget cannot cover tonight is not dropped. Files not yet read stay
 * unrecorded, so they come first next run, and the audit record says so.
 */

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const RUNTIME_AUDIT_PATH = "garden/runtime-audit.json";
/** A work item holds at most this many promises, so one verifier run answers at most this many checks. */
const MAX_PROMISES = 40;
const MAX_PROMISE_CHARS = 1000;
/** Lines of detail kept per file in a cleanup item's text, so a noisy file cannot fill it. */
const LINES_PER_FILE = 8;

export const MAX_FILES_PER_PR = LIMITS.files_per_tidy_pr.default;

/* ------------------------------------------------------------- violations */

/** One thing wrong, of any kind, in the words a builder is given. */
export interface Violation {
  readonly kind: GuardrailKind;
  /** The class a pull request is about: the guardrail's id, or the tool's rule when no guardrail names it. */
  readonly cls: string;
  readonly title: string;
  readonly requires: string;
  readonly why: string;
  /** Empty for a runtime check, which is about a part of the product and not a file. */
  readonly path: string;
  readonly line?: number;
  readonly detail: string;
}

/** The guardrail a tool's rule belongs to, when the list says. */
const byToolRule = (list: GuardrailList, rule: string): Guardrail | undefined =>
  list.guardrails.find((g) => g.kind === "static" && g.tool !== undefined && (g.tool.rule === rule || `${g.tool.id}/${g.tool.rule}` === rule));

/** Every finding of every static tool is a violation. */
export function staticViolations(results: readonly ToolRunResult[], list: GuardrailList): readonly Violation[] {
  const out: Violation[] = [];
  for (const r of results) {
    for (const f of r.findings) {
      if (f.file === "") continue;
      const g = byToolRule(list, f.rule);
      out.push({
        kind: "static",
        cls: g?.id ?? f.rule,
        title: g?.title ?? `Rule ${f.rule}`,
        requires: g?.rule ?? `Follow the rule ${f.rule}, which ${r.tool} checks.`,
        why: g?.why ?? "The repository's own checks require it.",
        path: f.file,
        ...(f.line === undefined ? {} : { line: f.line }),
        detail: f.message,
      });
    }
  }
  return out;
}

/** The formal checks to run again: those whose spec folder or covered code changed since the commit, or all when that cannot be told. */
export function formalToRun(list: GuardrailList, changed: readonly string[] | null): readonly Guardrail[] {
  return activeOf(list).filter((g) => {
    if (g.kind !== "formal") return false;
    if (changed === null) return true;
    const spec = `${(g.spec ?? "").replace(/\/+$/, "")}/`;
    return changed.some((f) => f.startsWith(spec) || matchesAny(f, [...(g.covers ?? [])]));
  });
}

export interface FormalOutcome {
  readonly passed: readonly string[];
  readonly failed: readonly { readonly id: string; readonly why: string }[];
}

/** Runs each formal check in its spec folder, inside its time limit. */
export async function runFormal(root: string, checks: readonly Guardrail[], run: Run = runCommand): Promise<FormalOutcome> {
  const passed: string[] = [];
  const failed: { id: string; why: string }[] = [];
  for (const g of checks) {
    const limitS = g.time_limit_s ?? 60;
    const r = await run(g.command ?? "", join(root, g.spec ?? ""), limitS);
    if (r.timedOut) failed.push({ id: g.id, why: `the checker did not finish in ${limitS} seconds` });
    else if (r.code !== 0) failed.push({ id: g.id, why: `the checker rejected it: ${r.output.trim().split("\n").slice(-3).join(" | ")}` });
    else passed.push(g.id);
  }
  return { passed, failed };
}

/** A failed formal check is a violation in the code it covers: the files changed there since it last held, or else every file it covers. */
export function formalViolations(
  list: GuardrailList,
  failed: FormalOutcome["failed"],
  changed: readonly string[] | null,
  tracked: Iterable<string>,
): readonly Violation[] {
  const all = [...tracked];
  const out: Violation[] = [];
  for (const { id, why } of failed) {
    const g = list.guardrails.find((x) => x.id === id);
    if (g === undefined) continue;
    const covers = [...(g.covers ?? [])];
    const inCovers = all.filter((f) => matchesAny(f, covers));
    const moved = changed === null ? [] : inCovers.filter((f) => changed.includes(f));
    const files = moved.length > 0 ? moved : inCovers;
    for (const path of files.length > 0 ? files : [""]) {
      out.push({ kind: "formal", cls: g.id, title: g.title, requires: g.rule, why: g.why, path, detail: `The proof no longer holds: ${why}.` });
    }
  }
  return out;
}

export function proseViolations(audit: ProseAuditResult, list: GuardrailList): readonly Violation[] {
  return audit.findings.flatMap((f) => {
    const g = list.guardrails.find((x) => x.id === f.rule);
    return g === undefined
      ? []
      : [{ kind: "prose" as const, cls: g.id, title: g.title, requires: g.rule, why: g.why, path: f.path, line: f.line, detail: f.why }];
  });
}

/* ---------------------------------------------------------------- classes */

/** What one pull request is about: one class, at most `files_per_tidy_pr` files. */
export interface FixItem {
  readonly cls: string;
  readonly kind: GuardrailKind | "discovery";
  readonly title: string;
  readonly requires: string;
  readonly why: string;
  readonly files: readonly string[];
  readonly lines: readonly string[];
  /** Set when a class is split over several pull requests. */
  readonly part?: { readonly n: number; readonly of: number };
}

/** Groups violations one class per item, and splits a class with more files than one pull request may touch. Worst class first. */
export function fixItems(violations: readonly Violation[], filesPerPr: number = limit("files_per_tidy_pr")): readonly FixItem[] {
  const byClass = new Map<string, Violation[]>();
  for (const v of violations) byClass.set(v.cls, [...(byClass.get(v.cls) ?? []), v]);
  const items: FixItem[] = [];
  for (const [cls, vs] of [...byClass.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    const first = vs[0]!;
    const files = [...new Set(vs.map((v) => v.path).filter((p) => p !== ""))].sort();
    const lineOf = (v: Violation): string => `${v.path === "" ? "" : `${v.path}${v.line === undefined ? "" : `:${v.line}`}: `}${v.detail}`;
    const groups: string[][] = [];
    for (let i = 0; i < files.length; i += filesPerPr) groups.push(files.slice(i, i + filesPerPr));
    if (groups.length === 0) groups.push([]);
    groups.forEach((group, i) => {
      const mine = vs.filter((v) => group.length === 0 || group.includes(v.path));
      const lines: string[] = [];
      const seen = new Map<string, number>();
      for (const v of mine) {
        const n = (seen.get(v.path) ?? 0) + 1;
        seen.set(v.path, n);
        if (n <= LINES_PER_FILE) lines.push(lineOf(v));
        else if (n === LINES_PER_FILE + 1) lines.push(`${v.path}: and more in the same file`);
      }
      items.push({
        cls, kind: first.kind, title: first.title, requires: first.requires, why: first.why, files: group, lines,
        ...(groups.length > 1 ? { part: { n: i + 1, of: groups.length } } : {}),
      });
    });
  }
  return items;
}

const KIND_WORDS: Readonly<Record<GuardrailKind, string>> = {
  static: "a rule the repository's checking tools enforce",
  formal: "a property a machine checker proves",
  runtime: "a check made by using the running app",
  prose: "a written rule the code must live by",
};

/** The text a builder is handed: what the rule is, what breaks it, and the bar the change is held to. */
export function itemBody(item: FixItem): string {
  if (item.kind === "discovery") {
    return "Look for an important behavior or invariant that no guardrail protects. Choose one group of related gaps, then add and prove every guardrail that holds up for that group. Keep the change within 20 files. If the code already has adequate checks, report what you checked and open no pull request.";
  }
  const out = [
    `The owners agreed to a guardrail, ${KIND_WORDS[item.kind]}, and the code does not keep it yet. Bring the code under it.`,
    "",
    `Guardrail: ${item.title}`,
    `What it requires: ${item.requires}`,
    `Why it is kept: ${item.why}`,
    "",
    "What is wrong:",
    ...item.lines.map((l) => `- ${l}`),
    "",
    "Change nothing beyond what the guardrail requires. In the pull request, say in plain words what now behaves differently, or say that nothing does.",
    "If the guardrail can be kept in more than one way and the results differ, do not choose: ask the one question a person must answer, and wait for the answer.",
  ];
  if (item.files.length > 0) out.push("", "Files:", ...item.files.map((f) => `- ${f}`));
  return `${out.join("\n")}\n`;
}

/* ----------------------------------------------------------------- audit */

export const emptyAudit = (list: GuardrailList): GardenAudit => ({
  schema: "garden-audit/1",
  commit: EMPTY_TREE,
  list_version: listVersion(list),
  files: {},
  parts: {},
});

/** The parts with at least one active runtime check. */
export const partsWithChecks = (list: GuardrailList, surfaces: readonly PartRef[]): readonly PartRef[] =>
  surfaces.filter((s) => selectGuardrails(list, { surfaces: [s.name], kinds: ["runtime"] }).length > 0);

/** The parts whose runtime checks must be answered tonight: never audited, or code changed since the commit they last held at. */
export function partsDue(
  list: GuardrailList,
  surfaces: readonly PartRef[],
  audit: GardenAudit | null,
  changedSince: (commit: string) => readonly string[] | null,
  skip: ReadonlySet<string> = new Set(),
): readonly PartRef[] {
  return partsWithChecks(list, surfaces).filter((s) => {
    const checks = selectGuardrails(list, { surfaces: [s.name], kinds: ["runtime"] });
    if (checks.every((g) => skip.has(g.id))) return false;
    const last = audit?.parts[s.name];
    if (last === undefined) return true;
    const changed = changedSince(last);
    return changed === null || changed.some((f) => matchesAny(f, [...s.paths]));
  });
}

/** Parts that fit one verifier run: a work item holds only so many promises. */
export function partsThatFit(list: GuardrailList, due: readonly PartRef[]): { readonly now: readonly PartRef[]; readonly later: readonly PartRef[] } {
  const now: PartRef[] = [];
  let count = 0;
  for (const p of due) {
    const n = selectGuardrails(list, { surfaces: [p.name], kinds: ["runtime"] }).length;
    if (now.length > 0 && count + n > MAX_PROMISES) continue;
    now.push(p);
    count += n;
  }
  return { now, later: due.filter((p) => !now.includes(p)) };
}

/* ------------------------------------------------------------ plan, check */

/** What tonight's checks are, decided from the audit record. Needs the data ref, runs no code from the repo. */
export interface GardenPlan {
  /** The commit the audit record last held at. Formal checks run again when their files changed after it. */
  readonly since: string;
  /** The formal checks to run tonight, by id. */
  readonly formal: readonly string[];
  /** Files changed since `since`; null when that cannot be told, and then every formal check runs. */
  readonly changed: readonly string[] | null;
}

export function planGarden(list: GuardrailList, audit: GardenAudit | null, root: string): GardenPlan {
  const since = audit?.commit ?? EMPTY_TREE;
  const changed = changedBetween(root, since, headCommit(root));
  return { since, changed, formal: formalToRun(list, changed).map((g) => g.id) };
}

/** What the tools found. Written by a step that holds no secret, because the tools run the repo's own code. */
export interface GardenChecked {
  readonly plan: GardenPlan;
  readonly static: {
    readonly results: readonly ToolRunResult[];
    readonly unavailable: readonly { readonly tool: string; readonly detail: string }[];
  };
  readonly formal: FormalOutcome;
}

/** Runs every static tool, and the formal checks the plan names, each inside its time limit. */
export async function checkGarden(o: {
  readonly root: string;
  readonly list: GuardrailList;
  readonly plan: GardenPlan;
  readonly staticTools: () => Promise<GardenChecked["static"]>;
  readonly run?: Run;
}): Promise<GardenChecked> {
  const checks = o.list.guardrails.filter((g) => g.kind === "formal" && o.plan.formal.includes(g.id));
  return { plan: o.plan, static: await o.staticTools(), formal: await runFormal(o.root, checks, o.run) };
}

/* ------------------------------------------------------------------- run */

/** The model side of the prose audit, with the money held before it starts and charged after. */
export interface GardenAI {
  readonly flag: Complete;
  readonly confirm: Complete;
  readonly flagModel: string;
  readonly confirmModel: string;
  /** Holds an allowance from the gardening share. Refused when nothing is left. */
  readonly reserve: () => Promise<{ readonly allowanceUsd: number } | { readonly refused: string }>;
  readonly settle: (spent: { readonly usd: number; readonly tokensIn: number; readonly tokensOut: number }) => Promise<void>;
}

export interface GardenOptions {
  readonly gh: GitHub;
  readonly now: string;
  readonly root: string;
  readonly list: GuardrailList;
  /** What the static tools and the formal checks found, from the step that ran them. */
  readonly checked: GardenChecked;
  readonly surfaces: readonly PartRef[];
  /** Null when there is no model key: the prose audit is then left for a night that has one. */
  readonly ai: GardenAI | null;
  /** Concurrency slots free right now; the rest stay queued for the rollup. */
  readonly freeSlots?: number;
  readonly ref?: string;
  /** Work out everything and write nothing. */
  readonly plan?: boolean;
  /** Test seam: the text of a file. */
  readonly read?: (path: string) => string | null;
}

export interface GardenReport {
  readonly violations: number;
  readonly byKind: Readonly<Record<GuardrailKind, number>>;
  readonly filed: readonly string[];
  readonly dispatched: readonly string[];
  /** Classes held back tonight because their files overlap another cleanup in flight. They come back tomorrow. */
  readonly held: readonly string[];
  /** Files the prose audit could not get to. */
  readonly unread: number;
  readonly proseStopped: string | null;
  /** The runtime audit this run asks for, when a part of the product is due. */
  readonly runtime: { readonly workItem: string; readonly commit: string; readonly parts: readonly string[] } | null;
  /** Things worth saying in the log, in plain words. */
  readonly notes: readonly string[];
}

/** What open gardening items are already changing, and what they are already fixing. */
async function inFlight(store: FactoryStore, ledger: Ledger): Promise<{ scopes: GardenScope[]; files: Set<string>; classes: Set<string> }> {
  const scopes: GardenScope[] = [];
  const files = new Set<string>();
  const classes = new Set<string>();
  for (const o of ledger.open) {
    if (o.pipeline !== "gardening") continue;
    for (const c of o.fixes ?? []) classes.add(c);
    const named = filesNamedIn((await openItemText(store, o.work_item, "Its text is not compared.")) ?? "");
    for (const f of named) files.add(f);
    scopes.push(scopeOf(named));
  }
  return { scopes, files, classes };
}

const readOrNull = (root: string) => (path: string): string | null => {
  try {
    return readFileSync(join(root, path), "utf8");
  } catch {
    return null;
  }
};

const countBy = (vs: readonly Violation[]): Record<GuardrailKind, number> => ({
  static: vs.filter((v) => v.kind === "static").length,
  formal: vs.filter((v) => v.kind === "formal").length,
  runtime: vs.filter((v) => v.kind === "runtime").length,
  prose: vs.filter((v) => v.kind === "prose").length,
});

/** Files cleanup items, and dispatches them into the free slots. Returns what it filed and what it held back. */
export async function fileFixItems(o: {
  readonly gh: GitHub;
  readonly store: FactoryStore;
  readonly ledger: Ledger;
  readonly now: string;
  readonly items: readonly FixItem[];
  readonly scopes: readonly GardenScope[];
  readonly plan?: boolean;
  readonly freeSlots?: number;
  readonly ref?: string;
}): Promise<{ filed: string[]; dispatched: string[]; held: string[]; ledger: Ledger }> {
  const taken: GardenScope[] = [...o.scopes];
  const changes: Change[] = [];
  const filed: string[] = [];
  const held: string[] = [];
  const open = [...o.ledger.open];
  for (const item of o.items) {
    const scope = scopeOf(item.files);
    // Two pull requests over one file race each other. The later one waits a night: what is still wrong tomorrow is found again.
    if (scope !== null && taken.some((t) => knownScopesOverlap(t, scope))) {
      held.push(item.cls);
      continue;
    }
    taken.push(scope);
    if (o.plan === true) {
      filed.push(`(planned) ${item.cls}`);
      continue;
    }
    const id = workItemId(Date.parse(o.now) || Date.now());
    const workItem = {
      schema: "work-item/1" as const,
      id,
      created_at: o.now,
      source: { kind: sourceKind("schedule_gardening"), ref: null, actor: "factory", via: null },
      trigger_class: "scheduled" as const,
      pipeline: "gardening" as const,
      title: `Gardening: ${item.title}${item.part === undefined ? "" : ` (part ${item.part.n} of ${item.part.of})`}`,
      body: itemBody(item),
      priority: "normal" as const,
      fingerprint: fingerprint({ title: `${item.cls} ${item.files[0] ?? ""}`, body: "gardening" }),
      status: "queued" as const,
      runs: [],
      pr: null,
      parent: null,
      related: [],
      spec: null,
    };
    changes.push({ path: workItemPath(id), content: json(workItem) });
    open.push({
      work_item: id, pipeline: "gardening", status: "queued", fingerprint: workItem.fingerprint,
      priority: "normal", created_at: o.now,
      // What stops the next night filing the same thing while this one is open.
      fixes: [item.cls],
    });
    filed.push(id);
  }
  let ledger = o.ledger;
  if (changes.length > 0) {
    ledger = { ...o.ledger, updated_at: o.now, open };
    changes.push({ path: LEDGER, content: json(ledger) });
    await o.store.put(changes, `garden: file ${filed.length} item(s)`);
  }
  // Only into free slots. The rest stay queued and the rollup starts them as runs finish.
  const dispatched: string[] = [];
  if (o.plan !== true) {
    for (const id of filed.slice(0, Math.max(0, o.freeSlots ?? filed.length))) {
      const sent = await dispatchRun({ gh: o.gh, workItem: id, ...(o.ref === undefined ? {} : { ref: o.ref }) });
      if (sent.sent) dispatched.push(id);
    }
  }
  return { filed, dispatched, held, ledger };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** One plain sentence for the dashboard about what the night could not get to. Empty when it got to everything. */
export function waitingNote(unreadFiles: number, partsLater: number, stopped: string | null, noModel: boolean): string {
  const bits: string[] = [];
  if (unreadFiles > 0) bits.push(plural(unreadFiles, "file"));
  if (partsLater > 0) bits.push(plural(partsLater, "part of the product", "parts of the product"));
  if (bits.length === 0) return "";
  const why = noModel
    ? "no model key was available to read them"
    : stopped !== null
      ? stopped
      : "they did not fit in one run";
  return `${bits.join(" and ")} not checked tonight because ${why}. They go first next run.`;
}

const GUARDRAIL_DISCOVERY: FixItem = {
  cls: "guardrail-discovery",
  kind: "discovery",
  title: "Add guardrails for an uncovered part of the code",
  requires: "",
  why: "",
  files: [],
  lines: [],
};

export async function runGarden(opts: GardenOptions & { readonly discoverGuardrails?: boolean }): Promise<GardenReport> {
  const store = new FactoryStore(opts.gh);
  const notes: string[] = [];
  const ledger = await store.ledger(opts.now);
  const audit = await store.get<GardenAudit>(AUDIT_PATH, "garden-audit");
  const head = headCommit(opts.root);
  const tracked = trackedHashes(opts.root);
  const claimed = await inFlight(store, ledger);

  /* 1. static, everything; formal, what moved */
  const ran = opts.checked.static;
  for (const u of ran.unavailable) notes.push(`${u.tool} could not run, so its rules were not checked tonight: ${u.detail}`);
  const violations: Violation[] = [...staticViolations(ran.results, opts.list)];

  const sinceCommit = opts.checked.plan.since;
  const formal = opts.checked.formal;
  violations.push(...formalViolations(opts.list, formal.failed, opts.checked.plan.changed, tracked.keys()));

  /* 2. prose, only what is not yet known to comply */
  const work = proseToRead(opts.list, tracked, audit, claimed.files);
  let prose: ProseAuditResult | null = null;
  let proseHeld = false;
  if (work.length > 0 && opts.ai !== null && opts.plan !== true) {
    const held = await opts.ai.reserve();
    if ("refused" in held) {
      notes.push(`The prose audit did not start: ${held.refused}.`);
      proseHeld = true;
    } else {
      prose = await auditProse({
        work, read: opts.read ?? readOrNull(opts.root), flag: opts.ai.flag, confirm: opts.ai.confirm,
        flagModel: opts.ai.flagModel, confirmModel: opts.ai.confirmModel, allowanceUsd: held.allowanceUsd,
      });
      await opts.ai.settle({ usd: prose.spentUsd, tokensIn: prose.tokens.in, tokensOut: prose.tokens.out });
      violations.push(...proseViolations(prose, opts.list));
    }
  }
  const unread = prose === null ? work.length : prose.unread.length;

  /* 3. runtime, only parts that changed */
  const due = partsDue(opts.list, opts.surfaces, audit, (c) => changedBetween(opts.root, c, head), claimed.classes);
  const fits = partsThatFit(opts.list, due);
  let runtime: GardenReport["runtime"] = null;
  if (fits.now.length > 0 && opts.plan !== true) {
    runtime = await fileRuntimeAudit(store, opts.list, fits.now, head, opts.now);
  } else if (fits.now.length > 0) {
    runtime = { workItem: "(planned)", commit: head, parts: fits.now.map((p) => p.name) };
  }

  /* 4. fix */
  const live = violations.filter((v) => v.path === "" ? !claimed.classes.has(v.cls) : !claimed.files.has(v.path));
  const repairs = fixItems(live);
  const discover = opts.discoverGuardrails === true && head !== audit?.commit &&
    repairs.length === 0 && !claimed.classes.has(GUARDRAIL_DISCOVERY.cls);
  const items = discover ? [GUARDRAIL_DISCOVERY] : repairs;
  const result = await fileFixItems({
    gh: opts.gh, store, ledger, now: opts.now, items, scopes: claimed.scopes,
    ...(opts.plan === true ? { plan: true } : {}),
    ...(opts.freeSlots === undefined ? {} : { freeSlots: opts.freeSlots }),
    ...(opts.ref === undefined ? {} : { ref: opts.ref }),
  });

  /* what was checked, recorded */
  if (opts.plan !== true) {
    const base = audit ?? emptyAudit(opts.list);
    const checked = prose === null ? [] : prose.clean.map((w) => ({ path: w.path, hash: w.hash, version: w.version }));
    const withFiles = withFilesChecked(base, checked, tracked);
    const waiting = unread + fits.later.length;
    const why = prose?.stopped ?? (proseHeld ? "the gardening share of the budget is used up" : null);
    const note = waitingNote(unread, fits.later.length, why, opts.ai === null && work.length > 0);
    const next: GardenAudit = {
      ...withFiles,
      // The commit moves only when every formal check that had to run held; otherwise the ones that failed run again tomorrow.
      commit: formal.failed.length === 0 ? head : sinceCommit,
      list_version: listVersion(opts.list),
      audited_at: opts.now,
      files_behind: unread,
      last_run: { at: opts.now, found: violations.length, filed: result.filed.length, waiting, ...(note === "" ? {} : { note }) },
    };
    await store.put([{ path: AUDIT_PATH, content: json(next) }], "garden: audit record");
  }

  return {
    violations: violations.length,
    byKind: countBy(violations),
    filed: result.filed,
    dispatched: result.dispatched,
    held: result.held,
    unread,
    proseStopped: prose?.stopped ?? null,
    runtime,
    notes,
  };
}

/* ---------------------------------------------------------------- runtime */

/** The promise lines the verifier answers for these parts, each short enough for a work item to hold. */
export function auditPromiseLines(list: GuardrailList, parts: readonly PartRef[]): readonly string[] {
  return auditPromises(list, parts.map((p) => p.name)).map((p) => (p.length > MAX_PROMISE_CHARS ? `${p.slice(0, MAX_PROMISE_CHARS - 1)}…` : p));
}

/** Writes the one work item the audit's verifier run reads its checks from, and notes which parts it covers. It is not in the ledger: it builds nothing. */
async function fileRuntimeAudit(
  store: FactoryStore,
  list: GuardrailList,
  parts: readonly PartRef[],
  commit: string,
  now: string,
): Promise<NonNullable<GardenReport["runtime"]>> {
  const id = workItemId(Date.parse(now) || Date.now());
  const names = parts.map((p) => p.name);
  const item = {
    schema: "work-item/1" as const,
    id,
    created_at: now,
    source: { kind: sourceKind("schedule_gardening"), ref: null, actor: "factory", via: null },
    trigger_class: "scheduled" as const,
    pipeline: "gardening" as const,
    title: `Audit of the running app: ${names.join(", ")}`,
    body:
      "Nothing is being changed. This is a check of the app as it is now.\n\n" +
      `For each part of the product named here, do the steps of each check in the app and say whether what must be true is true: ${names.join(", ")}.\n` +
      "Every check is done here: nothing is being changed, so no check can be \"not affected\". Answer holds when it is true and broken when it is not. If the sandbox lacks something the check needs, answer could_not_do, say what is missing, and write sandbox-report.json.",
    priority: "normal" as const,
    fingerprint: fingerprint({ title: `runtime audit ${names.join(" ")}`, body: commit }),
    status: "running" as const,
    runs: [],
    pr: null,
    parent: null,
    related: [],
    spec: null,
    promises: auditPromiseLines(list, parts),
  };
  await store.put(
    [
      { path: workItemPath(id), content: json(item) },
      { path: RUNTIME_AUDIT_PATH, content: json({ work_item: id, commit, parts: names }) },
    ],
    "garden: ask for a runtime audit",
  );
  return { workItem: id, commit, parts: names };
}

export interface RuntimeResultReport {
  readonly held: readonly string[];
  readonly broken: readonly string[];
  readonly unanswered: readonly string[];
  readonly filed: readonly string[];
  readonly dispatched: readonly string[];
}

const same = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Reads what the audit's verifier run said about each runtime check.
 *
 * A part whose every check holds is recorded as audited at the commit. A check
 * that is broken becomes cleanup work for the part. A check with no answer, or
 * "not checked", "could not do" (a sandbox report is filed) or "not affected" (which an
 * audit has no meaning for), leaves the part unrecorded, so tomorrow's run asks again.
 */
export async function runtimeResult(o: {
  readonly gh: GitHub;
  readonly now: string;
  readonly list: GuardrailList;
  readonly freeSlots?: number;
  readonly ref?: string;
  readonly plan?: boolean;
}): Promise<RuntimeResultReport | null> {
  const store = new FactoryStore(o.gh);
  const asked = await store.data.readJson<{ work_item: string; commit: string; parts: string[] }>(RUNTIME_AUDIT_PATH);
  if (asked === null) return null;
  const stored = await readStoredReport(store, asked.work_item, "verifier").catch(() => null);
  const answered = stored !== null && (stored.commit === undefined || stored.commit === asked.commit) ? stored.report.answers ?? [] : [];
  const held: string[] = [];
  const broken: string[] = [];
  const unanswered: string[] = [];
  const couldNot: { id: string; missing: string; why: string }[] = [];
  const violations: Violation[] = [];
  const passing: string[] = [];
  for (const part of asked.parts) {
    let ok = true;
    for (const g of selectGuardrails(o.list, { surfaces: [part], kinds: ["runtime"] })) {
      const a = answered.find((x) => x.promise.includes(g.title) || same(x.promise, g.title));
      // not_affected has no meaning without a change to judge: the audit refuses it, so it counts as no answer too.
      if (a === undefined || a.answer === "not_checked" || a.answer === "not_affected" || a.answer === "could_not_do") {
        ok = false;
        unanswered.push(g.id);
        if (a?.answer === "could_not_do") couldNot.push({ id: g.id, missing: a.missing, why: a.why });
      } else if (a.answer === "broken") {
        ok = false;
        broken.push(g.id);
        violations.push({
          kind: "runtime", cls: g.id, title: g.title, requires: g.rule, why: g.why, path: "",
          detail: `In "${part}": ${a.why}`,
        });
      } else {
        held.push(g.id);
      }
    }
    if (ok) passing.push(part);
  }

  // A check the sandbox could not do is a gap in the sandbox: it is reported, so the factory repairs it on its own.
  if (o.plan !== true) {
    for (const c of couldNot) {
      await recordReport(store, { role: "verifier", needs: c.missing, paths: [], why: `the nightly audit could not do the check "${c.id}": ${c.why}` }, asked.work_item, o.now);
    }
  }

  const ledger = await store.ledger(o.now);
  const live = await inFlight(store, ledger);
  const items = fixItems(violations.filter((v) => !live.classes.has(v.cls)));
  const result = await fileFixItems({
    gh: o.gh, store, ledger, now: o.now, items, scopes: live.scopes,
    ...(o.plan === true ? { plan: true } : {}),
    ...(o.freeSlots === undefined ? {} : { freeSlots: o.freeSlots }),
    ...(o.ref === undefined ? {} : { ref: o.ref }),
  });

  if (o.plan !== true) {
    const audit = (await store.get<GardenAudit>(AUDIT_PATH, "garden-audit")) ?? emptyAudit(o.list);
    const parts = { ...audit.parts };
    for (const p of passing) parts[p] = asked.commit;
    const left = asked.parts.length - passing.length;
    const prev = audit.last_run;
    const next: GardenAudit = {
      ...audit,
      parts,
      last_run: {
        at: o.now,
        found: (prev?.found ?? 0) + violations.length,
        filed: (prev?.filed ?? 0) + result.filed.length,
        waiting: (prev?.waiting ?? 0) + (unanswered.length > 0 ? left : 0),
        ...(unanswered.length > 0
          ? { note: `${[prev?.note, `${plural(left, "part")} of the product could not be fully checked by using the app. They go first next run.`].filter((x) => x !== undefined && x !== "").join(" ")}` }
          : prev?.note === undefined ? {} : { note: prev.note }),
      },
    };
    // The audit item builds nothing and is not in the ledger, so it is removed once it is read.
    await store.put(
      [{ path: AUDIT_PATH, content: json(next) }, { path: workItemPath(asked.work_item), content: null }, { path: RUNTIME_AUDIT_PATH, content: null }],
      "garden: runtime audit read",
    );
  }
  return { held, broken, unanswered, filed: result.filed, dispatched: result.dispatched };
}

/* ------------------------------------------------------------ record-audit */

/**
 * Records that everything was checked at this commit against the current list:
 * every file in the scope of a prose rule, and every part of the product with
 * runtime checks. Setup calls it as its last step, so gardening starts from
 * "everything checked" and pays only for what changes after.
 */
export function auditAtCommit(
  list: GuardrailList,
  tracked: ReadonlyMap<string, string>,
  surfaces: readonly PartRef[],
  commit: string,
  now: string,
): GardenAudit {
  const files: Record<string, { hash: string; list_version: string }> = {};
  for (const [path, hash] of tracked) {
    if (!worthReading(path)) continue;
    const rules = proseRulesFor(list, path);
    if (rules.length > 0) files[path] = { hash, list_version: fileListVersion(rules) };
  }
  const parts: Record<string, string> = {};
  for (const p of partsWithChecks(list, surfaces)) parts[p.name] = commit;
  return {
    schema: "garden-audit/1",
    commit,
    list_version: listVersion(list),
    audited_at: now,
    files_behind: 0,
    files,
    parts,
    last_run: { at: now, found: 0, filed: 0, waiting: 0, note: "Setup checked everything and left nothing to fix." },
  };
}

export async function recordAudit(o: {
  readonly gh: GitHub;
  readonly root: string;
  readonly now: string;
  readonly list: GuardrailList;
  readonly surfaces: readonly PartRef[];
  readonly commit?: string;
}): Promise<GardenAudit> {
  const audit = auditAtCommit(o.list, trackedHashes(o.root), o.surfaces, o.commit ?? headCommit(o.root), o.now);
  await new FactoryStore(o.gh).put([{ path: AUDIT_PATH, content: json(audit) }], "garden: setup checked everything");
  return audit;
}
