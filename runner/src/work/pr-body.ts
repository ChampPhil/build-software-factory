import type {
  DefinitionEditFile,
  GateSummary,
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
  readonly outcome: "passed" | "failed" | "blocked" | "cancelled" | "paused";
  readonly gates: GateSummary;
  /** How many project checks and rules each kind really ran. Absent means "not known": every verdict that is not skipped is shown. */
  readonly ran?: { readonly static: number; readonly formal: number; readonly prose: number };
  /** Set when this work builds on another open pull request: the new one opens against that branch. */
  readonly stackedOn?: { readonly pr: number } | null;
  /** The branch the pull request will end up on once the one it builds on merges. */
  readonly defaultBranch?: string | null;
  /** Set while the work waits for a usage limit to reset: the plain sentence that says so. */
  readonly pausedSentence?: string | null;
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

/** One row of "what ran": a plain name, a plain result, one short note. */
interface RanRow { readonly name: string; readonly result: string; readonly note: string }

const GUARDRAIL_ROWS: ReadonlyArray<{ readonly key: "static" | "formal" | "prose"; readonly name: string; readonly passed: string; readonly failed: string }> = [
  { key: "static", name: "Project checks and rules", passed: "Every project check and rule that applies passed.", failed: "A project check or rule failed." },
  { key: "formal", name: "Proved rules", passed: "Every rule that is proved by a checker passed.", failed: "A proved rule failed." },
  { key: "prose", name: "Written rules", passed: "A reviewer agent read the changes against the written rules and found no break.", failed: "A written rule was broken." },
];

/**
 * What really ran, in plain words. Build and Check always show. A guardrail row shows only when it ran
 * (or failed), so the table never claims a check that did nothing.
 */
export function ranRows(input: Pick<PrBodyInput, "gates" | "attempts" | "outcome"> & { readonly ran?: PrBodyInput["ran"] }): RanRow[] {
  const last = input.attempts[input.attempts.length - 1];
  const tries = input.attempts.length;
  const built = last?.builder_complete === true;
  const rows: RanRow[] = [
    {
      name: "Build",
      result: built ? "Done" : tries === 0 ? "Did not run" : "Did not finish",
      note: tries === 0 ? "Nothing was built." : `${tries} ${tries === 1 ? "try" : "tries"}${built ? "." : ", and the last one did not say it was finished."}`,
    },
  ];
  for (const g of GUARDRAIL_ROWS) {
    const verdict = input.gates[g.key];
    const count = input.ran?.[g.key];
    const ranIt = verdict === "pass" ? (count === undefined ? true : count > 0) : verdict === "fail" || verdict === "blocked";
    if (!ranIt) continue;
    rows.push({ name: g.name, result: verdict === "pass" ? "Passed" : verdict === "blocked" ? "Needs you" : "Failed", note: verdict === "pass" ? g.passed : g.failed });
  }
  const check = input.gates.verifier;
  rows.push({
    name: "Check",
    result: check === "pass" ? "Passed" : check === "fail" ? "Found a problem" : check === "blocked" ? "Needs you" : "Did not run",
    note: check === "pass"
      ? "A second agent checked the work on its own and it held up."
      : check === "fail" ? "A second agent checked the work on its own and found a problem."
        : check === "blocked" ? "The second agent could not finish without something from you."
          : "The second agent did not get to check the work.",
  });
  return rows;
}

/** One plain line of what really ran, for a check's summary. */
export function ranLine(input: Pick<PrBodyInput, "gates" | "attempts" | "outcome"> & { readonly ran?: PrBodyInput["ran"] }): string {
  return ranRows(input).map((r) => `${r.name}: ${r.result}`).join(" · ");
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

  const stacked = input.stackedOn
    ? [">", `> This builds on #${input.stackedOn.pr} and will move to ${input.defaultBranch ?? "the main branch"} when #${input.stackedOn.pr} merges.`]
    : [];

  if (input.outcome === "paused") {
    return ["> **Agent status**", ">", `> **Paused** — ${metaLine}`, ">", ...(input.pausedSentence ?? "The factory carries on by itself when the usage limit resets.").split(/\r?\n/).map((l) => `> ${l}`), ...stacked].join("\n");
  }

  if (input.outcome === "passed") {
    return [
      "> **Agent status**", ">",
      `> **Ready for review** — ${metaLine}`,
      ...stacked,
    ].join("\n");
  }

  if (input.outcome === "blocked") {
    const lines = [
      "> **Agent status**", ">",
      `> **Action needed before this can pass** — ${metaLine}`,
    ];
    const reason = (input.blockedReason ?? "").trim();
    if (reason) {
      lines.push(">", ...reason.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
    }
    lines.push(...stacked);
    return lines.join("\n");
  }

  const lines = [
    "> **Agent status**", ">",
    `> **Needs your guidance** — ${metaLine}`,
  ];
  const reason = (input.blockedReason ?? "").trim();
  if (reason) {
    lines.push(">", ...reason.split(/\r?\n/).map((l) => `> ${l}`.trimEnd()));
  }
  lines.push(...stacked);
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
  const rows = ranRows(input);
  const lines: string[] = [
    "---",
    "",
    "### What ran",
    "",
    "| Step | Result | What it means |",
    "| :--- | :--- | :--- |",
    ...rows.map((r) => `| ${r.name} | **${r.result}** | ${r.note} |`),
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
    "> **Agent status**",
    ">",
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
