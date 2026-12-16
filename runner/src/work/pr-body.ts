import type {
  DefinitionEditFile,
  GateSummary,
  GateVerdict,
  Pipeline,
  ProofMedia,
  RunAttempt,
} from "@bsf/shared";

export const DEFAULT_DASHBOARD_URL = "https://buildsoftwarefactory.com";

export interface DiffStatSummary {
  readonly filesChanged: number;
  readonly insertions: number;
  readonly deletions: number;
  readonly summaryLine?: string;
}

export interface PrBodyInput {
  readonly repo: string;
  readonly runId: string;
  readonly pipeline: Pipeline;
  readonly outcome: "passed" | "failed" | "blocked" | "cancelled";
  readonly gates: GateSummary;
  readonly attempts: readonly RunAttempt[];
  readonly durationSec: number;
  readonly costUsd: number;
  readonly diffStat?: DiffStatSummary | null;
  readonly blockedReason?: string | null;
  readonly presenterMarkdown?: string | null;
  readonly media?: readonly ProofMedia[];
  readonly mediaCommitSha?: string | null;
  readonly dashboardUrl?: string | null;
  readonly chatId?: string | null;
  readonly actionsRunId?: number | null;
  readonly issue?: number | null;
}

export interface DefinitionEditPrBodyInput {
  readonly repo: string;
  readonly actor: string;
  readonly summary: string;
  readonly edits: readonly DefinitionEditFile[];
  readonly autoMerged?: boolean;
  readonly chatId?: string | null;
  readonly dashboardUrl?: string | null;
}

export function normalizeDashboardUrl(url?: string | null): string {
  const trimmed = (url ?? "").trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_DASHBOARD_URL;
}

export function buildMediaInlineUrl(repo: string, mediaCommitSha: string, mediaPath: string): string {
  const encodedPath = mediaPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  return `https://github.com/${repo}/blob/${mediaCommitSha}/${encodedPath}?raw=true`;
}

export function buildDashboardRunUrl(dashboardUrl: string, runId: string, artifactName?: string): string {
  const base = `${normalizeDashboardUrl(dashboardUrl)}/runs/?id=${encodeURIComponent(runId)}`;
  return artifactName ? `${base}&artifact=${encodeURIComponent(artifactName)}` : base;
}

export function buildDashboardChatUrl(dashboardUrl: string, chatId: string): string {
  return `${normalizeDashboardUrl(dashboardUrl)}/chat/?id=${encodeURIComponent(chatId)}`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem === 0 ? `${m}m` : `${m}m ${rem}s`;
}

function formatPipelineLabel(pipeline: Pipeline): string {
  switch (pipeline) {
    case "product_work": return "Product work";
    case "hardening": return "Hardening";
    case "gardening": return "Gardening";
    case "definition": return "Factory definition";
    case "conflict": return "Merge conflict resolution";
  }
}

function formatGateCell(verdict: GateVerdict, role: keyof GateSummary, gates: GateSummary): { status: string; note: string } {
  if (verdict === "pass") {
    return { status: "Passed", note: role === "verifier" ? "Independent blind verification passed" : "All matching checks passed" };
  }
  if (verdict === "fail") {
    return { status: "Failed", note: role === "verifier" ? "Verifier found an issue on the built artifact" : "Check reported a failure" };
  }
  if (verdict === "blocked") {
    return { status: "Blocked", note: "Needs owner setup or external action" };
  }
  if (verdict === "skip") {
    if (role === "formal" && gates.static !== "pass") {
      return { status: "Not reached", note: "Stopped at static checks" };
    }
    if (role === "prose" && (gates.static !== "pass" || gates.formal === "fail" || gates.formal === "blocked")) {
      return { status: "Not reached", note: "Stopped at an earlier check" };
    }
    if (role === "verifier" && (gates.static !== "pass" || gates.formal === "fail" || gates.prose === "fail")) {
      return { status: "Not reached", note: "Stopped before blind verification" };
    }
    return { status: "Skipped", note: "No matching rules or files" };
  }
  return { status: "Skipped", note: "Not yet run" };
}

