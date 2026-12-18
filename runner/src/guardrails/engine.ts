import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { minimatch } from "minimatch";
import YAML from "yaml";
import type {
  BaselineRule,
  BaselinesFile,
  FormalGuardrail,
  GuardrailEntry,
  GuardrailList,
  Pipeline,
  PolicyConfig,
  ProseGuardrail,
  RuntimeGuardrail,
  StaticGuardrail,
} from "@bsf/shared";
import { assertValid } from "../lib/schema.js";
import type { BaselineChange } from "./baseline.js";
import { runShellCommand } from "../sandbox/supervisor.js";
import {
  BASELINES_PATH, activeBaseline, emptyBaselines, judgeCounts, loadBaselines, parseCountOutput, recordedRule, writeBaselines,
  type FileCounts,
} from "./baseline.js";

export function loadGuardrails(repoDir: string): GuardrailList {
  const file = join(repoDir, ".factory", "guardrails", "guardrails.yaml");
  if (!existsSync(file)) return { schema: "guardrails/2", guardrails: [] };
  return assertValid<GuardrailList>("guardrails", YAML.parse(readFileSync(file, "utf8")));
}

export function matchingGuardrails<T extends GuardrailEntry>(
  list: readonly GuardrailEntry[],
  kind: T["kind"],
  changedFiles: readonly string[],
): readonly T[] {
  const norm = changedFiles.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""));
  return list.filter((g): g is T => {
    if (g.kind !== kind || g.status !== "active") return false;
    if (norm.length === 0) return true;
    return norm.some((file) => g.paths.some((pat) => minimatch(file, pat, { dot: true })));
  });
}

export interface GuardrailRunFailure {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

type GateEnv = {
  readonly env?: Readonly<Record<string, string>>;
  readonly secrets?: readonly string[];
};

/**
 * Runs a rule's count command. Exit 0 (nothing found) and 1 (violations found) are normal. Anything else means
 * the counter itself broke, which must never read as "no violations".
 */
async function countFor(
  g: StaticGuardrail,
  repoDir: string,
  ctx: GateEnv,
): Promise<{ readonly counts: FileCounts; readonly lines: readonly string[] } | { readonly broke: string }> {
  const res = await runShellCommand(g.count_command!, { cwd: repoDir, env: ctx.env ?? {}, secrets: ctx.secrets ?? [], timeoutMs: 300_000 });
  if (res.code !== 0 && res.code !== 1) {
    return { broke: `The command that counts old violations did not run properly (exit ${res.code}): ${(res.stderr || res.stdout).trim().slice(0, 600)}` };
  }
  return { counts: parseCountOutput(res.stdout, repoDir), lines: res.stdout.split(/\r?\n/).filter((l) => l.trim() !== "") };
}

export async function runStaticGuardrails(
  repoDir: string,
  changedFiles: readonly string[],
  list: GuardrailList,
  env?: Readonly<Record<string, string>>,
  secrets?: readonly string[],
): Promise<{ readonly ok: boolean; readonly ran: number; readonly failures: readonly GuardrailRunFailure[]; readonly lowerable: readonly string[] }> {
  const matched = matchingGuardrails<StaticGuardrail>(list.guardrails, "static", changedFiles);
  const failures: GuardrailRunFailure[] = [];
  const lowerable: string[] = [];
  const ctx: GateEnv = { ...(env ? { env } : {}), ...(secrets ? { secrets } : {}) };
  let baselines: BaselinesFile = emptyBaselines();
  try {
    baselines = loadBaselines(repoDir);
  } catch (err) {
    failures.push({ id: "baselines", title: "Old cases file", detail: err instanceof Error ? err.message : String(err) });
  }
  for (const g of matched) {
    const old = g.count_command !== undefined ? activeBaseline(baselines, g.id) : undefined;
    if (old !== undefined) {
      // A rule with old violations on record: it may keep them, but never add to them.
      const got = await countFor(g, repoDir, ctx);
      if ("broke" in got) { failures.push({ id: g.id, title: g.title, detail: got.broke }); continue; }
      const verdict = judgeCounts(old, got.counts);
      if (!verdict.ok) {
        const where = verdict.rose.slice(0, 10).map((r) => `${r.file}: ${r.now} now, ${r.allowed} allowed`).join("\n");
        const shown = got.lines.filter((l) => verdict.rose.some((r) => r.file === "(all files)" || normalizeCountedFile(l, repoDir) === r.file)).slice(0, 20).join("\n");
        failures.push({
          id: g.id,
          title: g.title,
          detail: `More violations than are allowed. The old ones may stay, but no new ones may be added.\n${where}${shown ? `\n${shown}` : ""}`,
        });
      } else if (verdict.canLower) lowerable.push(g.id);
      continue;
    }
    const res = await runShellCommand(g.command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs: 300_000 });
    if (res.code !== 0) failures.push({ id: g.id, title: g.title, detail: (res.stderr || res.stdout).trim().slice(0, 2000) });
  }
  return { ok: failures.length === 0, ran: matched.length, failures, lowerable };
}

