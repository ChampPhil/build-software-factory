import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  GUARDRAILS_MD_PATH, GUARDRAILS_PATH, listFromText, loadGuardrails, renderGuardrailsMd, renderGuardrailsYaml, writeGuardrailsWithCopy,
  type Guardrail, type GuardrailList,
} from "../lib/guardrails.js";
import { validate } from "../lib/schema.js";
import type { GitHub } from "../lib/github.js";

/**
 * A person's answer to a proposed guardrail.
 *
 * Accepting turns the proposal on, if it is complete enough to hold the code
 * to (it says where it applies and shows what breaks it and what keeps it).
 * An idea that is not yet complete is built first, by hardening. Rejecting
 * takes the proposal out of the list and remembers the answer, so the same
 * idea mined again is not offered again.
 */

export const REJECTED_PATH = ".factory/guardrails/rejected.txt";

export type Choice = "accept" | "reject";

/** The ids people turned down, one per line: the id, a tab, the day. */
export function parseRejected(text: string | null): ReadonlySet<string> {
  return new Set((text ?? "").split(/\r?\n/).map((l) => l.split("\t")[0]!.trim()).filter((l) => l !== ""));
}

export function loadRejected(root: string): ReadonlySet<string> {
  const path = join(root, REJECTED_PATH);
  return parseRejected(existsSync(path) ? readFileSync(path, "utf8") : null);
}

/** The rejected file with one more answer in it. */
export function withRejection(text: string | null, id: string, day: string): string {
  const kept = (text ?? "").replace(/\s+$/, "");
  return `${kept === "" ? "" : `${kept}\n`}${id}\t${day}\n`;
}

/** Whether a proposal has everything its kind needs to be turned on. */
export function missingForActive(g: Guardrail): string | null {
  const checked = validate("guardrails", { schema: "guardrails/1", guardrails: [{ ...g, status: "active" }] });
  if (checked.ok) return null;
  const missing = checked.errors.filter((e) => e.keyword === "required").map((e) => (e.params as { missingProperty?: string } | undefined)?.missingProperty ?? "").filter((m) => m !== "");
  return missing.length > 0 ? `it still needs: ${[...new Set(missing)].join(", ")}` : checked.errors.slice(0, 2).map((e) => e.message).join("; ");
}

export type Decided =
  | { readonly ok: true; readonly list: GuardrailList; readonly done: "activated" | "removed" }
  | { readonly ok: false; readonly why: string; readonly needsBuild: boolean };

export function decide(list: GuardrailList, id: string, choice: Choice): Decided {
  const g = list.guardrails.find((x) => x.id === id);
  if (g === undefined) return { ok: false, why: `there is no guardrail called ${id}`, needsBuild: false };
  if (g.status !== "proposed") return { ok: false, why: `${id} is already active, so there is nothing waiting to accept or reject`, needsBuild: false };
  if (choice === "reject") return { ok: true, list: { ...list, guardrails: list.guardrails.filter((x) => x.id !== id) }, done: "removed" };
  const gap = missingForActive(g);
  if (gap !== null) return { ok: false, why: `${id} is only an idea so far and cannot be turned on yet (${gap}). It has to be built and tried out first`, needsBuild: true };
  return { ok: true, list: { ...list, guardrails: list.guardrails.map((x) => (x.id === id ? { ...x, status: "active" as const } : x)) }, done: "activated" };
}

/** The request that asks hardening to build a proposal a person accepted. */
export function proposalRequest(g: Guardrail): { title: string; body: string } {
  return {
    title: `Build the accepted guardrail: ${g.title}`.slice(0, 120),
    body: [
      `A person accepted this proposed guardrail: ${g.title}.`,
      `The idea: ${g.rule}`,
      `Why it was proposed: ${g.why}`,
      "",
      `It is in .factory/guardrails/guardrails.yaml as ${g.id}, marked proposed. Build it as the kind that holds best (it started as ${g.kind}), prove it, fix or record what already breaks it, and turn it on in the same change.`,
      `Guardrail: ${g.id}`,
    ].join("\n"),
  };
}

