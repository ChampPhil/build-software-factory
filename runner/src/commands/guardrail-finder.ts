import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dispatchRun } from "./dispatch-run.js";
import { fingerprint, sourceKind } from "./intake.js";
import { workItemId } from "../lib/ids.js";
import type { GitHub } from "../lib/github.js";
import { FactoryStore, LEDGER, json, workItemPath } from "../lib/store.js";
import { GUARDRAIL_KINDS, loadGuardrails, type GuardrailKind } from "../lib/guardrails.js";

/**
 * The guardrail finder: after the picture of the repo is rebuilt, it asks
 * which parts of the product, which invariants and which patterns have no
 * guardrail, and proposes some.
 *
 * Its answers are filed as ONE hardening request per run, holding every
 * proposal, so one role builds and proves them and one finder run costs one
 * hardening run at most. The finder never writes a guardrail itself.
 * Hardening already caps a day's corrections at one request, but the
 * review's own requests have no such cap, so the finder keeps its own: it
 * files nothing while an earlier one of its requests is still open.
 */

/** What marks a hardening request as the finder's, in the ledger. */
export const FINDER_TAG = "guardrail-finder";

/** The most proposals one run may file, so the one hardening run it causes stays a size one run can finish. */
export const MAX_PROPOSALS = 8;

export interface FinderProposal {
  readonly kind: GuardrailKind;
  readonly title: string;
  readonly rule: string;
  readonly why: string;
  /** Where it applies: paths for static, formal and prose; parts of the product for runtime. */
  readonly scope?: readonly string[];
}

/** What is wrong with the finder's proposals file, in plain words. Empty means `file` can read every proposal. */
export function proposalProblems(doc: unknown): readonly string[] {
  const list = Array.isArray(doc) ? doc : (doc as { proposals?: unknown } | null)?.proposals;
  if (!Array.isArray(list)) return ['it must be { "proposals": [ ... ] }, one entry per guardrail you propose'];
  const out: string[] = [];
  if (list.length > MAX_PROPOSALS) out.push(`it has ${list.length} proposals and one run may file ${MAX_PROPOSALS}; keep the ones that matter most`);
  list.forEach((p, i) => {
    const n = `proposal ${i + 1}`;
    if (p === null || typeof p !== "object" || Array.isArray(p)) {
      out.push(`${n} is not an object`);
      return;
    }
    const o = p as Record<string, unknown>;
    if (!(GUARDRAIL_KINDS as readonly unknown[]).includes(o["kind"])) out.push(`${n}: "kind" must be one of ${GUARDRAIL_KINDS.join(", ")}`);
    for (const k of ["title", "rule", "why"] as const) {
      if (typeof o[k] !== "string" || o[k].trim() === "") out.push(`${n}: "${k}" must be plain words`);
    }
    if (o["scope"] !== undefined && (!Array.isArray(o["scope"]) || !o["scope"].every((s) => typeof s === "string" && s !== ""))) out.push(`${n}: "scope" must be a list of paths or parts of the product`);
  });
  return out;
}

const git = (root: string, args: string[]): string | null => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 }).trim();
  } catch {
    return null;
  }
};

/** How many recent changes the finder is shown. */
const RECENT_CHANGES = 60;

/**
 * What the finder reads beside the picture: the guardrail list as it stands
 * and what merged lately. The picture itself comes from `bsf picture show`.
 */
export function collect(o: { readonly root: string; readonly out: string }): { readonly guardrails: number; readonly changes: number } {
  mkdirSync(o.out, { recursive: true });
  const list = loadGuardrails(o.root);
  const summary = list.guardrails.map((g) => ({ id: g.id, kind: g.kind, status: g.status, title: g.title, rule: g.rule, scope: g.scope ?? [], covers: g.covers ?? [] }));
  writeFileSync(join(o.out, "guardrails.json"), json({ guardrails: summary }));
  const log = git(o.root, ["log", "--no-merges", `-n${RECENT_CHANGES}`, "--format=%h %ad %s", "--date=short", "--name-only"]);
  writeFileSync(join(o.out, "recent-changes.txt"), `${log ?? "The history of this repository could not be read; read the code instead."}\n`);
  return { guardrails: summary.length, changes: log === null ? 0 : log.split("\n").filter((l) => /^[0-9a-f]{7,} /.test(l)).length };
}

