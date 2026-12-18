"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useBudget, useFactoryState, usePriceList } from "@/lib/data";
import { spendFromBudget } from "@/lib/spend";
import { billingFromSettings, readSettings } from "@/lib/settings";
import { hasNoDollarCap, NO_DOLLAR_CAP_NOTICE, priceListNotice } from "@bsf/shared";
import { day, dur, formatCost, outcomeName, outcomeTone, pipeName, plural, usd } from "@/lib/view";
import type { DailyPoint } from "@/lib/types";
import { useApp } from "@/components/app";
import { Bar, Loading, Problem } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

/**
 * What the factory spends, against what it may, and what it got for it.
 *
 * Every figure is worked out from the records the factory writes: `state.json` (the last runs and
 * their cost), and `budget.json` (the month's spend, the number the cap is checked against).
 */
export default function Spend() {
  const { client, index, settings, installed, version, factoryState: sharedState, liveStreams } = useApp();
  useTitle("Spend");
  const localFactoryState = useFactoryState(sharedState ? null : client, version);
  const factoryState = sharedState ?? localFactoryState;
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const activeStreams = liveStreams?.state === "ready"
    ? liveStreams.data.filter((d) => d.kind === "work")
    : [];
  const budgetFile = useBudget(client);
  const priceList = usePriceList(client);

  if (factoryState.state === "loading") return <Page><Loading what="the figures" /></Page>;
  if (factoryState.state === "error" && stateDoc === null) return <Page><Problem error={factoryState.error} retry={factoryState.retry} /></Page>;
  const daily = index.state === "ready" ? (index.data?.daily ?? []) : [];
  const monthly = (() => {
    const v = settings.state === "ready" && settings.data !== null ? readSettings(settings.data)["monthly_budget"] : null;
    return typeof v === "number" ? v : 0;
  })();
  const monthSpent = budgetFile.state === "ready" ? spendFromBudget(budgetFile.data?.spent_usd) : null;
  if (stateDoc === null) {
    return (
      <Page>
        <EmptyFactoryNote installed={installed} />
        <p className="all-clear">Spend and budgets show here once the factory has run.</p>
      </Page>
    );
  }
  const sm = stateDoc.metrics;
  const settingsText = settings.state === "ready" ? (settings.data ?? "") : "";
  const configuredBilling = billingFromSettings(settingsText);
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
  // A monthly cap only stops work on API-key plans; on a plan the cost is not real money, so no cap is drawn.
  const capApplies = heroBilling === "api_key";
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
      {hasNoDollarCap(heroBilling) && <p className="muted small">{NO_DOLLAR_CAP_NOTICE}</p>}
      {(() => {
        const note = priceList.state === "ready" ? priceListNotice(priceList.data?.fetched_at) : null;
        return note === null ? null : <p className={note.stale ? "small" : "muted small"} role={note.stale ? "status" : undefined}>{note.text}</p>;
      })()}
      {capApplies && monthly > 0 && monthSpent !== null && (
        <section className="budget-month">
          <h2 className="sect">This month</h2>
          <Bar fraction={monthSpent / monthly} label={`${usd(monthSpent)} of ${usd(monthly)} spent this month`} />
          <p>
            <b>{usd(monthSpent)}</b> of your {usd(monthly)} monthly budget.{" "}
            {monthSpent >= monthly ? "The cap is reached: agent steps stop before they could pass it." : `${usd(monthly - monthSpent)} left.`}
          </p>
        </section>
      )}
      {daily.length > 1 && (
        <section>
          <h2 className="sect">Day by day</h2>
          <Chart daily={daily} budget={capApplies ? monthly : 0} estimate={!capApplies} />
        </section>
      )}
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
function Chart({ daily, budget, estimate }: { daily: readonly DailyPoint[]; budget: number; estimate: boolean }) {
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
      <svg viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label={estimate ? `Estimated pay-per-use value of the runs over ${daily.length} days, about ${usd(total)}. Nothing was charged.` : `Daily spend over ${daily.length} days, ${usd(total)} in all`}>
        {budget > 0 && (
          <>
            <line x1="0" x2={W} y1={H - (budget / top) * H} y2={H - (budget / top) * H} stroke="currentColor" strokeOpacity=".35" strokeDasharray="4 4" />
            <text x={W} y={Math.max(26, H - (budget / top) * H - 4)} textAnchor="end" fontSize="12" fill="currentColor" fillOpacity=".6">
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
      <p className="muted small">{estimate ? "Bars are each day\u2019s estimated pay-per-use value. Your plan includes it, so nothing was charged. The line is the running total." : "Bars are each day\u2019s spend; point at one for the figure. The line is the running total."}</p>
    </div>
  );
}