function normalizeCountedFile(line: string, repoDir: string): string | null {
  const only = parseCountOutput(line, repoDir);
  return Object.keys(only)[0] ?? null;
}

/**
 * Lowers the recorded old violations to what is left today, for every rule that dropped. A rule that reaches zero is
 * removed, so it becomes strict. Never raises anything. Returns the rules it lowered. Rules that cannot be counted, or
 * that are over their allowance, are left alone for the gate to report.
 */
export async function ratchetBaselines(
  repoDir: string,
  list: GuardrailList,
  env?: Readonly<Record<string, string>>,
  secrets?: readonly string[],
): Promise<readonly string[]> {
  let baselines: BaselinesFile;
  try { baselines = loadBaselines(repoDir); } catch { return []; }
  const ctx: GateEnv = { ...(env ? { env } : {}), ...(secrets ? { secrets } : {}) };
  const rules: Record<string, BaselineRule> = { ...baselines.rules };
  const lowered: string[] = [];
  for (const g of list.guardrails) {
    if (g.kind !== "static" || g.status !== "active" || g.count_command === undefined) continue;
    const old = activeBaseline(baselines, g.id);
    if (old === undefined) continue;
    const got = await countFor(g, repoDir, ctx);
    if ("broke" in got) continue;
    const verdict = judgeCounts(old, got.counts);
    if (!verdict.ok || !verdict.canLower) continue;
    if (verdict.lowered === null) delete rules[g.id]; else rules[g.id] = verdict.lowered;
    lowered.push(g.id);
  }
  if (lowered.length > 0) writeBaselines(repoDir, { schema: "baselines/1", rules });
  return lowered;
}

/**
 * Counts a rule's violations now and records them as the allowance. This is the way old violations are
 * written down when a rule is added, so it may raise; the file is protected from every other path.
 * With `lowerOnly` it never raises. A rule with nothing found is removed (it is strict).
 */
export async function recordBaseline(
  repoDir: string,
  list: GuardrailList,
  ruleIds: readonly string[],
  opts: { readonly lowerOnly?: boolean; readonly now?: Date; readonly env?: Readonly<Record<string, string>>; readonly secrets?: readonly string[] } = {},
): Promise<readonly { readonly id: string; readonly count: number; readonly files: number }[]> {
  const baselines = loadBaselines(repoDir);
  const ctx: GateEnv = { ...(opts.env ? { env: opts.env } : {}), ...(opts.secrets ? { secrets: opts.secrets } : {}) };
  const rules: Record<string, BaselineRule> = { ...baselines.rules };
  const done: { id: string; count: number; files: number }[] = [];
  for (const id of ruleIds) {
    const g = list.guardrails.find((e) => e.id === id);
    if (g === undefined) throw new Error(`There is no guardrail called "${id}".`);
    if (g.kind !== "static" || g.count_command === undefined) {
      throw new Error(`"${id}" cannot have old cases recorded. Only a static rule with a count_command can.`);
    }
    const got = await countFor(g, repoDir, ctx);
    if ("broke" in got) throw new Error(got.broke);
    const prev = activeBaseline(baselines, id);
    if (opts.lowerOnly === true) {
      if (prev === undefined) continue;
      const verdict = judgeCounts(prev, got.counts);
      if (!verdict.ok) throw new Error(`"${id}" has more violations than are allowed, so it is not lowered.`);
      if (verdict.lowered === null) delete rules[id]; else rules[id] = verdict.lowered;
      done.push({ id, count: verdict.lowered?.count ?? 0, files: Object.keys(verdict.lowered?.by_file ?? {}).length });
      continue;
    }
    const rec = recordedRule(got.counts, prev, opts.now ?? new Date());
    if (rec === null) delete rules[id]; else rules[id] = rec;
    done.push({ id, count: rec?.count ?? 0, files: Object.keys(rec?.by_file ?? {}).length });
  }
  writeBaselines(repoDir, { schema: "baselines/1", rules });
  return done;
}

