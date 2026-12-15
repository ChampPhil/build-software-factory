import type { GateSummary, Pipeline, ProposedSpec } from "./types.js";

/**
 * Plaintext spec card markers and slash-command matchers shared by the runner
 * and dashboard. Replaces the old structured promises / pr-report ceremony.
 */

const SPEC_OPEN = /<!--\s*bsf:spec:([a-zA-Z0-9_-]+):v(\d+):([a-z_]+)(?::c([12]))?\s*-->/;
const SPEC_CLOSE = /<!--\s*\/bsf:spec\s*-->/;

export function formatSpecBlock(id: string, spec: ProposedSpec): string {
  const cand = spec.candidates === 2 ? ":c2" : "";
  return [
    `<!-- bsf:spec:${id}:v${spec.version}:${spec.pipeline}${cand} -->`,
    `### ${spec.title}`,
    "",
    spec.spec_markdown.trim(),
    `<!-- /bsf:spec -->`,
  ].join("\n");
}

export function parseSpecBlock(markdown: string): {
  readonly id: string;
  readonly spec: ProposedSpec;
} | null {
  const open = SPEC_OPEN.exec(markdown);
  if (open === null) return null;
  const start = open.index + open[0].length;
  const rest = markdown.slice(start);
  const close = SPEC_CLOSE.exec(rest);
  const body = (close === null ? rest : rest.slice(0, close.index)).trim();
  const lines = body.split(/\r?\n/);
  let title = "Untitled request";
  let specLines = lines;
  if (lines[0]?.startsWith("### ")) {
    title = lines[0].slice(4).trim();
    specLines = lines.slice(1);
  }
  const spec_markdown = specLines.join("\n").trim();
  const candidates = open[4] === "2" ? 2 : 1;
  return {
    id: open[1]!,
    spec: {
      version: Number(open[2]!),
      pipeline: open[3]! as Pipeline,
      title,
      spec_markdown,
      candidates,
    },
  };
}

export type SlashAction =
  | { readonly kind: "retry" }
  | { readonly kind: "stop" }
  | { readonly kind: "approve"; readonly candidates?: 1 | 2 };

/** Recognize explicit owner slash commands in a comment or chat message. */
export function parseSlashCommand(text: string): SlashAction | null {
  const first = text.trim().split(/\r?\n/)[0]?.trim() ?? "";
  if (/^\/retry\b/i.test(first)) return { kind: "retry" };
  if (/^\/stop\b/i.test(first)) return { kind: "stop" };
  if (/^\/approve\b/i.test(first)) {
    const candidates = /\b2x\b|\btournament\b/i.test(first) ? 2 : undefined;
    return candidates === undefined ? { kind: "approve" } : { kind: "approve", candidates };
  }
  return null;
}

/** Crisp 1-line gate badge strip for PR bodies and summaries. */
export function renderGateBadges(gates: GateSummary): string {
  const icon = (v: GateSummary[keyof GateSummary]): string => {
    switch (v) {
      case "pass": return "PASS";
      case "fail": return "FAIL";
      case "blocked": return "BLOCKED";
      case "skip": return "SKIP";
    }
  };
  return [
    `**Static:** ${icon(gates.static)}`,
    `**Formal:** ${icon(gates.formal)}`,
    `**Prose:** ${icon(gates.prose)}`,
    `**Verifier:** ${icon(gates.verifier)}`,
  ].join(" · ");
}
