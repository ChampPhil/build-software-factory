#!/usr/bin/env node
/**
 * What the factory is likely to cost a month on this repo.
 *
 * How many runs to expect comes from the repo's own last 90 days. What a run
 * costs comes only from runs the factory has made here (the measured daily
 * record on `refs/factory/data`). Before the first run there is nothing to
 * measure, so no figure is given: the monthly budget is the limit either way.
 *
 * Usage:
 *   node estimate-spend.mjs [--repo owner/name] [--days 90]
 *                           [--gardening-prs 1] [--index FILE] [--json]
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const FREE_PRIVATE_MINUTES = 2000;
const DEFAULT_MONTHLY_USD = 35;

function parseArgs(argv) {
  const args = { days: 90, gardeningPrs: 1, json: false, visibility: null, plan: null, index: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") args.repo = argv[++i];
    else if (a === "--days") args.days = Number(argv[++i]);
    else if (a === "--gardening-prs") args.gardeningPrs = Number(argv[++i]);
    else if (a === "--json") args.json = true;
    else if (a === "--index") args.index = argv[++i];
    else if (a === "--private") args.visibility = "private";
    else if (a === "--public") args.visibility = "public";
    else if (a === "--plan") args.plan = argv[++i];
    else if (a === "--help" || a === "-h") args.help = true;
    else die(`unknown argument ${a}`, 2);
  }
  return args;
}

function die(msg, code = 1) {
  process.stderr.write(`estimate-spend: ${msg}\n`);
  process.exit(code);
}

function run(cmd, cmdArgs, { allowFail = false } = {}) {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (err) {
    if (allowFail) return null;
    die(`\`${cmd} ${cmdArgs.join(" ")}\` failed:\n${(err.stderr ?? err.message ?? "").toString().trim()}`);
  }
}

function ghJson(path, { allowFail = false } = {}) {
  const out = run("gh", ["api", path], { allowFail });
  if (out === null) return null;
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

/** Issues and PRs closed in the window, as a proxy for work the factory would do. */
function countRecentActivity(repo, days) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

  // The search API counts without paging through every item.
  const issues = ghJson(
    `search/issues?q=${encodeURIComponent(`repo:${repo} is:issue created:>=${since}`)}&per_page=1`,
    { allowFail: true },
  );
  const prs = ghJson(
    `search/issues?q=${encodeURIComponent(`repo:${repo} is:pr created:>=${since}`)}&per_page=1`,
    { allowFail: true },
  );

  if (issues === null && prs === null) {
    // Search is not always available to a scoped token. Fall back to listing.
    const list = ghJson(`repos/${repo}/issues?state=all&since=${since}T00:00:00Z&per_page=100`, {
      allowFail: true,
    });
    if (!Array.isArray(list)) {
      // Nothing could be read. Saying "0 issues" here would read as a quiet
      // repo rather than as no measurement, and the estimate below would look
      // like a finished answer.
      return { issues: 0, prs: 0, source: "unavailable (could not read this repo)", capped: false };
    }
    return {
      issues: list.length,
      prs: 0,
      source: "issue list (search unavailable)",
      capped: list.length >= 100,
    };
  }

  return {
    issues: issues?.total_count ?? 0,
    prs: prs?.total_count ?? 0,
    source: "search",
    capped: false,
  };
}

/** The average cost of a run, from the factory's own daily record; null before the first run. */
function measuredRuns(index) {
  const days = Array.isArray(index?.daily) ? index.daily : [];
  const runs = days.reduce((n, d) => n + (d.runs ?? 0), 0);
  if (runs === 0) return null;
  const usd = days.reduce((n, d) => n + (d.spend_usd ?? 0), 0);
  const minutes = days.reduce((n, d) => n + (d.actions_minutes ?? 0), 0);
  return { runs, usd_per_run: usd / runs, minutes_per_run: minutes > 0 ? minutes / runs : null };
}