/** The request text: every proposal, then what hardening is asked to do with them. */
export function requestBody(proposals: readonly FinderProposal[]): string {
  const lines = [
    `The guardrail finder looked at the rebuilt picture of this repository and found ${proposals.length} thing${proposals.length === 1 ? "" : "s"} that no guardrail covers yet.`,
    "",
  ];
  proposals.forEach((p, i) => {
    lines.push(`### ${i + 1}. ${p.title} (${p.kind})`, "", p.rule, "", `Why: ${p.why}`);
    if (p.scope !== undefined && p.scope.length > 0) lines.push(`Where: ${p.scope.join(", ")}`);
    lines.push("");
  });
  lines.push(
    "Build every proposal that holds up, as the kind of guardrail that holds best (the finder's kind is a hint), in `.factory/guardrails/guardrails.yaml` with `origin: guardrail_finder`.",
    "Prove each one, and fix or record in `baselines.json` what already breaks it. Leave out a proposal that does not hold up, and say why in the report.",
  );
  return lines.join("\n");
}

export interface FinderFiled {
  readonly filed: string | null;
  readonly why: string;
}

/**
 * Turn the finder's proposals into ONE hardening request. Files nothing when
 * there are no proposals, or while an earlier finder request is still open.
 */
export async function fileFinderItem(o: {
  readonly gh: GitHub;
  readonly now: string;
  readonly from: string;
  readonly plan?: boolean;
}): Promise<FinderFiled> {
  if (!existsSync(o.from)) return { filed: null, why: "the finder found nothing to propose" };
  const doc = JSON.parse(readFileSync(o.from, "utf8")) as unknown;
  const problems = proposalProblems(doc);
  if (problems.length > 0) throw new Error(`the finder's proposals cannot be read: ${problems.join("; ")}`);
  const proposals = ((Array.isArray(doc) ? doc : (doc as { proposals: unknown[] }).proposals) as FinderProposal[]).slice(0, MAX_PROPOSALS);
  if (proposals.length === 0) return { filed: null, why: "the finder found nothing to propose" };

  const store = new FactoryStore(o.gh);
  const ledger = await store.ledger(o.now);
  if (ledger.open.some((i) => (i.fixes ?? []).includes(FINDER_TAG))) return { filed: null, why: "an earlier request from the finder is still open" };

  const id = workItemId(Date.parse(o.now) || Date.now());
  const item = {
    schema: "work-item/1" as const,
    id,
    created_at: o.now,
    source: { kind: sourceKind("review_routed"), ref: null, actor: "factory", via: null },
    trigger_class: "self" as const,
    pipeline: "hardening" as const,
    title: `Add ${proposals.length} guardrail${proposals.length === 1 ? "" : "s"} for parts nothing covers yet`,
    body: requestBody(proposals),
    priority: "normal" as const,
    fingerprint: fingerprint({ title: FINDER_TAG, body: o.now.slice(0, 10) }),
    status: "queued" as const,
    runs: [],
    pr: null,
    parent: null,
    related: [],
    spec: null,
  };
  await store.put(
    [
      { path: workItemPath(id), content: json(item) },
      {
        path: LEDGER,
        content: json({
          ...ledger,
          updated_at: o.now,
          open: [...ledger.open, { work_item: id, pipeline: "hardening", status: "queued", fingerprint: item.fingerprint, priority: "normal", created_at: o.now, fixes: [FINDER_TAG] }],
        }),
      },
    ],
    `guardrail finder: ${proposals.length} proposal(s) filed as one hardening request`,
  );
  if (o.plan !== true) await dispatchRun({ gh: o.gh, workItem: id });
  return { filed: id, why: `${proposals.length} proposal(s) filed as one request` };
}
