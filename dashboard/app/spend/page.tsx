"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useBudget, useFactoryState, useRecentStepRecords, useRunFiles, useWorkItems } from "@/lib/data";
import { budgetRunsOutDay, cycleStats, failedAttempts, hardeningOutcomes, headlineSpend, paceSentence,minutesFromSteps, oneTimeSetupUsd, totalFromBudget, spendAsideFromSetup, spendFromBudget, spendFromSteps, spentTotalFromSteps } from "@/lib/spend";
import { projectToMonthEnd, budgetUse } from "@/lib/metrics";
import { readSettings } from "@/lib/settings";
import { day, dur, formatCost, outcomeName, outcomeTone, pct, pipeName, plural, titleOf, usd } from "@/lib/view";
import type { DailyPoint } from "@/lib/types";
import { useApp } from "@/components/app";
import { Bar, BreakerNote, Loading, Problem } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

/** What the factory spends, against what it may, and what it got for it. */
/** How many merges it takes before "merged with no edits" is a rate worth quoting rather than one example. */
const MIN_MERGES_FOR_RATE = 5;

export default function Spend() {
  const { client, index, settings, installed, version, factoryState: sharedState, liveStreams } = useApp();
  useTitle("Spend");
  const localFactoryState = useFactoryState(sharedState ? null : client, version);
  const factoryState = sharedState ?? localFactoryState;
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const activeStreams = liveStreams?.state === "ready"
    ? liveStreams.data.filter((d) => d.kind === "work")
    : [];
  const ids = index.state === "ready" ? (index.data?.recent_runs ?? []) : [];
  const budgetFile = useBudget(client);
  const runs = useRunFiles(client, ids.slice(0, 60));
  const top = runs.state === "ready" ? [...runs.data].sort((a, b) => b.cost_usd - a.cost_usd).slice(0, 6) : [];
  const steps = useRecentStepRecords(client, 60);
  const hardeningRuns = runs.state === "ready" ? hardeningOutcomes(runs.data) : [];
  const docs = useWorkItems(client, [...top.map((r) => r.work_item), ...hardeningRuns.map((h) => h.workItem)]);

  if (index.state === "loading" && factoryState.state === "loading") return <Page><Loading what="the figures" /></Page>;
  if (index.state === "error" && stateDoc === null) return <Page><Problem error={index.error} retry={index.retry} /></Page>;
  const data = index.state === "ready" ? index.data : null;
  if (stateDoc !== null) {
    const sm = stateDoc.metrics;
    const settingsText = settings.state === "ready" ? (settings.data ?? "") : "";
    const configuredBilling: "subscription" | "credits" | "api_key" =
      /\bauth:\s*["']?subscription["']?/m.test(settingsText)
        ? "subscription"
        : /\bdriver:\s*["']?copilot["']?/m.test(settingsText) && !/\bauth:\s*["']?api_key["']?/m.test(settingsText)
          ? "credits"
          : "api_key";
    const openById = new Map(stateDoc.open_items.map((item) => [item.id, item]));
    const liveRows = activeStreams
      .filter((d) => !stateDoc.recent_runs.some((r) => r.id === d.id))
      .map((d) => {
        const wi = d.work_item ?? d.id;
        return {
          id: d.id,
          work_item: wi,
          pipeline: openById.get(wi)?.pipeline ?? "product_work",
          title: openById.get(wi)?.title ?? wi,
          pr: openById.get(wi)?.pr ?? null,
          outcome: "running" as const,
          cost_usd: d.spent_usd,
          harness_driver: undefined as string | undefined,
          billing_mode: configuredBilling,
        };
      });
    const allRunRows = [...liveRows, ...stateDoc.recent_runs];
    const recentByCost = [...allRunRows].sort((a, b) => b.cost_usd - a.cost_usd).slice(0, 10);
    const liveSpent = liveRows.reduce((sum, r) => sum + r.cost_usd, 0);
    const combinedCost = Math.round((sm.total_cost_usd_30d + liveSpent) * 100) / 100;
    const totalRuns = sm.runs_30d + liveRows.length;
    const allSubscription =
      configuredBilling === "subscription" ||
      (allRunRows.length > 0 && allRunRows.every((r) => r.billing_mode === "subscription"));
    const allCredits =
      configuredBilling === "credits" ||
      (allRunRows.length > 0 && allRunRows.every((r) => r.billing_mode === "credits"));
    const heroBilling = allSubscription ? "subscription" : allCredits ? "credits" : "api_key";
    const avgLabel = sm.runs_30d > 0 && sm.avg_duration_sec_30d > 0 ? ` · avg ${dur(sm.avg_duration_sec_30d)}` : "";
    return (
      <Page money>
        <section className="money-hero">
          <div>
            <div className="big">
              {heroBilling === "subscription"
                ? "Included"
                : heroBilling === "credits"
                  ? "Copilot credits"
                  : usd(combinedCost)}
              <small>
                {heroBilling === "subscription"
                  ? combinedCost > 0
                    ? `covered by your subscription · ~${usd(combinedCost)} API-equivalent in the last 30 days`
                    : "covered by your connected harness subscription"
                  : heroBilling === "credits"
                    ? combinedCost > 0
                      ? `covered by Copilot credits · ~${usd(combinedCost)} API-equivalent in the last 30 days`
                      : "covered by your Copilot credits"
                    : "spent in the last 30 days"}
              </small>
            </div>
            <p className="hero-line">
              {plural(totalRuns, "run")}
              {liveRows.length > 0 ? ` (${liveRows.length} active)` : ""}
              {" · "}
              {plural(sm.merged_30d, "merged PR")}
              {avgLabel}
            </p>
          </div>
        </section>
        {recentByCost.length > 0 && (
          <>
            <h2 className="sect">Recent runs by cost</h2>
            <div className="table cost-t" role="table" aria-label="Recent runs by cost">
              <div className="tr th" role="row">
                <span role="columnheader">Run</span>
                <span role="columnheader">Kind</span>
                <span role="columnheader">Outcome</span>
                <span role="columnheader" className="r">Cost</span>
              </div>
              {recentByCost.map((r) => {
                const href = r.outcome === "running"
                  ? `/request/?id=${encodeURIComponent(r.work_item)}&tab=runs`
                  : `/runs/?id=${encodeURIComponent(r.id)}`;
                const rowBilling = r.billing_mode ?? configuredBilling;
                return (
                  <Link key={r.id} className="tr" role="row" href={href}>
                    <span role="cell" className="t"><b>{r.title}</b><small>{r.pr ? `PR #${r.pr}` : r.id}{r.harness_driver ? ` · ${r.harness_driver}` : ""}</small></span>
                    <span role="cell">{pipeName(r.pipeline)}</span>
                    <span role="cell"><span className={`badge ${outcomeTone(r.outcome)}`}>{outcomeName(r.outcome)}</span></span>
                    <span role="cell" className="r nw">{formatCost(r.cost_usd, rowBilling, { compact: true })}</span>
                  </Link>
                );
              })}
            </div>
          </>
        )}
      </Page>
    );
  }
  if (data === null) {
    return (
      <Page>
        <EmptyFactoryNote installed={installed} />
        <p className="all-clear">Spend, budgets and how often its work merged without your edits show here once the factory has run.</p>
      </Page>
    );
  }
  const m = data.metrics;
  const month = new Date().toISOString().slice(0, 7);
  // budget.json is the factory's own total, including setup. Step files are
  // only read for index.recent_runs, and that list is often empty.
  const budgetDoc = budgetFile.state === "ready" ? budgetFile.data : null;
  const budgetSpent = budgetFile.state === "ready" ? spendFromBudget(budgetDoc?.spent_usd) : null;
  const stepsReady = ids.length > 0 && steps.state === "ready" && steps.data.length > 0;
  const pendingBudget = ids.length === 0 && budgetFile.state === "loading";
  const choice = pendingBudget
    ? null
    : headlineSpend({
        budgetSpent,
        stepSpent: stepsReady ? spendFromSteps(steps.data, month) : null,
        recentRunIds: ids,
        indexSpent: m.spend_usd ?? 0,
      });
  const spent = choice?.amount ?? 0;
  const billedMinutes = steps.state === "ready" ? minutesFromSteps(steps.data, month) : 0;
  // The typical time and the slowest-one-in-ten come from the same runs, in one place.
  const stats = runs.state === "ready" ? cycleStats(runs.data) : null;
  const cycle = runs.state === "ready" ? (stats?.medianSec ?? null) : (m.cycle_time_p50_sec ?? null);
  const slowest = runs.state === "ready" ? (stats?.p90Sec ?? null) : (m.cycle_time_p90_sec ?? null);
  const lost = runs.state === "ready" ? failedAttempts(runs.data) : { top: [], count: 0, lostUsd: 0 };
  const now = new Date();
  const dayOfMonth = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  const setupUsd = oneTimeSetupUsd(budgetDoc?.spent_usd);
  const sinceSetup = choice === null ? 0 : spendAsideFromSetup(spent, setupUsd);
  const paceBasis = setupUsd > 0 ? sinceSetup : spent;
  const projected = choice === null ? null : projectToMonthEnd(paceBasis, now);
  const read = settings.state === "ready" && settings.data !== null ? readSettings(settings.data) : null;
  const num = (k: string): number => (typeof read?.[k] === "number" ? read[k] : 0);
  // The index may not carry a budget; the setting on the Factory page always does.
  const indexBudget = m.budget_usd ?? 0;
  const monthly = typeof read?.["monthly_budget"] === "number" ? read["monthly_budget"] : indexBudget;
  const budget = indexBudget > 0 ? indexBudget : monthly;
  const overBudget = projected !== null && projected.known && budget > 0 && projected.value > budget;
  const runsOutDay = overBudget && choice !== null ? budgetRunsOutDay(paceBasis, spent, budget, dayOfMonth, daysInMonth) : null;
  const budgetTotal = budgetFile.state === "ready" ? totalFromBudget(budgetDoc?.spent_usd) : undefined;
  const stepTotal = stepsReady ? spentTotalFromSteps(steps.data, month) : undefined;
  const hardStopPct = num("product_work_hard_stop_pct") || 110;
  const use = read === null ? [] : budgetUse({ ...data, metrics: { ...data.metrics, budget_usd: monthly } }, monthly, hardStopPct, budgetTotal ?? stepTotal);
  const merged = m.merged ?? 0;
  const kindTotal = Object.values(m.by_pipeline ?? {}).reduce((n, v) => n + (v.spend_usd ?? 0), 0);
  const clean = m.automation_rate === undefined ? null : Math.round(merged * m.automation_rate);

  return (
    <Page money>
      <section className="money-hero">
        <div>
          <div className="big">
            {choice === null ? <Loading what="what was spent" /> : usd(spent)}
            <small>{budget > 0 ? `of your ${usd(budget)} monthly budget` : "spent this month"}</small>
          </div>
          <p className="hero-line">
            {setupUsd > 0 ? `${usd(sinceSetup)} since setup, ${usd(setupUsd)} setup` : "Spent on models this month"}
            {budget > 0 ? `, hard stop at ${usd(budget)}` : ""}
          </p>
          {choice !== null && budget > 0 && (
            <div className="budget">
              <Bar size="big" fraction={spent / budget} mark={dayOfMonth / daysInMonth} label={`${pct(spent / budget)} of the budget used, ${pct(dayOfMonth / daysInMonth)} of the month gone`} />
              <div className="legend">
                <span>Start of the month</span>
                <span>Today, day {dayOfMonth}</span>
                <span>Day {daysInMonth}</span>
              </div>
            </div>
          )}
          {projected !== null && projected.known && (
            <p className="pace">
              {overBudget ? paceSentence(true, runsOutDay, "") : <>At this pace the month ends near <b>{usd(projected.value)}</b>.</>}
              {overBudget && lost.count > 0 && (
                <>
                  {" "}The main reason is {plural(lost.count, "failed attempt")}, {usd(lost.lostUsd)}:{" "}
                  {lost.top.map((r, i) => (
                    <span key={r.id}>
                      {i > 0 ? ", " : ""}
                      <Link href={`/runs/?id=${encodeURIComponent(r.id)}`}>{usd(r.cost_usd)}</Link>
                    </span>
                  ))}
                  {lost.count > lost.top.length ? " and others" : ""}.
                </>
              )}
            </p>
          )}
          {lost.count > 0 && (
            <p className="pace lost-line">
              <b>{usd(lost.lostUsd)}</b> lost to {plural(lost.count, "failed attempt")}: money that bought no change.
            </p>
          )}
          <details className="how">
            <summary>How this is counted</summary>
            <p>
              Spent on models this month, including steps still running.
              {setupUsd > 0 && (
                <>
                  {" "}
                  <b>{usd(setupUsd)}</b> of that was one-time setup. It paid for building the private copy of the app. It will not repeat, and it does not come out of product work, gardening, or reviews. <b>{usd(sinceSetup)}</b> is the factory working since then.
                </>
              )}
              {setupUsd > 0 && projected !== null && projected.known && <> The pace uses the work since setup, not the setup charge.</>}
              {" "}The budget is a hard stop: runs end before they would pass it.
            </p>
          </details>
          <p className="muted small">
            <Link href="/factory/#settings">Change the budget</Link>
          </p>
        </div>
        <dl className="hero-stats">
          <div>
            <dt>{merged > 0 && m.automation_rate !== undefined && merged < MIN_MERGES_FOR_RATE ? "Merged with no edits, so far" : "Merged with no edits"}</dt>
            <dd>{merged === 0 ? "None yet" : m.automation_rate === undefined ? "Not measured yet" : merged < MIN_MERGES_FOR_RATE ? `${clean ?? 0} of ${merged}` : pct(m.automation_rate)}</dd>
          </div>
          <div>
            <dt>Merged, last {m.window_days} days</dt>
            <dd>{merged}</dd>
          </div>
          <div>
            <dt>Spent per merge</dt>
            <dd title="Everything the factory spent on runs in these days, including failed attempts, divided by the changes that merged">{merged > 0 && (m.spend_usd ?? 0) > 0 ? usd((m.spend_usd ?? 0) / merged) : "None yet"}</dd>
          </div>
        </dl>
      </section>

      <div className="cols">
        <div className="main-col">
          {(data.daily?.length ?? 0) > 1 && <Chart daily={data.daily ?? []} budget={budget} />}
          <h2 className="sect">Most expensive runs</h2>
          {runs.state === "loading" && <Loading what="the runs" />}
          {top.length > 0 && (
            <div className="table cost-t" role="table" aria-label="Most expensive runs">
              {top.map((r) => (
                <Link className="tr" role="row" key={r.id} href={`/runs/?id=${encodeURIComponent(r.id)}`}>
                  <span role="cell" className="t">
                    <b>{titleOf(docs.state === "ready" ? docs.data[r.work_item] : undefined, undefined, r.work_item)}</b>
                    <small>{outcomeName(r.outcome)}</small>
                  </span>
                  <span role="cell">{pipeName(r.pipeline)}</span>
                  <span role="cell" className="nw">{unmeasured(r) ? "Not measured" : dur(r.duration_sec)}</span>
                  <span role="cell" className="r nw">{unmeasured(r) ? "Not measured" : usd(r.cost_usd)}</span>
                </Link>
              ))}
            </div>
          )}
          {runs.state === "ready" && top.length === 0 && <p className="muted">No runs recorded yet.</p>}
        </div>
        <aside className="rail">
          <section>
            <h2 className="part">By kind of work</h2>
            <BreakerNote breaker={m.hardening_breaker} />
            {hardeningRuns.length > 0 && (
              <div className="hardening-bought">
                <h3 className="sub">What hardening bought</h3>
                <ul className="plain-list">
                  {hardeningRuns.map((h) => (
                    <li key={h.id}>
                      <Link href={`/runs/?id=${encodeURIComponent(h.id)}`}>{titleOf(docs.state === "ready" ? docs.data[h.workItem] : undefined, undefined, h.workItem)}</Link>
                      <small className="muted"> {usd(h.costUsd)}: {h.outcome}</small>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {kindTotal > 0 && Math.abs(kindTotal - spent) > 0.005 && (
              <p className="muted small">
                {usd(kindTotal)} of the {usd(spent)} is tied to a run in the last {m.window_days} days. The rest is {unattributed(spent, kindTotal, setupUsd)}.
              </p>
            )}
            {Object.entries(m.by_pipeline ?? {}).map(([k, v]) => (
              <div className="lane-r" key={k}>
                <span>
                  {pipeName(k)}
                  {v.paused === true && <span className="warn"> paused</span>}
                </span>
                <b>{usd(v.spend_usd)}</b>
                <span className="bar">
                  <i style={{ width: `${spent === 0 ? 0 : ((v.spend_usd ?? 0) / spent) * 100}%` }} />
                </span>
                <small>
                  {v.merged ?? 0} of {plural(v.runs ?? 0, "run")} merged{v.actions_minutes !== undefined ? `, ${v.actions_minutes.toLocaleString("en-US")} Actions minutes` : ""}
                </small>
              </div>
            ))}
          </section>
          {use.length > 0 && (
            <section>
              <h2 className="part">Against the monthly budget</h2>
              {use.map((u) => (
                <div className="lane-r" key={u.label}>
                  <span>{u.label === "everything" ? "Everything" : `Product work and conflict fixes (${hardStopPct}% grace)`}</span>
                  <b>
                    {usd(u.spentUsd)} <span className="muted">of {usd(u.allowanceUsd)}</span>
                  </b>
                  <span className={u.fraction >= 1 ? "bar over" : "bar"}>
                    <i style={{ width: `${Math.min(1, u.fraction) * 100}%` }} />
                  </span>
                  {u.paused && <small className="warn">Paused until next month: this is used up.</small>}
                </div>
              ))}
              {setupUsd > 0 && (
                <div className="lane-r">
                  <span>One-time setup</span>
                  <b>{usd(setupUsd)}</b>
                  <small>Building the private copy. Outside the monthly budget, and it will not repeat.</small>
                </div>
              )}
            </section>
          )}
          <section>
            <h2 className="part">Other numbers</h2>
            <dl className="kv">
              {cycle !== null && (
                <>
                  <dt>Typical request to PR</dt>
                  <dd>{dur(cycle)}</dd>
                </>
              )}
              {billedMinutes > 0 && (
                <>
                  <dt>Actions minutes billed</dt>
                  <dd>{Math.round(billedMinutes).toLocaleString("en-US")}</dd>
                </>
              )}
              {slowest !== null && (
                <>
                  <dt>Slowest one in ten</dt>
                  <dd>over {dur(slowest)}</dd>
                </>
              )}
              <dt>Runs</dt>
              <dd>
                {m.runs}, {merged} merged{m.escalated !== undefined ? `, ${m.escalated} handed to a person` : ""}
              </dd>
              {m.revert_rate !== undefined && (
                <>
                  <dt>Reverted later</dt>
                  <dd>{pct(m.revert_rate, 1)}</dd>
                </>
              )}
              {m.human_interactions_per_pr != null && (
                <>
                  <dt>Corrections per PR</dt>
                  <dd>{m.human_interactions_per_pr.toFixed(1)}</dd>
                </>
              )}
              {m.actions_minutes !== undefined && (
                <>
                  <dt>Actions minutes</dt>
                  <dd>
                    {m.actions_minutes.toLocaleString("en-US")}
                    {m.actions_minutes_limit != null ? ` of ${m.actions_minutes_limit.toLocaleString("en-US")} free` : ""}
                  </dd>
                </>
              )}
            </dl>
            <p className="muted small">Over the last {m.window_days} days.</p>
          </section>
        </aside>
      </div>
    </Page>
  );
}

/** What the money not tied to a run was: setup when setup explains it, and anything no recorded run in the window accounts for. */
function unattributed(spent: number, tied: number, setup: number): string {
  const gap = Math.max(0, spent - tied);
  if (setup > 0 && Math.abs(gap - setup) <= 0.01) return "one-time setup";
  const other = Math.max(0, gap - setup);
  if (other <= 0.005) return "one-time setup";
  const what = "from earlier in the month, or from steps that stopped before their run was recorded";
  return setup > 0 ? `${usd(setup)} of one-time setup and ${usd(other)} ${what}` : `${usd(other)} ${what}`;
}

/**
 * Whether a run has no real time or cost to show.
 *
 * A run that only opened a draft pull request is recorded the moment it opens, before time and
 * spend are settled, so it would read "1 s, $0.00".
 *
 * r: a run file; only its outcome, duration and cost are read.
 */
function unmeasured(r: { outcome: string; duration_sec?: number | undefined; cost_usd: number }): boolean {
  return r.outcome === "draft_pr" && (r.duration_sec ?? 0) < 5 && r.cost_usd === 0;
}

/** The page frame. The heading is always drawn, so the page never opens with a bare spinner. */
function Page({ children }: { children: ReactNode; money?: boolean }) {
  return (
    <main className="wrap">
      <header className="page-head">
        <h1>Spend</h1>
        <p className="rest">What the factory spends, against what it may, and what it got for it.</p>
      </header>
      {children}
    </main>
  );
}

/** Each day's spend as a bar, and the running total as a line against the budget at the top. */
function Chart({ daily, budget }: { daily: readonly DailyPoint[]; budget: number }) {
  const W = 720;
  const H = 180;
  const bw = W / daily.length;
  const max = Math.max(0.01, ...daily.map((d) => d.spend_usd ?? 0));
  const total = daily.reduce((n, d) => n + (d.spend_usd ?? 0), 0);
  const top = Math.max(budget, total, 0.01);
  let run = 0;
  const line = daily
    .map((d, i) => {
      run += d.spend_usd ?? 0;
      return `${((i + 0.5) * bw).toFixed(1)},${(H - (run / top) * H).toFixed(1)}`;
    })
    .join(" ");
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label={`Daily spend over ${daily.length} days, ${usd(total)} in all`}>
        {budget > 0 && (
          <>
            <line x1="0" x2={W} y1={H - (budget / top) * H} y2={H - (budget / top) * H} stroke="currentColor" strokeOpacity=".35" strokeDasharray="4 4" />
            <text x={W} y={Math.max(12, H - (budget / top) * H - 4)} textAnchor="end" fontSize="12" fill="currentColor" fillOpacity=".6">
              {usd(budget)} budget
            </text>
          </>
        )}
        {daily.map((d, i) => {
          const h = ((d.spend_usd ?? 0) / max) * H * 0.55;
          return (
            <rect key={d.date} x={i * bw + 2} y={H - h} width={Math.max(1, bw - 4)} height={h} rx="2" fill="currentColor" fillOpacity=".22">
              <title>{`${day(d.date)}: ${usd(d.spend_usd)}, ${d.merged ?? 0} merged, ${d.runs ?? 0} runs`}</title>
            </rect>
          );
        })}
        <polyline points={line} fill="none" stroke="var(--you)" strokeWidth="2.5" strokeLinejoin="round" />
        <text x="0" y={H + 20} fontSize="12" fill="currentColor" fillOpacity=".6">
          {day(daily[0]?.date)}
        </text>
        <text x={W} y={H + 20} fontSize="12" textAnchor="end" fill="currentColor" fillOpacity=".6">
          {day(daily[daily.length - 1]?.date)}
        </text>
      </svg>
      <p className="muted small">Bars are each day&rsquo;s spend; point at one for the figure. The line is the running total.</p>
    </div>
  );
}