/** `bsf guardrails decide --id I --accept|--reject`, on a checkout. */
export function decideCommand(args: Readonly<Record<string, string | boolean | undefined>>, root: string, now: string): number {
  const id = typeof args["id"] === "string" ? args["id"] : "";
  const choice: Choice | null = args["accept"] === true ? "accept" : args["reject"] === true ? "reject" : null;
  if (id === "" || choice === null) {
    process.stderr.write("usage: bsf guardrails decide --id ID --accept | --reject\n");
    return 1;
  }
  const out = decide(loadGuardrails(root), id, choice);
  if (!out.ok) {
    process.stdout.write(`${out.why}\n`);
    return out.needsBuild ? 2 : 1;
  }
  writeGuardrailsWithCopy(root, out.list);
  if (choice === "reject") {
    const path = join(root, REJECTED_PATH);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, withRejection(existsSync(path) ? readFileSync(path, "utf8") : null, id, now.slice(0, 10)));
  }
  process.stdout.write(choice === "accept" ? `${id} is now active. Prove it with: bsf guardrails prove --id ${id}\n` : `${id} is removed and will not be proposed again\n`);
  return 0;
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

async function put(gh: GitHub, path: string, text: string, branch: string, message: string): Promise<void> {
  let sha: string | undefined;
  try {
    sha = (await gh.get<{ sha?: string }>(`repos/${gh.repo}/contents/${path}?ref=${encodeURIComponent(branch)}`)).sha;
  } catch {
    sha = undefined;
  }
  await gh.send("PUT", `repos/${gh.repo}/contents/${path}`, { message, content: b64(text), branch, ...(sha === undefined ? {} : { sha }) });
}

export type DecisionResult =
  | { readonly kind: "pull"; readonly number: number; readonly url: string }
  | { readonly kind: "build"; readonly guardrail: Guardrail; readonly why: string }
  | { readonly kind: "nothing"; readonly why: string };

/**
 * A dashboard answer, applied on the default branch's list and opened as a
 * change for a person to review. A proposal that is not complete yet comes
 * back as `build`, for hardening to finish.
 */
export async function decideOnGitHub(opts: { readonly gh: GitHub; readonly id: string; readonly choice: Choice; readonly by: string; readonly now: string }): Promise<DecisionResult> {
  const { gh } = opts;
  const base = await gh.defaultBranch();
  const text = await gh.fileAtRef(GUARDRAILS_PATH, base);
  const list = listFromText(text);
  const out = decide(list, opts.id, opts.choice);
  if (!out.ok) {
    const g = list.guardrails.find((x) => x.id === opts.id);
    return out.needsBuild && g !== undefined ? { kind: "build", guardrail: g, why: out.why } : { kind: "nothing", why: out.why };
  }
  const head = (await gh.get<{ object: { sha: string } }>(`repos/${gh.repo}/git/ref/heads/${encodeURIComponent(base)}`)).object.sha;
  const branch = `factory/guardrail-${opts.id}-${randomBytes(3).toString("hex")}`.slice(0, 100);
  await gh.send("POST", `repos/${gh.repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: head });
  const verb = opts.choice === "accept" ? "Turn on" : "Remove the proposal for";
  const g = list.guardrails.find((x) => x.id === opts.id)!;
  await put(gh, GUARDRAILS_PATH, renderGuardrailsYaml(out.list), branch, `${verb} guardrail ${opts.id}`);
  await put(gh, GUARDRAILS_MD_PATH, renderGuardrailsMd(out.list), branch, `Update the plain-words copy of the guardrails`);
  if (opts.choice === "reject") {
    await put(gh, REJECTED_PATH, withRejection(await gh.fileAtRef(REJECTED_PATH, base), opts.id, opts.now.slice(0, 10)), branch, "Remember the answer");
  }
  const pull = await gh.openPull({
    title: `${verb} guardrail: ${g.title}`.slice(0, 120),
    head: branch,
    base,
    body: opts.choice === "accept"
      ? `${opts.by} accepted this proposed guardrail on the dashboard.\n\nIt says: ${g.rule}\n\nMerging this change turns it on. From then on the factory holds the code to it.`
      : `${opts.by} rejected this proposed guardrail on the dashboard.\n\nIt said: ${g.rule}\n\nMerging this change removes it and remembers the answer, so it is not proposed again.`,
  });
  return { kind: "pull", number: pull.number, url: pull.html_url };
}
