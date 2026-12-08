/**
 * What a pull request says first, chosen once for the PR text on GitHub and
 * the dashboard's PR page alike.
 */

export interface ReportOf {
  readonly role: string;
  readonly report: { readonly summary?: readonly string[] } | null | undefined;
}

/** The roles that write a PR's own account, in the order one is looked for. */
export const AUTHOR_ROLES = ["builder", "hardener", "setup"] as const;

/**
 * The summary lines a person reads first: the briefer's when it wrote one,
 * else the author's (builder, hardener or setup). Nothing else stands in.
 */
export function reportSummary(reports: readonly ReportOf[]): readonly string[] {
  const briefer = reports.find((r) => r.role === "briefer")?.report?.summary ?? [];
  if (briefer.length > 0) return briefer;
  const author = reports.find((r) => (AUTHOR_ROLES as readonly string[]).includes(r.role));
  // Only the author's own account. Another role's report says other things, and is never shown as the author's.
  return author?.report?.summary ?? [];
}
