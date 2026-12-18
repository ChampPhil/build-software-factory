import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GateSummary, Pipeline, ProofMedia, RunAttempt, RunMode } from "@bsf/shared";
import { scanDiffForSecrets } from "../guardrails/engine.js";
import { hasHarnessAuth, runOneShotText, type ResolvedHarness } from "../harness/index.js";
import {
  buildDashboardRunUrl,
  buildMediaInlineUrl,
  normalizeDashboardUrl,
  type DiffStatSummary,
} from "./pr-body.js";

export interface PresenterArtifactInput {
  readonly media: ProofMedia;
  readonly textExcerpt?: string;
}

export interface PrPresenterInput {
  readonly repoDir: string;
  readonly repo: string;
  readonly runId: string;
  readonly title: string;
  readonly pipeline: Pipeline;
  readonly mode: RunMode;
  readonly outcome: "passed" | "failed" | "blocked" | "cancelled";
  readonly updatingExistingPr: boolean;
  readonly specMarkdown: string;
  readonly diffStatText: string;
  readonly diffStat?: DiffStatSummary | null;
  readonly diffExcerpt: string;
  readonly gates: GateSummary;
  readonly attempts: readonly RunAttempt[];
  readonly blockedReason?: string | null;
  readonly artifacts: readonly PresenterArtifactInput[];
  readonly mediaCommitSha?: string | null;
  readonly dashboardUrl?: string | null;
  readonly apiKey?: string;
  readonly harness?: ResolvedHarness;
  readonly model: string;
  readonly sandboxSecrets?: Readonly<Record<string, string>> | undefined;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface PresenterGeneratedJsx {
  readonly slug: string;
  readonly title: string;
  readonly filename: string;
  readonly path: string;
  readonly code: string;
}

export interface PrPresenterResult {
  readonly markdown: string;
  readonly suggestedTitle: string | null;
  readonly revisionNote: string | null;
  readonly generatedJsx: readonly PresenterGeneratedJsx[];
  readonly generatedMedia: readonly ProofMedia[];
}

const GENERIC_SCHEDULED_TITLE_RE = /^scheduled\s+(hardening|gardening|codebase|maintenance|guardrail)/i;

export function isGenericScheduledTitle(title: string): boolean {
  return GENERIC_SCHEDULED_TITLE_RE.test(title.trim());
}

export function loadPrPresenterPrompt(repoDir: string): string {
  for (const p of [
    join(repoDir, ".factory", "prompts", "pr-presenter.md"),
    join(repoDir, "templates", "prompts", "pr-presenter.md"),
  ]) {
    if (existsSync(p)) return readFileSync(p, "utf8").trim();
  }
  return [
    "You are the Software Factory PR Presenter.",
    "Write a concise, scannable, visually pleasing GitHub PR body in plain English from the provided XML context.",
    "Choose whatever structure fits the change; never force repo-specific templates or narrate internal retry attempts.",
    "Ground every claim in the provided inputs. Do not repeat the top status banner or bottom Checks/Links footer.",
  ].join("\n");
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function truncate(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n... [truncated]`;
}

export function buildPresenterUserMessage(input: PrPresenterInput): string {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const genericTitle = isGenericScheduledTitle(input.title);

  const lines: string[] = [
    `<run_meta pipeline="${input.pipeline}" mode="${input.mode}" outcome="${input.outcome}" attempts="${input.attempts.length}" updating_existing_pr="${input.updatingExistingPr}" generic_scheduled_title="${genericTitle}">`,
    `Current PR Title: ${escapeXml(input.title)}`,
    ...(input.diffStat
      ? [`Diff Scope: ${input.diffStat.filesChanged} files (+${input.diffStat.insertions} / -${input.diffStat.deletions})`]
      : []),
    "</run_meta>",
    "",
    "<spec>",
    escapeXml(truncate(input.specMarkdown, 4_000)),
    "</spec>",
    "",
    "<diff_summary>",
    escapeXml(truncate(input.diffStatText, 3_000)),
    "",
    escapeXml(truncate(input.diffExcerpt, 10_000)),
    "</diff_summary>",
    "",
    "<gate_results>",
    `static: ${input.gates.static}`,
    `formal: ${input.gates.formal}`,
    `prose: ${input.gates.prose}`,
    `verifier: ${input.gates.verifier}`,
    "</gate_results>",
    "",
    "<builder_notes>",
  ];

  for (const a of input.attempts) {
    lines.push(`[Attempt ${a.attempt}${a.candidate ? ` candidate ${a.candidate}` : ""}] ${escapeXml(truncate(a.builder_report, 1_800))}`);
  }
  lines.push("</builder_notes>", "", "<verifier_observations>");
  for (const a of input.attempts) {
    if (a.verifier_breakdown.trim()) {
      lines.push(`[Attempt ${a.attempt} verdict=${a.verifier_verdict}] ${escapeXml(truncate(a.verifier_breakdown, 1_800))}`);
    }
  }
  lines.push("</verifier_observations>");

  if (input.blockedReason?.trim()) {
    lines.push("", "<owner_blocker>", escapeXml(truncate(input.blockedReason, 2_000)), "</owner_blocker>");
  }

  lines.push("", "<proof_artifacts>");
  if (input.artifacts.length === 0) {
    lines.push("None uploaded.");
  } else {
    for (const item of input.artifacts) {
      const m = item.media;
      const inlineUrl =
        input.mediaCommitSha && (m.kind === "image" || m.kind === "svg")
          ? buildMediaInlineUrl(input.repo, input.mediaCommitSha, m.path)
          : "";
      const dashboardLink = buildDashboardRunUrl(dash, input.runId, m.name);
      lines.push(
        `<artifact name="${escapeXml(m.name)}" kind="${m.kind}" role="${m.role}"${inlineUrl ? ` inline_url="${escapeXml(inlineUrl)}"` : ""} dashboard_url="${escapeXml(dashboardLink)}">`,
      );
      if (item.textExcerpt?.trim()) {
        lines.push(escapeXml(truncate(item.textExcerpt, 1_200)));
      }
      lines.push("</artifact>");
    }
  }
  lines.push("</proof_artifacts>");

  return lines.join("\n");
}

function slugify(label: string, fallbackIndex: number): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || `visual-${fallbackIndex}`;
}

function stripLeadingDuplicateBanner(md: string): string {
  return md.replace(/^\s*>\s*\[!(?:TIP|WARNING|CAUTION|IMPORTANT|NOTE)\][\s\S]*?(?:\r?\n\r?\n|$)/i, "").trim();
}

export function parsePresenterResponse(
  rawText: string,
  opts: {
    readonly runId: string;
    readonly dashboardUrl: string;
    readonly allowTitleOverride: boolean;
    readonly updatingExistingPr: boolean;
    readonly sandboxSecrets?: Readonly<Record<string, string>> | undefined;
  },
): PrPresenterResult | null {
  let text = rawText.trim();
  if (!text) return null;

  let suggestedTitle: string | null = null;
  let revisionNote: string | null = null;

  const metaMatch = /<pr_meta>\s*([\s\S]*?)\s*<\/pr_meta>/i.exec(text);
  if (metaMatch) {
    text = `${text.slice(0, metaMatch.index)}${text.slice(metaMatch.index + metaMatch[0].length)}`.trim();
    try {
      const parsed = JSON.parse(metaMatch[1] ?? "{}") as {
        suggested_title?: unknown;
        revision_note?: unknown;
      };
      if (opts.allowTitleOverride && typeof parsed.suggested_title === "string") {
        const cleanTitle = parsed.suggested_title.trim().replace(/\s+/g, " ").slice(0, 80);
        if (cleanTitle.length >= 6) suggestedTitle = cleanTitle;
      }
      if (opts.updatingExistingPr && typeof parsed.revision_note === "string") {
        const cleanNote = parsed.revision_note.trim();
        if (cleanNote.length > 0) revisionNote = cleanNote;
      }
    } catch {
      // Ignore malformed optional metadata; keep the markdown body.
    }
  }

  const generatedJsx: PresenterGeneratedJsx[] = [];
  const generatedMedia: ProofMedia[] = [];
  const jsxFenceRe = /```(?:jsx-artifact|tsx-artifact)([^\r\n]*)\r?\n([\s\S]*?)```/g;
  let idx = 0;

  const knownSecretValues = Object.values(opts.sandboxSecrets ?? {});
  text = text.replace(jsxFenceRe, (_match, rawAttrs: string, rawCode: string) => {
    idx += 1;
    const code = rawCode.trim();
    if (!code) return "";
    const secretHits = scanDiffForSecrets(code, knownSecretValues);
    if (secretHits.length > 0) return "";

    const titleMatch = /title\s*=\s*"([^"]+)"/i.exec(rawAttrs ?? "");
    const title = titleMatch?.[1]?.trim() || `Interactive Visualization ${idx}`;
    const slug = slugify(title, idx);
    const filename = `presenter-${slug}.jsx`;
    const path = `runs/${opts.runId}/media/${filename}`;
    generatedJsx.push({ slug, title, filename, path, code });
    generatedMedia.push({ name: filename, kind: "jsx", path, role: "presenter", caption: title, size: Buffer.byteLength(code) });

    const url = buildDashboardRunUrl(opts.dashboardUrl, opts.runId, filename);
    return `> **Interactive Visualization:** [${title} — Open in Dashboard →](${url})`;
  });

  text = stripLeadingDuplicateBanner(text);
  if (!text) return null;

  const mdSecrets = scanDiffForSecrets(text, knownSecretValues);
  if (mdSecrets.length > 0) return null;
  if (revisionNote && scanDiffForSecrets(revisionNote, knownSecretValues).length > 0) {
    revisionNote = null;
  }

  return {
    markdown: text,
    suggestedTitle,
    revisionNote,
    generatedJsx,
    generatedMedia,
  };
}

export async function runPrPresenter(input: PrPresenterInput): Promise<PrPresenterResult | null> {
  const useHarness = Boolean(input.harness && hasHarnessAuth(input.harness));
  const rawApiKey = input.apiKey?.trim() ?? "";
  if (!useHarness && !rawApiKey) return null;

  const systemPrompt = loadPrPresenterPrompt(input.repoDir);
  const userMessage = buildPresenterUserMessage(input);

  try {
    let rawText = "";
    if (useHarness && input.harness) {
      rawText = await runOneShotText(input.harness, {
        systemPrompt,
        userPrompt: userMessage,
        model: input.model,
        maxTokens: 2048,
        timeoutMs: input.timeoutMs ?? 45_000,
        cwd: input.repoDir,
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      });
    } else {
      const fetchFn = input.fetchImpl ?? fetch;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? 45_000);
      try {
        const res = await fetchFn("https://api.anthropic.com/v1/messages", {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": rawApiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: input.model,
            max_tokens: 2048,
            system: systemPrompt,
            messages: [{ role: "user", content: userMessage }],
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          content?: Array<{ type?: string; text?: string }>;
        };
        rawText = (data.content ?? [])
          .filter((c) => c.type === "text" && typeof c.text === "string")
          .map((c) => c.text ?? "")
          .join("\n")
          .trim();
      } finally {
        clearTimeout(timer);
      }
    }

    return parsePresenterResponse(rawText, {
      runId: input.runId,
      dashboardUrl: normalizeDashboardUrl(input.dashboardUrl),
      allowTitleOverride: isGenericScheduledTitle(input.title),
      updatingExistingPr: input.updatingExistingPr,
      sandboxSecrets: input.sandboxSecrets,
    });
  } catch {
    return null;
  }
}