export async function runFormalGuardrails(
  repoDir: string,
  changedFiles: readonly string[],
  list: GuardrailList,
  env?: Readonly<Record<string, string>>,
  secrets?: readonly string[],
): Promise<{ readonly ok: boolean; readonly ran: number; readonly failures: readonly GuardrailRunFailure[] }> {
  const matched = matchingGuardrails<FormalGuardrail>(list.guardrails, "formal", changedFiles);
  const failures: GuardrailRunFailure[] = [];
  for (const g of matched) {
    const timeoutMs = (g.time_limit_s ?? 300) * 1000;
    const res = await runShellCommand(g.command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs });
    if (res.code !== 0) {
      failures.push({ id: g.id, title: g.title, detail: `Formal check failed:\n${(res.stderr || res.stdout).trim().slice(0, 2000)}` });
      continue;
    }
    const seeded = await runShellCommand(g.seeded_violation_command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs });
    if (seeded.code === 0) {
      failures.push({ id: g.id, title: g.title, detail: "Seeded violation check exited 0 (formal check did not catch seeded bug)." });
    }
  }
  return { ok: failures.length === 0, ran: matched.length, failures };
}

export function matchingRuntimeGuardrails(changedFiles: readonly string[], list: GuardrailList): readonly RuntimeGuardrail[] {
  return matchingGuardrails<RuntimeGuardrail>(list.guardrails, "runtime", changedFiles);
}

import { hasHarnessAuth, runOneShotText, type ResolvedHarness } from "../harness/index.js";

