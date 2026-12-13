#!/usr/bin/env node
/**
 * What the factory is likely to cost a month on this repo.
 *
 * How many runs to expect comes from the repo's own last 90 days. What a run
 * costs comes only from runs the factory has made here (the measured daily
 * record on `refs/factory/data`). Before the first run there is nothing to
 * measure, so no figure is given: the monthly budget is the limit either way.
 *
 * It also sizes the one-time pass that makes the code comply with the
 * guardrail list (`--compliance`). That pass has four parts, each paid for
 * differently:
 *   - static and formal checks: Actions minutes only. The figure is a
 *     ceiling taken from the time limit each formal check declares;
 *   - prose rules: the setup agent reads each file a rule covers, in the
 *     person's own coding session, so the factory's budget is not used.
 *     The figure is how many files and reads that is;
 *   - runtime checks: boot runs on GitHub. The number of answers the boot
 *     owes comes from the list. How long a boot takes is read from the boots
 *     this repo already ran. The most one boot's model run may spend is the cap
 *     written in the installed walkthrough workflow (`max-ai-credits`). What one
 *     really costs is given only when measured (`--boot-usd`, `--boot-minutes`),
 *     never guessed.
 * A part with nothing to count says so. No figure is made up.
 *
 * Usage:
 *   node estimate-spend.mjs [--repo owner/name] [--days 90]
 *                           [--index FILE] [--json]
 *                           [--compliance [--root DIR] [--bsf PATH] [--summary FILE]
 *                            [--boots 3] [--boot-usd X] [--boot-minutes M]]
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FREE_PRIVATE_MINUTES = 2000;
const DEFAULT_MONTHLY_USD = 35;

function parseArgs(argv) {
  const args = {
    days: 90, json: false, visibility: null, plan: null, index: null,
    compliance: false, root: process.cwd(), bsf: null, summary: null, boots: 3, bootUsd: null, bootMinutes: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") args.repo = argv[++i];
    else if (a === "--days") args.days = Number(argv[++i]);
    else if (a === "--json") args.json = true;
    else if (a === "--index") args.index = argv[++i];
    else if (a === "--private") args.visibility = "private";
    else if (a === "--public") args.visibility = "public";
    else if (a === "--plan") args.plan = argv[++i];
    else if (a === "--compliance") args.compliance = true;
    else if (a === "--root") args.root = argv[++i];
    else if (a === "--bsf") args.bsf = argv[++i];
    else if (a === "--summary") args.summary = argv[++i];
    else if (a === "--boots") args.boots = Number(argv[++i]);
    else if (a === "--boot-usd") args.bootUsd = Number(argv[++i]);
    else if (a === "--boot-minutes") args.bootMinutes = Number(argv[++i]);
    else if (a === "--help" || a === "-h") args.help = true;
    else die(`unknown argument ${a}`, 2);
  }
  return args;
}

function die(msg, code = 1) {
  process.stderr.write(`estimate-spend: ${msg}\n`);
  process.exit(code);
}

function run(cmd, cmdArgs, { allowFail = false, cwd = undefined } = {}) {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], cwd }).trim();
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

function estimate({ activity, days, isPrivate, planName, measured }) {
  const perMonth = 30 / days;

  // Not every issue becomes a factory run: some are questions, some are
  // duplicates, some triage closes as out of scope.
  const PRODUCT_SHARE_OF_ISSUES = 0.6;
  const productRuns = Math.round(activity.issues * PRODUCT_SHARE_OF_ISSUES * perMonth);

  // Gardening runs every night and checks what changed since the last run.
  const gardeningRuns = 30;

  // A review every 3 days.
  const reviews = 10;
  const total = productRuns + gardeningRuns + reviews;

  const modelUsd = measured === null ? null : Math.round(total * measured.usd_per_run * 100) / 100;
  const minutes = measured === null || measured.minutes_per_run === null ? null : Math.round(total * measured.minutes_per_run);

  const minutesLimit = isPrivate && (planName === null || planName === "free") ? FREE_PRIVATE_MINUTES : null;

  // The gardening share of the monthly budget pays for some number of nightly
  // runs, and a plan with a minutes limit gives it a quarter of those minutes.
  // Say how many nights that covers rather than silently overrunning.
  const GARDENING_SHARE = 0.25;
  let nightsCovered = gardeningRuns;
  let minutesNote = null;
  if (measured !== null && measured.usd_per_run > 0) {
    nightsCovered = Math.min(nightsCovered, Math.floor((DEFAULT_MONTHLY_USD * GARDENING_SHARE) / measured.usd_per_run));
  }
  if (minutes !== null && minutesLimit !== null && minutes > minutesLimit) {
    nightsCovered = Math.min(nightsCovered, Math.max(0, Math.floor((minutesLimit * GARDENING_SHARE) / measured.minutes_per_run)));
    minutesNote =
      `${minutes} minutes is over the ${minutesLimit} this plan includes. ` +
      `The gardening share covers about ${nightsCovered} nightly runs a month, so the other nights are skipped.`;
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
      gardening_nights_covered: nightsCovered,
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

/**
 * The counts the compliance pass is made of, from `bsf guardrails summary`
 * (or `--summary FILE`). Null when the list cannot be read.
 */
