import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { minimatch } from "minimatch";
import YAML from "yaml";
import type {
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
import { runShellCommand } from "../sandbox/supervisor.js";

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

export async function runStaticGuardrails(
  repoDir: string,
  changedFiles: readonly string[],
  list: GuardrailList,
  env?: Readonly<Record<string, string>>,
  secrets?: readonly string[],
): Promise<{ readonly ok: boolean; readonly ran: number; readonly failures: readonly GuardrailRunFailure[] }> {
  const matched = matchingGuardrails<StaticGuardrail>(list.guardrails, "static", changedFiles);
  const failures: GuardrailRunFailure[] = [];
  for (const g of matched) {
    const res = await runShellCommand(g.command, { cwd: repoDir, env: env ?? {}, secrets: secrets ?? [], timeoutMs: 300_000 });
    if (res.code !== 0) failures.push({ id: g.id, title: g.title, detail: (res.stderr || res.stdout).trim().slice(0, 2000) });
  }
  return { ok: failures.length === 0, ran: matched.length, failures };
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