export async function runProseGuardrails(opts: {
  readonly repoDir: string;
  readonly changedFiles: readonly string[];
  readonly list: GuardrailList;
  readonly apiKey?: string;
  readonly harness?: ResolvedHarness;
  readonly model: string;
  readonly fetchImpl?: typeof fetch;
}): Promise<{ readonly ok: boolean; readonly ran: number; readonly failures: readonly GuardrailRunFailure[] }> {
  const matched = matchingGuardrails<ProseGuardrail>(opts.list.guardrails, "prose", opts.changedFiles);
  if (matched.length === 0 || opts.changedFiles.length === 0) return { ok: true, ran: 0, failures: [] };
  const fileSnippets: string[] = [];
  const MAX_TOTAL_BYTES = 64_000;
  const MAX_FILE_CHARS = 4_000;
  let totalBytes = 0;
  let truncatedCount = 0;
  for (const rel of opts.changedFiles.slice(0, 30)) {
    const full = join(opts.repoDir, rel);
    if (!existsSync(full)) continue;
    try {
      const content = readFileSync(full, "utf8").slice(0, MAX_FILE_CHARS);
      const snippet = `### ${rel}\n\`\`\`\n${content}\n\`\`\``;
      const snippetBytes = Buffer.byteLength(snippet, "utf8");
      if (totalBytes + snippetBytes > MAX_TOTAL_BYTES && fileSnippets.length > 0) {
        truncatedCount++;
        continue;
      }
      fileSnippets.push(snippet);
      totalBytes += snippetBytes;
    } catch { /* binary */ }
  }
  if (fileSnippets.length === 0) return { ok: true, ran: 0, failures: [] };
  if (truncatedCount > 0) {
    fileSnippets.push(`\n_(${truncatedCount} additional changed file(s) omitted to stay within prompt budget.)_`);
  }

  const rulesText = matched.map((g) => `- **${g.id}** (${g.title}, paths: ${g.paths.join(", ")}): ${g.rule}`).join("\n");
  const prompt = [
    "Check changed files against repository prose rules.",
    "Report ONLY clear, concrete violations as JSON: {\"violations\":[{\"id\":\"...\",\"file\":\"...\",\"detail\":\"...\"}]}.",
    "", "## Rules", rulesText, "", "## Changed Files", ...fileSnippets,
  ].join("\n");

  const ask = async (): Promise<string> => {
    if (opts.harness && hasHarnessAuth(opts.harness)) {
      return runOneShotText(opts.harness, {
        systemPrompt: "You check changed files against repository prose rules and output JSON only.",
        userPrompt: prompt,
        model: opts.model,
        maxTokens: 2048,
        cwd: opts.repoDir,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      });
    }
    const res = await (opts.fetchImpl ?? fetch)("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": opts.apiKey ?? "", "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: opts.model, max_tokens: 2048, messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) throw new Error(`Prose gate API call failed with HTTP ${res.status}`);
    const body = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
    return (body.content ?? []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("\n");
  };

  // One retry covers a model that answers in chat once. An answer that still cannot be read is never a pass.
  let parsed: ReturnType<typeof extractProseViolationsJson> = null;
  let problem = "The reviewer did not give a readable answer.";
  for (let tries = 0; tries < 2 && !parsed; tries++) {
    try {
      parsed = extractProseViolationsJson(await ask());
    } catch (err) {
      problem = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    }
  }
  if (!parsed) {
    return {
      ok: false,
      ran: matched.length,
      failures: [{ id: "prose-error", title: "Prose guardrail check error", detail: `Prose review could not complete: ${problem}` }],
    };
  }
  const failures: GuardrailRunFailure[] = (parsed.violations ?? []).map((v) => {
    const rule = matched.find((m) => m.id === v.id);
    return { id: v.id ?? "prose", title: rule?.title ?? v.id ?? "Prose rule", detail: `${v.file ? `${v.file}: ` : ""}${v.detail ?? "Violation detected."}` };
  });
  return { ok: failures.length === 0, ran: matched.length, failures };
}

function extractProseViolationsJson(text: string): { violations?: Array<{ id?: string; file?: string; detail?: string }> } | null {
  const tryParse = (raw: string): { violations?: Array<{ id?: string; file?: string; detail?: string }> } | null => {
    try {
      const obj = JSON.parse(raw) as unknown;
      if (obj !== null && typeof obj === "object" && !Array.isArray(obj) && Array.isArray((obj as Record<string, unknown>)["violations"])) {
        return obj;
      }
    } catch { /* ignore */ }
    return null;
  };

  const fenced = /```json\s*([\s\S]*?)```/i.exec(text);
  if (fenced?.[1]) {
    const p = tryParse(fenced[1].trim());
    if (p) return p;
  }
  const direct = tryParse(text.trim());
  if (direct) return direct;

  // Scan balanced brace spans so stray {braces} in prose never crash JSON.parse
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j]!;
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === "\\") { esc = true; continue; }
        if (ch === "\"") inStr = false;
        continue;
      }
      if (ch === "\"") { inStr = true; continue; }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          const p = tryParse(text.slice(i, j + 1));
          if (p) return p;
          break;
        }
      }
    }
  }
  return null;
}

