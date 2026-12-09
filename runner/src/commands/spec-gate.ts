import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { minimatch } from "minimatch";
import { PROMISE_MAX_CHARS, promiseProblems } from "@bsf/shared";

/**
 * The checks a spec must pass before any code is written.
 *
 * Only what can be decided mechanically. Whether a plan honours a practice
 * that takes judgement is for the agents and the reviewer; a script that
 * claimed to check it would be checking words, not meaning.
 */

export interface SpecLike {
  readonly plan?: unknown;
  readonly ui_change?: unknown;
  readonly files?: readonly string[];
  readonly research?: readonly { readonly claim?: unknown; readonly source?: unknown }[];
  /** Where the repository's own rules require what the factory cannot do here. */
  readonly conflicts?: unknown;
  /** Where no conversation agreed promises, the promises the spec writes. */
  readonly promises?: unknown;
}

export interface SpecGateInput {
  readonly spec: SpecLike;
  /** The repo checkout, to confirm a cited file exists. */
  readonly root: string;
  /** Glob patterns no pipeline may change without a trusted human. */
  readonly protectedPaths: readonly string[];
  /** Paths this pipeline is allowed to change despite their protection. */
  readonly pipelineExclusions?: readonly string[];
  /**
   * What gh-aw does with a change to a protected file in this pipeline's pull
   * request (`protected_files.policy`). Absent means the default, `request-review`.
   */
  readonly protectedFilesPolicy?: "request-review" | "blocked" | "fallback-to-issue" | "allowed";
  /** The work item's pipeline. Product work must say whether it touches the UI. */
  readonly pipeline?: string;
}

/**
 * A source is a reference, optionally followed by a note:
 *
 *   https://example.com/docs#section      a page in the world
 *   src/lib/money.ts:42 (formatCents)     a file, or a line of it, in the repo
 *   ran: npx vitest run lib/              an experiment the spec ran itself
 *
 * Only the reference is checked; the note is for the reader. An experiment
 * cannot be checked after the fact, so it is accepted when it names the
 * command, which is what lets a reviewer run it again.
 */
export const SOURCE_FORMS =
  'a URL ("https://…"), a repo path ("src/a.ts" or "src/a.ts:42"), or an experiment you ran ("ran: <command>"), each optionally followed by a note';

export function sourceProblem(source: string, root: string): string | null {
  const ran = /^ran:\s*(.*)$/s.exec(source);
  if (ran !== null) {
    return (ran[1] ?? "").trim() === "" ? `cites an experiment without its command: ${source}` : null;
  }
  const ref = (source.split(/\s+/)[0] ?? "").replace(/[,;.)]+$/, "");
  if (/^https?:\/\//.test(ref)) {
    try {
      new URL(ref);
      return null;
    } catch {
      return `cites a malformed URL: ${ref}`;
    }
  }
  const m = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/.exec(ref);
  const rel = normalize(m?.[1] ?? ref);
  if (rel.startsWith("..") || rel.startsWith("/")) return `cites a path outside the repo: ${ref}`;
  const full = join(root, rel);
  if (!existsSync(full)) {
    return `cites "${ref}", which is not a file in the repo. A source is ${SOURCE_FORMS}`;
  }
  const line = m?.[2] === undefined ? null : Number(m[2]);
  if (line !== null && statSync(full).isFile()) {
    const lines = readFileSync(full, "utf8").split("\n").length;
    if (line < 1 || line > lines) return `cites line ${line} of ${rel}, which has ${lines}`;
  }
  return null;
}

export function specProblems(input: SpecGateInput): readonly string[] {
  const problems: string[] = [];
  const research = input.spec.research ?? [];

  // Whether the change touches the UI decides whether its PR must carry a
  // video, so it is the spec's call, made before any code exists, and not
  // something the builder or verifier can decide in their own favour later.
  if (input.spec.ui_change !== undefined && typeof input.spec.ui_change !== "boolean") {
    problems.push("ui_change must be true or false");
  } else if (input.pipeline === "product_work" && input.spec.ui_change === undefined) {
    problems.push(
      "the spec does not say whether the change touches the UI: set ui_change to true if a person will see or do anything different in a browser, false if not",
    );
  }

  // Research the plan rests on. A plan with none is a plan from memory.
  if (research.length === 0) {
    problems.push("the spec cites no research: say what the plan rests on, in the codebase or beyond it, and where");
  }
  research.forEach((r, i) => {
    const claim = typeof r.claim === "string" ? r.claim.trim() : "";
    const source = typeof r.source === "string" ? r.source.trim() : "";
    if (claim === "") problems.push(`research ${i + 1} has no claim`);
    if (source === "") {
      problems.push(`research ${i + 1} ("${claim.slice(0, 60)}") has no source`);
      return;
    }
    const problem = sourceProblem(source, input.root);
    if (problem !== null) problems.push(`research ${i + 1} ${problem}`);
  });

  const { conflicts, problems: conflictProblems } = readConflicts(input.spec.conflicts);
  problems.push(...conflictProblems);

  // A planned file is one of three things: free to change, changed only with a
  // person's review (the policy sends it there), or impossible to write. Only
  // the last is a conflict. Whatever the repository's own rules ask for is
  // planned unless the factory truly cannot write it.
  const raised = new Set(conflicts.map((c) => c.file));
  for (const f of input.spec.files ?? []) {
    const limit = limitOn(f, input);
    if (limit.kind !== "cannot") continue;
    if (raised.has(f)) {
      problems.push(`${f} is in both files and conflicts: a conflict is a file the plan leaves out, so remove it from files`);
    } else {
      problems.push(
        `the plan changes ${f}, which the factory cannot write (${limit.why}). If the repository's own rules require it, remove it from files and raise it in conflicts, with the rule, the limit and what the plan does instead`,
      );
    }
  }

  problems.push(...planProblems(input.spec.plan));
  problems.push(...writtenPromiseProblems(input.spec.promises));
  return problems;
}