function readSummary(args) {
  if (args.summary !== null) return JSON.parse(readFileSync(args.summary, "utf8"));
  const launcher = process.platform === "win32" ? "bsf.cmd" : "bsf";
  // The skill's own runner runs with node on every machine; the launchers are shell scripts a Windows machine cannot start.
  const own = join(dirname(fileURLToPath(import.meta.url)), "..", "runner", "bsf.mjs");
  const candidates = [
    ...(existsSync(own) ? [[process.execPath, [own]]] : []),
    ...[args.bsf, join(args.root, ".factory", "bin", launcher), launcher].filter((c) => c !== null).map((c) => [c, []]),
  ];
  for (const [bsf, lead] of candidates) {
    const out = run(bsf, [...lead, "guardrails", "summary"], { allowFail: true, cwd: args.root });
    if (out === null) continue;
    try {
      return JSON.parse(out);
    } catch {
      /* try the next launcher */
    }
  }
  return null;
}

/**
 * How long this repo's own last boot took before the walkthrough, in seconds:
 * the sum of the step times in the newest trial the setup downloaded. Null
 * when no boot has run here yet.
 */
function measuredBootSeconds(root) {
  const dir = join(root, ".factory", "setup", "boots");
  if (!existsSync(dir)) return null;
  const runs = readdirSync(dir).sort().reverse();
  for (const run of runs) {
    const stack = [join(dir, run)];
    while (stack.length > 0) {
      const here = stack.pop();
      for (const e of readdirSync(here, { withFileTypes: true })) {
        if (e.isDirectory()) stack.push(join(here, e.name));
        else if (e.name === "trial.json") {
          try {
            const t = JSON.parse(readFileSync(join(here, e.name), "utf8"));
            const total = (t.steps ?? []).reduce((n, st) => n + (typeof st.seconds === "number" ? st.seconds : 0), 0);
            if (total > 0) return Math.round(total);
          } catch {
            /* an unreadable trial is not a measurement */
          }
        }
      }
    }
  }
  return null;
}

/**
 * The most one boot's walkthrough run may spend, in dollars: the cap written in
 * the installed walkthrough workflow, where 1 credit is one cent. Null when the
 * workflow is not there or names no cap.
 */
function bootCapUsd(root) {
  if (existsSync(join(root, ".github", "workflows", "factory-setup-check.yml"))) return 0;
  for (const name of ["factory-setup-walkthrough.md", "factory-setup-walkthrough.lock.yml"]) {
    const file = join(root, ".github", "workflows", name);
    if (!existsSync(file)) continue;
    const m = /^\s*max-ai-credits:\s*(\d+)\s*$/m.exec(readFileSync(file, "utf8"));
    if (m !== null) return Number(m[1]) / 100;
  }
  return null;
}

/**
 * What the one-time pass that makes the code comply will take, kind by kind.
 *
 * summary: the counts from the guardrail list and the repo's files.
 * boots: how many boot runs to plan for: the first, plus fixes.
 * bootSeconds: measured seconds a boot takes before the walkthrough, or null.
 * bootCap: the most one boot's model run may spend, in dollars, or null.
 * bootUsd, bootMinutes: measured cost and Actions minutes of one boot, or null.
 * Returns the figures. A figure that needs a measurement nobody has made is null.
 */