export function renderGuardrailsMarkdown(list: GuardrailList): string {
  const active = list.guardrails.filter((g) => g.status === "active");
  const lines: string[] = [
    "# Repository Guardrails",
    "",
    "This file is automatically synced from `.factory/guardrails/guardrails.yaml`.",
    "Run `./.factory/bin/bsf check-local` before pushing to verify static and formal rules locally.",
    "",
  ];
  if (active.length === 0) {
    lines.push("No active guardrails are configured yet.", "");
    return lines.join("\n");
  }
  const sections: readonly (readonly [GuardrailEntry["kind"], string])[] = [
    ["static", "Static Checks (Automated)"],
    ["formal", "Formal Checks (Automated)"],
    ["runtime", "Runtime Checks (Verified on Running Artifact)"],
    ["prose", "Engineering Practices (Prose Rules)"],
  ];
  for (const [kind, heading] of sections) {
    const items = active.filter((g) => g.kind === kind);
    if (items.length === 0) continue;
    lines.push(`## ${heading}`, "");
    for (const g of items) {
      lines.push(`### ${g.title} (\`${g.id}\`)`);
      lines.push(`- **Paths:** ${g.paths.map((p) => `\`${p}\``).join(", ")}`);
      lines.push(`- **Why:** ${g.why}`);
      if (g.kind === "static") lines.push(`- **Command:** \`${g.command}\``);
      if (g.kind === "formal") lines.push(`- **Command:** \`${g.command}\``);
      if (g.kind === "runtime") lines.push(`- **Check:** ${g.check}`);
      if (g.kind === "prose") lines.push(`- **Rule:** ${g.rule}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function writeGuardrailsWithCopy(repoDir: string, list: GuardrailList): void {
  assertValid("guardrails", list);
  const dir = join(repoDir, ".factory", "guardrails");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "guardrails.yaml"), YAML.stringify(list), "utf8");
  writeFileSync(join(dir, "GUARDRAILS.md"), renderGuardrailsMarkdown(list), "utf8");
}

export function checkDiffPolicy(
  changedFiles: readonly string[],
  pipeline: Pipeline,
  policy: PolicyConfig,
  /** How each changed baselines file moved what is allowed. A baselines file not listed here counts as raising. */
  baselineMoves?: ReadonlyMap<string, BaselineChange>,
): { readonly ok: boolean; readonly violations: readonly string[] } {
  const allowed = new Set(policy.pipelines[pipeline].may_change);
  const violations: string[] = [];
  for (const raw of changedFiles) {
    const file = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    const isProtected = policy.paths.protected.some((p) => minimatch(file, p, { dot: true }));
    const isDefinition = policy.paths.definition.some((p) => minimatch(file, p, { dot: true }));
    const isGuardrail = policy.paths.guardrails.some((p) => minimatch(file, p, { dot: true }));
    if (isDefinition) {
      if (!allowed.has("definition")) violations.push(`${file} is a factory definition file and cannot be changed by ${pipeline}.`);
      continue;
    }
    if (isGuardrail && file === BASELINES_PATH) {
      // Old violations may only go down. Lowering is open to all work. Adding a rule's old violations needs the
      // hardening path, and raising what is allowed needs the full definition path.
      const move = baselineMoves?.get(file) ?? "raising";
      if (move === "lowering") continue;
      if (move === "adding" ? !allowed.has("guardrails") && !allowed.has("guardrails:tighten") : !allowed.has("guardrails")) {
        violations.push(`${file} lists the old violations a rule may keep. ${pipeline} may only lower it${move === "raising" ? ", and this change raises it" : ""}.`);
      }
      continue;
    }
    if (isGuardrail) {
      if (!allowed.has("guardrails") && !allowed.has("guardrails:tighten")) violations.push(`${file} is a guardrail file and cannot be changed by ${pipeline}.`);
      continue;
    }
    if (isProtected) violations.push(`${file} is a protected path and requires a trusted human to edit directly.`);
  }
  return { ok: violations.length === 0, violations };
}

function looksLikeSecretValue(s: string): boolean {
  if (s.length >= 12) return true;
  if (s.length < 8) return false;
  let classes = 0;
  if (/[a-z]/.test(s)) classes++;
  if (/[A-Z]/.test(s)) classes++;
  if (/[0-9]/.test(s)) classes++;
  if (/[^a-zA-Z0-9]/.test(s)) classes++;
  return classes >= 2;
}

export function scanDiffForSecrets(diffText: string, secrets: readonly string[]): readonly string[] {
  const hits: string[] = [];
  for (const s of secrets) if (looksLikeSecretValue(s) && diffText.includes(s)) hits.push("A secret value from the host environment appeared in the git diff.");
  const patterns: readonly (readonly [RegExp, string])[] = [
    [/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, "Private key block found in diff."],
    [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/, "Anthropic API key found in diff."],
    [/\bsk-proj-[A-Za-z0-9_-]{20,}\b/, "OpenAI API key found in diff."],
    [/\bAIza[0-9A-Za-z_-]{35}\b/, "Google API key found in diff."],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "Slack token found in diff."],
    [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key ID found in diff."],
    [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "GitHub token found in diff."],
  ];
  for (const [pat, msg] of patterns) if (pat.test(diffText)) hits.push(msg);
  return [...new Set(hits)];
}

export function writeTextFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}
