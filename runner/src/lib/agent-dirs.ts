/**
 * Where each role writes its report and the files it points at.
 *
 * One table, read by `bsf check` (to find a role's report) and by
 * `bsf evidence add` (to put a role's evidence record beside that report, which
 * is where `bsf report store` reads it from). Before this, the two disagreed for
 * the builder: its evidence record went to the verifier's folder and was never kept.
 *
 * Paths are relative to the agent's folder, `/tmp/gh-aw/agent/bsf`.
 */
export const REPORT_DIRS = {
  builder: "report",
  hardener: "report",
  verifier: "media",
  briefer: "brief",
  setup: "setup/report",
} as const;

export type ReportRole = keyof typeof REPORT_DIRS;