/** What may be done to a file the plan names. */
export type FileLimit =
  | { readonly kind: "free" }
  /** Allowed, and the pull request asks a person to review it. */
  | { readonly kind: "review" }
  /** Cannot be written by any token the factory holds, or by this pipeline's pull request. */
  | { readonly kind: "cannot"; readonly why: string };

/**
 * No token the factory holds can push under `.github/workflows/`: GitHub
 * refuses it without the `workflows` permission, which the factory's App must
 * never hold. This is GitHub's rule, so it holds in every repository.
 */
const NEVER_WRITABLE = ".github/workflows/";

type LimitInput = Pick<SpecGateInput, "protectedPaths" | "pipelineExclusions" | "protectedFilesPolicy">;

export function limitOn(file: string, input: LimitInput): FileLimit {
  const path = normalize(file).replace(/\\/g, "/");
  if (path.startsWith(NEVER_WRITABLE)) return { kind: "cannot", why: "no token the factory holds may write .github/workflows/; GitHub refuses it" };
  if ((input.pipelineExclusions ?? []).some((e) => path.startsWith(e))) return { kind: "free" };
  if (!input.protectedPaths.some((p) => minimatch(path, p, { dot: true }))) return { kind: "free" };
  const policy = input.protectedFilesPolicy ?? "request-review";
  if (policy === "blocked") return { kind: "cannot", why: "this repository's policy blocks pull requests that change protected files" };
  if (policy === "fallback-to-issue") return { kind: "cannot", why: "this repository's policy turns a change to a protected file into an issue, not a pull request" };
  return policy === "allowed" ? { kind: "free" } : { kind: "review" };
}

/** The planned files a person must review, in the order the plan lists them. */
export function reviewFiles(files: readonly string[] | undefined, input: LimitInput): readonly string[] {
  return (files ?? []).filter((f) => limitOn(f, input).kind === "review");
}

export interface Conflict {
  readonly file: string;
  readonly rule: string;
  readonly limit: string;
  readonly instead: string;
}

const CONFLICT_FIELDS = ["file", "rule", "limit", "instead"] as const;

/** The conflicts a spec raises, and what is wrong with how it wrote them. */
export function readConflicts(raw: unknown): { readonly conflicts: readonly Conflict[]; readonly problems: readonly string[] } {
  if (raw === undefined) return { conflicts: [], problems: [] };
  if (!Array.isArray(raw)) return { conflicts: [], problems: ["conflicts must be a list"] };
  const conflicts: Conflict[] = [];
  const problems: string[] = [];
  raw.forEach((c: unknown, i) => {
    const o = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
    const missing = CONFLICT_FIELDS.filter((k) => typeof o[k] !== "string" || (o[k]).trim() === "");
    if (missing.length > 0) {
      problems.push(`conflict ${i + 1} has no ${missing.join(", ")}: each names the file, the repository rule that requires it (file and heading), what stops the factory, and what the plan does instead`);
      return;
    }
    conflicts.push({ file: (o["file"] as string).trim(), rule: (o["rule"] as string).trim(), limit: (o["limit"] as string).trim(), instead: (o["instead"] as string).trim() });
  });
  return { conflicts, problems };
}

/** The plan is read by the roles that build and check it: short, so it is read whole. */
export const PLAN_MAX_SENTENCES = 3;
export const PLAN_MAX_CHARS = 400;

export function sentencesIn(text: string): number {
  return text
    .trim()
    .split(/(?:(?<=[.!?])\s+(?=[A-Z"'`(\d])|\n\s*\n)/)
    .filter((x) => x.trim() !== "").length;
}

/**
 * Promises the spec writes are held to the length the conversation holds its own to: one outcome each.
 * The limit is on writing one. The stored work item accepts what an earlier release wrote, at any length it allowed.
 */
export function writtenPromiseProblems(promises: unknown): readonly string[] {
  if (!Array.isArray(promises)) return [];
  return promiseProblems(promises.filter((p): p is string => typeof p === "string")).map(
    (p) => `${p} Write one promise per outcome, in at most ${PROMISE_MAX_CHARS} characters`,
  );
}

export function planProblems(plan: unknown): readonly string[] {
  if (typeof plan !== "string") return [];
  const n = sentencesIn(plan);
  if (n <= PLAN_MAX_SENTENCES && plan.length <= PLAN_MAX_CHARS) return [];
  return [
    `the plan is ${n} sentences and ${plan.length} characters; it is at most ${PLAN_MAX_SENTENCES} sentences and ${PLAN_MAX_CHARS} characters: what changes, before and after. Put the reasons in research and the places in files`,
  ];
}
