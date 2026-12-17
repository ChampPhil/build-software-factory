/**
 * Made-up awkward content, for the phone-layout check (dashboard/e2e/phone-layout.mjs).
 *
 * Real factories hold text nobody planned for: a title with no spaces, a reason that is a
 * whole shell command, a file path forty folders deep, a hundred rows. The page must hold
 * all of it on a phone. This turns the sample factory into one full of exactly that.
 *
 * It is reached only through its own made-up repository name (HOSTILE_REPO), so the ordinary
 * demo is untouched. Nothing here names a real product or repository.
 */

export const HOSTILE_REPO = "demo/hostile";

/** 300 characters with no space, hyphen or slash, so nothing can break it but the layout. */
export const LONG_WORD = "Unbroken".repeat(38);

/** A reason that is mostly one shell command, the way a real failure message is. */
export const LONG_COMMAND =
  "docker run --rm -e SOME_VARIABLE=value-without-any-spaces-at-all-0123456789 registry.example.invalid/team/tool:latest sh -c 'cd /workspace/packages/very-long-package-name && npm run build:everything-with-all-the-flags --workspaces --if-present'";

const LONG_PATH = `packages/${"deeply-nested-folder/".repeat(9)}component-with-an-extremely-long-name.test.tsx`;

const TITLES = [
  `Make the ${LONG_WORD} work on small screens`,
  "Rework the whole of the checkout, the cart, the receipt, the invoices, the refunds and the order history so that every one of them shows the same totals everywhere a person can look",
  `Fix ${LONG_PATH}`,
];

/** The text of a pull request as GitHub would show it: a warning, a table, a fold, a picture, a very long word. */
export const HOSTILE_PR_BODY = [
  "> [!WARNING]",
  `> **Held.** The check could not finish: \`${LONG_COMMAND}\``,
  "",
  "> [!NOTE]",
  "> The recording below was made on a phone.",
  "",
  "Adds **Export to CSV** to the invoice list.",
  "",
  "- [x] The export opens in a spreadsheet",
  "- [ ] The rate column is checked on a real device",
  "",
  "| What | Before | After |",
  "| --- | --- | --- |",
  `| ${LONG_WORD} | 1 | 2 |`,
  "| Rows exported | 212 | 212 |",
  "",
  "<details><summary>How it was checked</summary>",
  "",
  `The run used \`${LONG_PATH}\` and then ${LONG_WORD}.`,
  "",
  "</details>",
  "",
  "![invoices on a phone](https://example.invalid/invoices-phone.png)",
  "",
  LONG_WORD,
  "",
  `https://example.invalid/${"a-very-long-address-with-many-parts/".repeat(8)}end`,
].join("\n");

type Doc = Record<string, unknown>;
type Sample = {
  data: Record<string, unknown>;
  dirs: Record<string, readonly string[]>;
  pulls: readonly Doc[];
  issues: readonly Doc[];
  comments: Record<string, unknown>;
  [k: string]: unknown;
};

/** The sample factory with hostile text in it and a long list of rows. */
export function hostileFactory<T extends Sample>(sample: T, now: number): T {
  const data: Record<string, unknown> = { ...sample.data };
  const state = { ...(data["state.json"] as Doc) } as Doc & { open_items: Doc[]; recent_runs: Doc[] };
  const blocked_reason = `The sandbox check stopped: ${LONG_COMMAND}`;

  // Titles that no row can fit on one line.
  state.open_items = state.open_items.map((i, n) => {
    const title = n < TITLES.length ? TITLES[n]! : (i["title"] as string);
    const next = { ...i, title, ...(i["id"] === "wi-0146" ? { blocked_reason } : {}) };
    const key = `items/${String(i["id"])}.json`;
    data[key] = { ...(data[key] as Doc), ...next };
    return next;
  });
  // The run for a held request, with the long reason, plus a long list of ordinary runs.
  const runs = state.recent_runs.map((r, n) => (n < TITLES.length ? { ...r, title: TITLES[n]! } : r));
  const extra: Doc[] = [];
  for (let n = 0; n < 40; n++) {
    const id = `run-${String(100 + n).padStart(4, "0")}`;
    const wi = `wi-${String(300 + n).padStart(4, "0")}`;
    const title = n % 5 === 0 ? `${LONG_WORD} ${n}` : `Tidy module number ${n}`;
    const row = { id, work_item: wi, pipeline: "gardening", title, pr: null, outcome: "passed", cost_usd: 0.2, duration_sec: 300, started_at: new Date(now - (80 + n) * 3_600_000).toISOString(), ended_at: new Date(now - (79 + n) * 3_600_000).toISOString(), gates: { static: "pass", formal: "pass", prose: "pass", verifier: "pass" } };
    extra.push(row);
    data[`runs/${id}.json`] = { schema: "run/2", id, work_item: wi, pipeline: "gardening", pr: null, issue: null, head_sha: "a".repeat(40), actions_run_id: 1, started_at: row.started_at, ended_at: row.ended_at, duration_sec: 300, cost_usd: 0.2, outcome: "passed", gates: row.gates, attempts: [], sandbox_edits: [] };
  }
  state.recent_runs = [...runs, ...extra];
  data["state.json"] = state;

  // The run that was held: a finished run for the held request.
  const held = data["runs/run-0031.json"] as Doc | undefined;
  if (held !== undefined) {
    data["runs/run-0031.json"] = {
      ...held,
      outcome: "pr_open",
      attempts: [
        { ...(held["attempts"] as Doc[])[0], builder_report: `Built it. Ran ${LONG_COMMAND}`, verifier_breakdown: `FAIL ${LONG_PATH} ${LONG_WORD}` },
        ...(held["attempts"] as Doc[]).slice(1),
      ],
    };
  }
  state.recent_runs = state.recent_runs.map((r) => (r["id"] === "run-0031" ? { ...r, outcome: "pr_open" } : r));

  const issues = sample.issues.map((i, n) => (n === 0 ? { ...i, title: `${LONG_WORD} ${LONG_WORD}` } : i));
  const pulls = sample.pulls.map((p, n) => (n === 0 ? { ...p, title: TITLES[1]! } : p));
  return { ...sample, data, issues, pulls };
}

/** Workflow names and runs that would crowd a row. */
export function hostileWorkflowPath(): string {
  return `.github/workflows/factory-builds-verifies-and-reports-on-every-single-change-that-is-opened-${"x".repeat(40)}.yml`;
}

export function hostilePullFiles(files: unknown[]): unknown[] {
  return [
    { filename: LONG_PATH, status: "modified", additions: 1, deletions: 1, changes: 2, patch: `@@ -1,1 +1,1 @@\n-${LONG_WORD}\n+${LONG_WORD}${LONG_WORD}` },
    ...files,
  ];
}