function renderTopBanner(input: PrBodyInput): string {
  const metaParts: string[] = [
    formatPipelineLabel(input.pipeline),
    `${Math.max(1, input.attempts.length)} ${input.attempts.length === 1 ? "attempt" : "attempts"}`,
    formatDuration(input.durationSec),
  ];
  if (input.diffStat && input.diffStat.filesChanged > 0) {
    const f = input.diffStat.filesChanged;
    metaParts.push(`${f} ${f === 1 ? "file" : "files"} (\`+${input.diffStat.insertions}\` / \`-${input.diffStat.deletions}\`)`);
  }
  const metaLine = metaParts.join(" · ");

  if (input.outcome === "passed") {
    return [
      "> [!TIP]",
      `> **Ready for review** — ${metaLine}`,
    ].join("\n");
  }

  if (input.outcome === "blocked") {
    const lines = [
      "> [!WARNING]",
      `> **Action needed before this can pass** — ${metaLine}`,
    ];
    const reason = (input.blockedReason ?? "").trim();
    if (reason) {
      lines.push(">", ...reason.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    return lines.join("\n");
  }

  const lines = [
    "> [!CAUTION]",
    `> **Needs your guidance** — ${metaLine}`,
  ];
  const reason = (input.blockedReason ?? "").trim();
  if (reason) {
    lines.push(">", ...reason.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
  }
  return lines.join("\n");
}

function renderFallbackBrief(input: PrBodyInput): string {
  const lastAttempt = input.attempts[input.attempts.length - 1];
  const sections: string[] = [];

  const summary = (lastAttempt?.builder_report ?? "").trim();
  if (summary) {
    sections.push("### Summary", "", summary);
  } else {
    sections.push("### Summary", "", "See the changed files for details.");
  }

  const visualMedia = (input.media ?? []).filter(
    (m) => m.kind === "image" || m.kind === "svg",
  );
  if (visualMedia.length > 0 && input.mediaCommitSha) {
    const topVisuals = visualMedia.slice(0, 4);
    sections.push("", "### Verification Proof", "");
    for (const m of topVisuals) {
      const url = buildMediaInlineUrl(input.repo, input.mediaCommitSha, m.path);
      const label = m.caption?.trim() || m.name;
      sections.push(`![${label}](${url})`);
    }
  }

  const jsxMedia = (input.media ?? []).filter((m) => m.kind === "jsx");
  if (jsxMedia.length > 0) {
    const dash = normalizeDashboardUrl(input.dashboardUrl);
    sections.push("", "### Interactive Visualizations", "");
    for (const m of jsxMedia) {
      const url = buildDashboardRunUrl(dash, input.runId, m.name);
      const label = m.caption?.trim() || m.name.replace(/\.jsx$/i, "");
      sections.push(`- [${label} — Open interactive view in Dashboard](${url})`);
    }
  }

  const verifierNotes = (lastAttempt?.verifier_breakdown ?? "").trim();
  if (verifierNotes && input.outcome !== "blocked") {
    sections.push("", "### Independent Verification", "", verifierNotes);
  }

  return sections.join("\n");
}

function renderFooter(input: PrBodyInput): string {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const runUrl = buildDashboardRunUrl(dash, input.runId);
  const staticRow = formatGateCell(input.gates.static, "static", input.gates);
  const formalRow = formatGateCell(input.gates.formal, "formal", input.gates);
  const proseRow = formatGateCell(input.gates.prose, "prose", input.gates);
  const verifierRow = formatGateCell(input.gates.verifier, "verifier", input.gates);

  const lines: string[] = [
    "---",
    "",
    "### Checks & Verification",
    "",
    "| Check | Status | Notes |",
    "| :--- | :--- | :--- |",
    `| Static guardrails & tests | **${staticRow.status}** | ${staticRow.note} |`,
    `| Formal guardrails | **${formalRow.status}** | ${formalRow.note} |`,
    `| Prose guardrails | **${proseRow.status}** | ${proseRow.note} |`,
    `| Independent blind verifier | **${verifierRow.status}** | ${verifierRow.note} |`,
  ];

  const links: string[] = [
    `[Full Run, Attempt History & Proof Media](${runUrl})`,
  ];

  const jsxMedia = (input.media ?? []).filter((m) => m.kind === "jsx");
  for (const m of jsxMedia.slice(0, 3)) {
    const label = m.caption?.trim() || m.name.replace(/\.(jsx|tsx)$/i, "");
    links.push(`[Interactive: ${label}](${buildDashboardRunUrl(dash, input.runId, m.name)})`);
  }

  if (input.chatId) {
    links.push(`[Chief of Staff Thread](${buildDashboardChatUrl(dash, input.chatId)})`);
  }
  if (input.actionsRunId) {
    links.push(`[GitHub Actions Log](https://github.com/${input.repo}/actions/runs/${input.actionsRunId})`);
  }

  lines.push("", `**Details:** ${links.join(" · ")}`);

  if (input.issue) {
    lines.push("", `Closes #${input.issue}`);
  }

  return lines.join("\n");
}

export function renderPrBody(input: PrBodyInput): string {
  const banner = renderTopBanner(input);
  const middle = (input.presenterMarkdown ?? "").trim() || renderFallbackBrief(input);
  const footer = renderFooter(input);
  return [banner, "", middle, "", footer].join("\n");
}

export function renderDefinitionEditPrBody(input: DefinitionEditPrBodyInput): string {
  const dash = normalizeDashboardUrl(input.dashboardUrl);
  const statusLine = input.autoMerged
    ? `> **Applied automatically** — Factory definition edit requested by **${input.actor}**`
    : `> **Ready for review** — Factory definition edit requested by **${input.actor}**`;

  const rows = input.edits.map((e) => {
    const status = e.previous_content === undefined ? "Added" : "Updated";
    const lines = e.content.split(/\r?\n/).length;
    return `| \`${e.path}\` | ${status} | ${lines} lines |`;
  });

  const links: string[] = [];
  if (input.chatId) {
    links.push(`[Chief of Staff Thread](${buildDashboardChatUrl(dash, input.chatId)})`);
  }
  links.push(`[Factory Settings](${dash}/factory/)`);

  return [
    "> [!TIP]",
    statusLine,
    "",
    input.summary.trim(),
    "",
    "| File | Change | Size |",
    "| :--- | :--- | :--- |",
    ...rows,
    "",
    "---",
    "",
    `**Details:** ${links.join(" · ")}`,
  ].join("\n");
}
