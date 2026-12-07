import { existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { minimatch } from "minimatch";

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
}

export interface SpecGateInput {
  readonly spec: SpecLike;
  /** The repo checkout, to confirm a cited file exists. */
  readonly root: string;
  /** Glob patterns no pipeline may change without a trusted human. */
  readonly protectedPaths: readonly string[];
  /** Paths this pipeline is allowed to change despite their protection. */
  readonly pipelineExclusions?: readonly string[];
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

  // A plan that needs a protected path fails the policy check after the
  // build has spent its attempt. Fail it here instead.
  for (const f of input.spec.files ?? []) {
    const excluded = (input.pipelineExclusions ?? []).some((e) => f.startsWith(e));
    if (!excluded && input.protectedPaths.some((p) => minimatch(f, p, { dot: true }))) {
      problems.push(
        `the plan changes ${f}, a protected path this pipeline may not touch. If the repository's own rules require this file, leave it out of files and open the plan with a CONFLICT: paragraph naming it`,
      );
    }
  }
  problems.push(...conflictNoteProblems(input.spec.plan));
  return problems;
}

/**
 * The repository's own rules can require a file the factory may not write. The
 * spec says so in a first paragraph that starts "CONFLICT:" naming the file,
 * so the person and the builder see it before anything else. Whether a
 * conflict exists takes judgement; where one is written, and whether it names
 * anything, does not.
 */
export const CONFLICT_MARK = /^\s*CONFLICT:/;

export function conflictNoteProblems(plan: unknown): readonly string[] {
  if (typeof plan !== "string") return [];
  if (!/(^|\n)[^\S\n]*CONFLICT:/i.test(plan)) return [];
  if (!CONFLICT_MARK.test(plan)) {
    return ["the plan raises a CONFLICT: below its first paragraph, which makes it a footnote: move it to the start of the plan, before anything else"];
  }
  const first = (plan.split(/\n\s*\n/, 1)[0] ?? "").replace(CONFLICT_MARK, "");
  if (!/[\w.-]+\/[\w./-]+|\b[\w-]+\.(?:md|mdc|ya?ml|json|txt|mdx|rst)\b|(^|\s)\.[a-z][\w-]*/i.test(first)) {
    return ["the CONFLICT: paragraph does not name the file the repository's rules require, so the person cannot act on it"];
  }
  return [];
}