/** The factory's index on the data ref, or from --index; null when there is none to read. */
function readIndex(repo, file) {
  if (file !== null) return JSON.parse(readFileSync(file, "utf8"));
  const ref = ghJson(`repos/${repo}/git/ref/factory/data`, { allowFail: true });
  const sha = ref?.object?.sha;
  if (typeof sha !== "string") return null;
  const doc = ghJson(`repos/${repo}/contents/index.json?ref=${sha}`, { allowFail: true });
  if (typeof doc?.content !== "string") return null;
  try {
    return JSON.parse(Buffer.from(doc.content, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

function estimate({ activity, days, gardeningPrs, isPrivate, planName, measured }) {
  const perMonth = 30 / days;

  // Not every issue becomes a factory run: some are questions, some are
  // duplicates, some triage closes as out of scope.
  const PRODUCT_SHARE_OF_ISSUES = 0.6;
  const productRuns = Math.round(activity.issues * PRODUCT_SHARE_OF_ISSUES * perMonth);

  // Gardening runs nightly while baselines remain, up to the per-night cap.
  const gardeningRuns = gardeningPrs * 30;

  // A review every 3 days.
  const reviews = 10;
  const total = productRuns + gardeningRuns + reviews;

  const modelUsd = measured === null ? null : Math.round(total * measured.usd_per_run * 100) / 100;
  const minutes = measured === null || measured.minutes_per_run === null ? null : Math.round(total * measured.minutes_per_run);

  const minutesLimit = isPrivate && (planName === null || planName === "free") ? FREE_PRIVATE_MINUTES : null;

  // Where gardening would push minutes over the limit, lower the nightly cap
  // rather than silently overrunning it.
  let suggestedGardeningPrs = gardeningPrs;
  let minutesNote = null;
  if (minutes !== null && minutesLimit !== null && minutes > minutesLimit) {
    const affordableRuns = Math.max(0, Math.floor((minutesLimit * 0.25) / measured.minutes_per_run));
    suggestedGardeningPrs = Math.max(1, Math.floor(affordableRuns / 30));
    minutesNote =
      `${minutes} minutes is over the ${minutesLimit} this plan includes, so ` +
      `gardening drops from ${gardeningPrs} PRs a night to ${suggestedGardeningPrs}.`;
  }

  return {
    window_days: days,
    activity,
    runs_per_month: { product: productRuns, gardening: gardeningRuns, reviews },
    measured: measured === null ? null : { runs: measured.runs, usd_per_run: Math.round(measured.usd_per_run * 10000) / 10000, minutes_per_run: measured.minutes_per_run },
    model_usd_per_month: modelUsd,
    actions_minutes_per_month: minutes,
    actions_minutes_limit: minutesLimit,
    suggested: {
      monthly_usd: DEFAULT_MONTHLY_USD,
      gardening_prs_per_run: suggestedGardeningPrs,
      shares: { product_work: 60, gardening: 25, review_and_benchmarks: 15 },
    },
    notes: [
      ...(measured === null
        ? ["No runs yet, so there is no cost figure to give. The monthly budget is the limit: the factory does not spend past it."]
        : []),
      ...(minutesNote === null ? [] : [minutesNote]),
      ...(activity.capped
        ? ["The activity count hit the listing cap, so the real rate is higher than this."]
        : []),
      ...(activity.source.startsWith("unavailable")
        ? ["Activity could not be read for this repo, so product runs are counted as zero. This is not a measurement of a quiet repo."]
        : activity.issues === 0
          ? ["No issues in the window, so no product runs are expected yet. The budget will need raising once people start filing work."]
          : []),
    ],
  };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write(`
Estimate the factory's monthly cost from this repo's activity and its own measured runs.

  --repo owner/name     Default: the origin remote
  --days N              Window to measure (default 90)
  --gardening-prs N     Cleanup PRs per night (default 1)
  --private | --public  State the repo's visibility instead of reading it
  --plan NAME         State the owner's plan (free, pro, team, enterprise).
                      With both of these, no API call is made at all
  --index FILE          Read the factory's index.json from a file instead of the data ref
  --json                Print JSON
`);
  process.exit(0);
}

const originUrl = run("git", ["remote", "get-url", "origin"], { allowFail: true });
const m = originUrl === null ? null : /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(originUrl);
const repo = args.repo ?? (m === null ? null : `${m[1]}/${m[2]}`);
if (repo === null) die("could not work out the repo; pass --repo owner/name", 2);

// Visibility and plan are the only two things the estimate needs from the
// API, and together they decide whether Actions minutes are metered. Given
// both on the command line, no API call is made at all — which is how you
// size a repo you have not created yet, or one you cannot read.
let isPrivate;
let planName;
if (args.visibility !== null && args.plan !== null) {
  isPrivate = args.visibility === "private";
  planName = args.plan;
} else {
  const info = ghJson(`repos/${repo}`);
  if (info === null) {
    die(
      `cannot read ${repo}. Pass --private or --public together with --plan NAME ` +
        `(free, pro, team, enterprise) to estimate without reading the repo.`,
    );
  }
  isPrivate = args.visibility === null ? info.private === true : args.visibility === "private";
  let detectedPlan = args.plan ?? info.owner?.plan?.name ?? null;
  if (detectedPlan === null) {
    // GET /repos/{owner}/{repo} returns a Simple User without .plan; query /orgs/{owner} or /user.
    const ownerEndpoint =
      info.owner?.type === "Organization" && info.owner?.login ? `orgs/${info.owner.login}` : "user";
    const ownerInfo = ghJson(ownerEndpoint);
    detectedPlan = ownerInfo?.plan?.name ?? null;
  }
  planName = detectedPlan;
}

const activity = countRecentActivity(repo, args.days);
const result = estimate({
  measured: measuredRuns(readIndex(repo, args.index)),
  activity,
  days: args.days,
  gardeningPrs: args.gardeningPrs,
  isPrivate,
  planName,
});

if (args.json) {
  process.stdout.write(`${JSON.stringify({ repo, ...result }, null, 2)}\n`);
  process.exit(0);
}

const r = result;
const money = r.model_usd_per_month === null ? "no runs yet" : `$${r.model_usd_per_month.toFixed(2)} a month, at $${r.measured.usd_per_run.toFixed(2)} a run over ${r.measured.runs} runs here`;
const mins = r.actions_minutes_per_month === null ? "no runs yet" : String(r.actions_minutes_per_month);
process.stdout.write(`
Monthly cost for ${repo}

  From the last ${r.window_days} days
    issues created            ${r.activity.issues}
    pull requests created     ${r.activity.prs}

  Runs to expect a month
    product work              ${r.runs_per_month.product}
    gardening                 ${r.runs_per_month.gardening}  (${args.gardeningPrs} a night)
    reviews                   ${r.runs_per_month.reviews}

  Model spend                 ${money}
  Actions minutes             ${mins}${
    r.actions_minutes_limit === null
      ? "  (public repo: standard runners are free)"
      : ` (${r.actions_minutes_limit} included)`
  }

  Suggested
    monthly budget            $${r.suggested.monthly_usd}
    gardening PRs a night     ${r.suggested.gardening_prs_per_run}
    shares                    product ${r.suggested.shares.product_work}% · gardening ${r.suggested.shares.gardening}% · review ${r.suggested.shares.review_and_benchmarks}%
`);
for (const n of r.notes) process.stdout.write(`\n  Note: ${n}\n`);
process.stdout.write("\nThe dashboard shows real spend from the first run.\n\n");