function complianceEstimate({ summary, boots, bootSeconds, bootCap, bootUsd, bootMinutes }) {
  const runtimeAnswers = summary.runtime.answers;
  return {
    guardrails: summary.guardrails,
    static_and_formal: {
      actions_minutes_ceiling: summary.formal_ceiling_minutes,
      formal_checks: summary.formal.length,
      model_usd: 0,
    },
    prose: {
      rules: summary.prose.rules,
      files_to_read: summary.prose.files,
      reads: summary.prose.reads,
      factory_budget_usd: 0,
    },
    runtime: {
      checks: summary.runtime.checks,
      parts: summary.runtime.parts,
      answers_owed_per_boot: runtimeAnswers,
      boots_planned: runtimeAnswers === 0 ? 0 : boots,
      seconds_per_boot_at_least: runtimeAnswers === 0 ? null : bootSeconds,
      usd_at_most: runtimeAnswers === 0 || bootCap === null ? null : Math.round(boots * bootCap * 100) / 100,
      usd: runtimeAnswers === 0 || bootUsd === null ? null : Math.round(boots * bootUsd * 100) / 100,
      actions_minutes: runtimeAnswers === 0 || bootMinutes === null ? null : Math.round(boots * bootMinutes),
    },
    notes: [
      ...(runtimeAnswers > 0 && bootUsd === null
        ? ["No boot here has been measured for cost yet, so no dollar figure is given for the runtime part. The first boot measures it."]
        : []),
      ...(summary.formal.length > 0 ? ["The formal figure is the most the declared time limits allow, not a measurement."] : []),
      ...(summary.prose.reads === 0 && summary.prose.rules > 0 ? ["No file matches any prose rule's scope. Check the scopes."] : []),
    ],
  };
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stdout.write(`
Estimate the factory's monthly cost from this repo's activity and its own measured runs.

  --repo owner/name     Default: the origin remote
  --days N              Window to measure (default 90)
  --private | --public  State the repo's visibility instead of reading it
  --plan NAME         State the owner's plan (free, pro, team, enterprise).
                      With both of these, no API call is made at all
  --index FILE          Read the factory's index.json from a file instead of the data ref
  --json                Print JSON
  --compliance          Also size the one-time pass that makes the code comply with the
                        guardrail list, kind by kind (reads .factory/guardrails/guardrails.yaml)
  --root DIR            The checkout holding that list (default: here)
  --bsf PATH            The runner to count with (default: .factory/bin/bsf, then bsf)
  --summary FILE        Use counts already written by \`bsf guardrails summary\`
  --boots N             Boot runs to plan for the runtime part (default 3)
  --boot-usd X          Measured model cost of one boot, when you have it
  --boot-minutes M      Measured Actions minutes of one boot, when you have it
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
  isPrivate,
  planName,
});

let compliance = null;
if (args.compliance) {
  const summary = readSummary(args);
  if (summary === null) die("could not count the guardrail list: run it where `bsf guardrails summary` works, or pass --summary FILE", 2);
  compliance = complianceEstimate({
    summary,
    boots: args.boots,
    bootSeconds: measuredBootSeconds(args.root),
    bootCap: bootCapUsd(args.root),
    bootUsd: args.bootUsd,
    bootMinutes: args.bootMinutes,
  });
}

if (args.json) {
  process.stdout.write(`${JSON.stringify({ repo, ...result, ...(compliance === null ? {} : { compliance }) }, null, 2)}\n`);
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
    gardening                 ${r.runs_per_month.gardening}  (one a night)
    reviews                   ${r.runs_per_month.reviews}

  Model spend                 ${money}
  Actions minutes             ${mins}${
    r.actions_minutes_limit === null
      ? "  (public repo: standard runners are free)"
      : ` (${r.actions_minutes_limit} included)`
  }

  Suggested
    monthly budget            $${r.suggested.monthly_usd}
    nights gardening covers   ${r.suggested.gardening_nights_covered}
    shares                    product ${r.suggested.shares.product_work}% · gardening ${r.suggested.shares.gardening}% · review ${r.suggested.shares.review_and_benchmarks}%
`);
for (const n of r.notes) process.stdout.write(`\n  Note: ${n}\n`);
if (compliance !== null) {
  const c = compliance;
  const sf = c.static_and_formal;
  const rt = c.runtime;
  const minutes = (sec) => `${Math.max(1, Math.round(sec / 60))} minutes`;
  process.stdout.write(`
  Making the code comply (one time)
    checks run by tools       ${c.guardrails.static} static, ${sf.formal_checks} formal: Actions minutes only, no model spend${
      sf.formal_checks > 0 ? `, at most ${sf.actions_minutes_ceiling} minutes for the formal ones` : ""
    }
    rules read by the agent   ${c.prose.rules} rules, ${c.prose.files_to_read} files, ${c.prose.reads} reads, in your own coding session (none of the factory's budget)
    runtime checks            ${rt.checks} checks, ${rt.answers_owed_per_boot} answers owed per boot${
      rt.answers_owed_per_boot === 0
        ? ""
        : `, ${rt.boots_planned} boots planned, each at least ${rt.seconds_per_boot_at_least === null ? "(not measured yet)" : minutes(rt.seconds_per_boot_at_least)}${
            rt.usd === null ? ", cost not measured yet" : `, about $${rt.usd.toFixed(2)} in all`
          }${rt.usd_at_most === null ? "" : `, at most $${rt.usd_at_most.toFixed(2)}`}${rt.actions_minutes === null ? "" : `, about ${rt.actions_minutes} Actions minutes`}`
    }
`);
  for (const n of c.notes) process.stdout.write(`\n  Note: ${n}\n`);
}
process.stdout.write("\nThe dashboard shows real spend from the first run.\n\n");
