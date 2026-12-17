"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useActions, useFactoryState, useRun, useRunFiles, useProofReports, useWorkItems } from "@/lib/data";
import { visibleRuns, type ListedRun } from "@/lib/run-list";
import { costBreakdown, costMismatch } from "@/lib/metrics";
import { ago, clock, costWords, dur, formatCost, outcomeName, pipeName, since, stepName, titleOf, workflowName } from "@/lib/view";
import type { RunFile } from "@/lib/types";
import { useApp, useBilling } from "@/components/app";
import { billingFromSettings } from "@/lib/settings";
import { Evidence, hasEvidence } from "@/components/evidence";
import { RunProofGallery } from "@/components/run-proof-gallery";
import { reportOfRun } from "@/lib/evidence";
import { RunHistory } from "@/components/run-history";
import { LiveRun, PhaseLine, PhaseTimes, StepsAndGates, WorkflowState } from "@/components/run-view";
import { RunActivity } from "@/components/activity";
import { Loading, OutcomeBadge, Out, Problem, Skel } from "@/components/ui";
import { isPausedItem, pausedShort } from "@/lib/paused";
import { PausedCard } from "@/components/paused";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

export default function RunsPage() {
  return (
    <Suspense fallback={<main className="wrap"><Loading what="the runs" /></main>}>
      <Runs />
    </Suspense>
  );
}

function Runs() {
  const params = useSearchParams();
  const id = params.get("id");
  const artifact = params.get("artifact");
  return id === null || id === "" ? <AllRuns /> : <OneRun id={id} highlightArtifact={artifact} />;
}

const FILTERS: readonly { id: string; label: string; fits: (o: string) => boolean }[] = [
  { id: "all", label: "All", fits: () => true },
  { id: "running", label: "In progress", fits: (o) => o === "running" || o === "queued" || o === "needs_info" || o === "in_conversation" },
  { id: "draft_pr", label: "Opened a PR", fits: (o) => o === "draft_pr" || o === "pr_open" },
  { id: "merged", label: "Merged", fits: (o) => o === "merged" || o === "passed" },
  { id: "blocked", label: "Blocked", fits: (o) => o === "blocked" },
  { id: "escalated", label: "Handed to you", fits: (o) => o === "escalated" },
  { id: "failed", label: "Failed", fits: (o) => o === "failed" || o === "cancelled" || o === "stalled" },
  { id: "other", label: "Other", fits: (o) => ["duplicate", "rejected", "no_action", "asked", "talked"].includes(o) },
];

/**
 * Whether a run row has no real time or cost to show.
 *
 * A run that only opened a draft pull request is recorded the moment it opens, before any
 * time or spend is settled, so it would read "1 s, $0.00" while the work behind it took minutes.
 *
 * r: the run row; only its outcome, duration and cost are read.
 */
function unmeasured(r: { outcome: string; duration_sec: number | null; cost: number | null }): boolean {
  return r.outcome === "draft_pr" && (r.duration_sec ?? 0) < 5 && !r.cost;
}

/** Every time the factory worked on something: what it did, how long it took and what it cost. */
function AllRuns() {
  const { client, index, live, stalled, ready, ledger, issues, installed, pendingRequests, version, settings, factoryState: sharedState } = useApp();
  useTitle("Runs");
  const localFactoryState = useFactoryState(sharedState ? null : client, version);
  const factoryState = sharedState ?? localFactoryState;
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const settingsText = settings.state === "ready" ? (settings.data ?? "") : "";
  const configuredBilling = billingFromSettings(settingsText);
  const indexData = index.state === "ready" ? index.data : null;
  const ids = indexData?.recent_runs ?? [];
  const files = useRunFiles(client, ids.slice(0, 50));
  const L = ledger.state === "ready" ? ledger.data : null;
  const issueList = issues.state === "ready" ? issues.data : [];
  // Ledger rows wait until run files have loaded, so a work item is not listed twice.
  const legacyRows = visibleRuns({
    live: live.state === "ready" ? live.data : [],
    stalled,
    files: files.state === "ready" ? files.data : [],
    open: files.state === "loading" ? [] : (L?.open ?? []),
    pending: pendingRequests,
  });
  const legacyRunIds = new Set(legacyRows.map((r) => r.id));
  const stateRows: ListedRun[] = (stateDoc?.recent_runs ?? [])
    .filter((sr) => !legacyRunIds.has(sr.id))
    .map((sr) => ({
      id: sr.id,
      work_item: sr.work_item,
      pipeline: sr.pipeline,
      title: sr.title,
      pr: sr.pr,
      issue: null,
      outcome: sr.outcome === "passed" ? "merged" : sr.outcome,
      started_at: sr.started_at,
      duration_sec: sr.duration_sec,
      cost: sr.cost_usd,
      source: "file" as const,
    }));
  const rows = [...legacyRows, ...stateRows];
  const stateItemById = new Map((stateDoc?.open_items ?? []).map((i) => [i.id, i]));
  const stateRunById = new Map((stateDoc?.recent_runs ?? []).map((sr) => [sr.id, sr]));
  const stateRunByWorkItem = new Map((stateDoc?.recent_runs ?? []).map((sr) => [sr.work_item, sr]));
  const docs = useWorkItems(client, [...new Set(rows.filter((r) => r.source !== "pending").map((r) => r.work_item))]);
  const title = (r: (typeof rows)[number]): string => {
    if (r.title !== undefined && r.title !== "") return r.title;
    const fromStateItem = stateItemById.get(r.work_item);
    if (fromStateItem?.title) return fromStateItem.title;
    const fromStateRun = stateRunByWorkItem.get(r.work_item);
    if (fromStateRun?.title) return fromStateRun.title;
    const doc = docs.state === "ready" ? docs.data[r.work_item] : undefined;
    const iss = r.issue !== undefined && r.issue !== null ? issueList.find((i) => i.number === r.issue) : undefined;
    return titleOf(doc, iss, r.work_item);
  };
  const pipelineOf = (r: (typeof rows)[number]): string => {
    const fromState = stateItemById.get(r.work_item)?.pipeline ?? stateRunByWorkItem.get(r.work_item)?.pipeline;
    return pipeName(fromState ?? r.pipeline);
  };
  // A title is only known once its work item file has arrived; before then the row would show a raw id.
  const titled = ready && docs.state !== "loading";
  const [filter, setFilter] = useState("all");
  const fits = FILTERS.find((f) => f.id === filter)!.fits;
  const shown = rows.filter((r) => fits(r.outcome));

  return (
    <main className="wrap">
      <header className="page-head">
        <h1>Runs</h1>
        <p className="rest">Every time the factory worked on something: what it did, how long it took and what it cost.</p>
      </header>
      {(index.state === "loading" && factoryState.state === "loading") && <Loading what="the runs" />}
      {index.state === "error" && stateDoc === null && <Problem error={index.error} retry={index.retry} />}
      {index.state === "ready" && factoryState.state !== "loading" && indexData === null && L === null && stateDoc === null && pendingRequests.length === 0 && <EmptyFactoryNote installed={installed} />}
      {(indexData !== null || L !== null || stateDoc !== null || pendingRequests.length > 0) && (
        <>
          <div className="toolbar">
            <div className="seg" role="tablist" aria-label="Filter by outcome">
              {FILTERS.map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>
                  {f.label} <span>{rows.filter((r) => f.fits(r.outcome)).length}</span>
                </button>
              ))}
            </div>
          </div>
          {indexData !== null && (indexData.metrics.runs ?? 0) > rows.filter((r) => r.source === "file").length && (
            <p className="muted small">Showing the latest {rows.filter((r) => r.source === "file").length} finished runs of the {indexData.metrics.runs} in the last {indexData.metrics.window_days} days.</p>
          )}
          {filter === "other" && <p className="muted small">Duplicates, requests turned down at triage, and gardening runs that found nothing worth changing.</p>}
          <div className="table runs-t" role="table" aria-label="Runs">
            <div className="tr th" role="row">
              <span role="columnheader">Run</span>
              <span role="columnheader">Outcome</span>
              <span role="columnheader">Kind</span>
              <span role="columnheader">Started</span>
              <span role="columnheader">Took</span>
              <span role="columnheader" className="r">Cost</span>
            </div>
            {shown.map((r) => {
              const rowHref =
                r.source === "file"
                  ? `/runs/?id=${encodeURIComponent(r.id)}`
                  : r.source === "pending" && r.issue != null
                    ? `/request/?issue=${r.issue}&tab=talk`
                    : `/request/?id=${encodeURIComponent(r.work_item)}&tab=${r.step === "talk" || r.step === "brainstorm" ? "talk" : "runs"}`;
              const rowTitle = title(r);
              const waiting = r.outcome === "paused" ? stateItemById.get(r.work_item) : undefined;
              const pausedNote = isPausedItem(waiting) ? pausedShort(waiting, new Date()) : null;
              return (
                <Link className="tr" role="row" key={`${r.source}:${r.id}`} href={rowHref}>
                  <span role="cell" className="t">
                    {titled || r.title !== undefined ? <b title={rowTitle}>{rowTitle}</b> : <Skel size="long" />}
                    <small>
                      {r.issue != null ? `#${r.issue}` : r.id}
                      {r.pr !== null ? `, PR #${r.pr}` : ""}
                      {pausedNote !== null ? ` · ${pausedNote}` : r.reason != null ? ` · ${r.reason}` : r.step !== undefined && !(r.outcome === "paused" && r.step === "paused") ? ` · ${stepName(r.step)}` : ""}
                    </small>
                    {live.state === "ready" && live.data.filter((l) => l.run === r.id).map((l) => <small key={l.run}><PhaseLine live={l} /></small>)}
                  </span>
                  <span role="cell">
                    <OutcomeBadge outcome={r.outcome} pr={r.pr} blocked={docs.state === "ready" ? docs.data[r.work_item]?.blocked : undefined} />
                  </span>
                  <span role="cell">{pipelineOf(r)}</span>
                  <span role="cell">{ago(r.started_at)}</span>
                  <span role="cell" className="nw">{r.outcome === "stalled" ? "Stopped" : unmeasured(r) ? "Not measured" : r.duration_sec === null ? (r.outcome === "running" ? `${since(r.started_at) || "just now"} so far` : "Not running") : dur(r.duration_sec)}</span>
                  <span role="cell" className="r nw">{unmeasured(r) ? "Not measured" : formatCost(r.cost, stateRunById.get(r.id)?.billing_mode ?? (r.outcome === "running" ? configuredBilling : undefined), { compact: true })}</span>
                </Link>
              );
            })}
            {shown.length === 0 && <p className="empty-row">{rows.length === 0 ? "No runs yet. Each run is recorded here when it finishes, with its steps, gates and cost." : "No runs match."}</p>}
          </div>
          <ActionsRuns />
        </>
      )}
    </main>
  );
}

/** The same work as GitHub Actions sees it: where a stuck or failed job is stopped or run again. */
function ActionsRuns() {
  const { client, act, version, held } = useApp();
  const actions = useActions(client, version);
  if (actions.state !== "ready" || actions.data === null || actions.data.runs.length === 0) return null;
  const all = actions.data.runs.filter((r) => /factory-/.test(r.path ?? r.name)).slice(0, 30);
  // Consecutive runs of one workflow with the same result read as one row, "Merge x 5", newest first.
  const runs: { run: (typeof all)[number]; count: number }[] = [];
  for (const r of all) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.run.name === r.name && last.run.status === r.status && last.run.conclusion === r.conclusion) last.count += 1;
    else runs.push({ run: r, count: 1 });
  }
  if (runs.length === 0) return null;
  return (
    <section>
      <h2 className="sect">
        On GitHub Actions <span className="muted">the factory&rsquo;s workflow runs, newest first</span>
      </h2>
      <div className="table wf-t" role="table" aria-label="Workflow runs">
        {runs.slice(0, 15).map(({ run: r, count }) => (
          <div className="tr" role="row" key={r.id}>
            <span role="cell" className="t">
              <b>{workflowName(r.path ?? r.name)}{count > 1 ? ` × ${count}` : ""}</b>
              <small>
                {r.event.replace(/_/g, " ")}, {ago(r.created_at)}
                {r.head_branch != null && r.head_branch !== "main" ? `, ${r.head_branch}` : ""}
              </small>
            </span>
            <span role="cell" className="wf-state">
              {held(`run-cancel:${r.id}`) ? <span className="pill">Cancelling…</span> : <WorkflowState run={r} />}
            </span>
            <span role="cell" className="r">
              {r.status !== "completed" && (
                <button className="btn small" type="button" disabled={held(`run-cancel:${r.id}`)} onClick={() => void act(() => client.cancelWorkflowRun(r.id), "Cancelling. What it spent so far is still counted.", `run-cancel:${r.id}`)}>
                  {held(`run-cancel:${r.id}`) ? "Cancelling…" : "Cancel"}
                </button>
              )}
              {r.conclusion === "failure" && (
                <button className="btn small" type="button" disabled={held(`run-rerun:${r.id}`)} onClick={() => void act(() => client.rerunFailedJobs(r.id), "Re-running the failed jobs.", `run-rerun:${r.id}`)}>
                  {held(`run-rerun:${r.id}`) ? "Re-running…" : "Re-run failed jobs"}
                </button>
              )}
              <Out href={r.html_url}>Log</Out>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** `builder · attempt 2` as the steps above name it. */
function costLabel(label: string): string {
  const [role = "", attempt] = label.split(" · attempt ");
  return `${stepName(role)}${Number(attempt ?? 1) > 1 ? `, try ${attempt}` : ""}`;
}

function OneRun({ id, highlightArtifact }: { readonly id: string; readonly highlightArtifact?: string | null }) {
  const billing = useBilling();
  const { client, live, stalled, repo, version } = useApp();
  const factoryState = useFactoryState(client, version);
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const run = useRun(client, id);
  const goingLive = live.state === "ready" ? live.data.find((l) => l.run === id) : undefined;
  // A run with a finished record is over, whatever a leftover live file says.
  const going = run.state === "ready" && run.data !== null ? undefined : goingLive;
  const stoppedLive = stalled.find((l) => l.run === id);
  const wi = run.state === "ready" && run.data !== null ? run.data.work_item : (going?.work_item ?? stoppedLive?.work_item ?? null);
  const docs = useWorkItems(client, wi === null ? [] : [wi]);
  const doc = wi === null || docs.state !== "ready" ? undefined : docs.data[wi];
  const waitingItem = wi === null ? undefined : stateDoc?.open_items.find((i) => i.id === wi);
  const proof = useProofReports(client, wi);

  if (run.state === "loading") return <main className="wrap"><Link className="back" href="/runs/">All runs</Link><Loading what="the run" /></main>;
  if (run.state === "error") return <main className="wrap"><Problem error={run.error} retry={run.retry} /></main>;
  const r: RunFile | null = run.data;
  if (r === null && going === undefined && stoppedLive === undefined) {
    return (
      <main className="wrap">
        <Link className="back" href="/runs/">All runs</Link>
        <header className="page-head">
          <h1>No record for that run</h1>
          <p className="rest">Either the id is wrong, or the run hasn&rsquo;t finished: a run&rsquo;s record is written once, at its end.</p>
        </header>
      </main>
    );
  }
  const stateTitle =
    stateDoc?.recent_runs.find((sr) => sr.id === id)?.title ??
    (wi !== null ? stateDoc?.open_items.find((i) => i.id === wi)?.title : undefined);
  const title = stateTitle ?? titleOf(doc, undefined, wi ?? id);
  const isRunV2 = r !== null && (!Array.isArray(r.steps) || !Array.isArray(r.gates));
  const v2Gates = isRunV2 && r !== null && r.gates && typeof r.gates === "object" && !Array.isArray(r.gates)
    ? (r.gates as unknown as Record<string, string>)
    : null;
  const gap = r === null ? null : costMismatch(r);
  const cost = r === null ? null : costBreakdown(r);
  // Model and token columns only appear when at least one step recorded them;
  // a column of "Not recorded" says less than the one line under the table.
  const detailed = cost !== null && cost.rows.some((c) => c.model !== null || c.tokensIn !== null);

  return (
    <main className="wrap">
      <Link className="back" href="/runs/">All runs</Link>
      <header className="req-head">
        <div className="where">
          <OutcomeBadge outcome={r?.outcome ?? (stoppedLive !== undefined ? "stalled" : "running")} pr={r?.pr} blocked={doc?.blocked} />
          <span>{pipeName(r?.pipeline ?? going?.pipeline)}</span>
          <span>{id}</span>
        </div>
        <h1>{title}</h1>
      </header>
      <div className="req-cols">
        <div className="req-main">
          {going !== undefined && <LiveRun live={going} />}
          {r?.outcome === "paused" && (isPausedItem(waitingItem)
            ? <PausedCard id={waitingItem.id} pipeline={waitingItem.pipeline} paused={waitingItem.paused} updated_at={waitingItem.updated_at} />
            : <p className="rest">This run stopped because a usage limit was reached. The factory carried on from where it left off afterwards.</p>)}
          {r !== null && (
            <>
              {r.summary !== undefined && <p className="rest">{r.summary}</p>}
              {!isRunV2 && (
                <>
                  <h2 className="sect">Steps and gates</h2>
                  <StepsAndGates run={r} />
                  <PhaseTimes run={r} />
                  <h2 className="sect">What each step did</h2>
                  <RunActivity client={client} run={r} />
                </>
              )}
              {isRunV2 && v2Gates && (
                <>
                  <h2 className="sect">Checks &amp; verification</h2>
                  <div className="chat-gate-row">
                    {(["static", "formal", "prose", "verifier"] as const).map((k) => {
                      const v = v2Gates[k] ?? "skip";
                      const lbl = k === "static" ? "Static" : k === "formal" ? "Formal" : k === "prose" ? "Prose" : "Independent verifier";
                      const val = v === "pass" ? "Passed" : v === "fail" ? "Failed" : v === "blocked" ? "Blocked" : "Skipped";
                      return <span key={k} className={`chat-gate g-${v}`}>{lbl}: {val}</span>;
                    })}
                  </div>
                </>
              )}
              <RunHistory run={r} title={title} />
              <RunProofGallery client={client} attempts={r.attempts} highlightArtifact={highlightArtifact} />
              {proof.state === "ready" &&
                proof.data.filter((p) => reportOfRun(r, p.role, p.report) && hasEvidence(p.report)).map((p) => (
                  <div key={p.role}>
                    <h2 className="sect">{p.role === "verifier" ? "What the verifier saw" : p.role === "builder" ? "What the builder showed" : "What the hardener showed"}</h2>
                    <Evidence client={client} report={p.report} />
                  </div>
                ))}
              {cost !== null && cost.rows.length > 0 && (
                <>
                  <h2 className="sect">{billing === "api_key" ? "What it cost" : "What it used"}</h2>
                  <div className={`table cost-t${detailed ? "" : " plain"}`} role="table" aria-label="Cost by step">
                    <div className="tr th" role="row">
                      <span role="columnheader">Step</span>
                      {detailed && <span role="columnheader">Model</span>}
                      {detailed && <span role="columnheader">Tokens</span>}
                      <span role="columnheader" className="r">Cost</span>
                    </div>
                    {cost.rows.map((c, i) => (
                      <div className="tr" role="row" key={i}>
                        <span role="cell">{costLabel(c.label)}</span>
                        {detailed && (
                          <span role="cell" className={c.model === null ? "muted" : undefined}>
                            {c.model === null ? "Not recorded" : c.model.replace(/^claude-/, "")}
                          </span>
                        )}
                        {detailed && (
                          <span role="cell" className={c.tokensIn === null ? "muted" : undefined}>
                            {c.tokensIn === null || c.tokensOut === null
                              ? "Not recorded"
                              : `${c.tokensIn.toLocaleString("en-US")} in, ${c.tokensOut.toLocaleString("en-US")} out`}
                          </span>
                        )}
                        <span role="cell" className={c.costUsd === null ? "r muted" : "r"}>
                          {c.costUsd === null ? "Not recorded" : costWords(c.costUsd, billing)}
                        </span>
                      </div>
                    ))}
                  </div>
                  {!detailed && <p className="muted small">The model and token counts were not recorded for these steps, so they are left out rather than guessed. Only what each step cost was measured.</p>}
                  {gap !== null && <p className="muted small">The steps add up to {costWords(r.cost_usd - gap, billing)}, but the run recorded {costWords(r.cost_usd, billing)}. The run&rsquo;s own figure is used everywhere, so a step whose cost was never recorded doesn&rsquo;t vanish from the totals.</p>}
                </>
              )}
              {(r.artifacts?.expiring?.length ?? 0) > 0 && (
                <>
                  <h2 className="sect">Logs and video on GitHub</h2>
                  <ul className="plain-list">
                    {(r.artifacts?.expiring ?? []).map((a) => (
                      <li key={a.artifact_id}>
                        {a.kind}, artifact {a.artifact_id}
                        {a.expires_at !== undefined && (Date.parse(a.expires_at) < Date.now() ? ", expired" : `, kept until ${clock(a.expires_at)}`)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
        <aside className="details" aria-label="Details">
          <dl>
            <dt>For</dt>
            <dd>{wi !== null ? <Link href={`/request/?id=${encodeURIComponent(wi)}`}>{title}</Link> : title}</dd>
            {r !== null && (
              <>
                <dt>Outcome</dt>
                <dd>{outcomeName(r.outcome)}</dd>
                <dt>Started</dt>
                <dd>{clock(r.started_at)}</dd>
                <dt>Ended</dt>
                <dd>
                  {r.ended_at != null ? `${clock(r.ended_at)}${dur(r.duration_sec) ? `, after ${dur(r.duration_sec)}` : ""}` : "Still running"}
                </dd>
                <dt>Cost</dt>
                <dd>{formatCost(r.cost_usd, (r as unknown as { billing_mode?: string }).billing_mode)}</dd>
                <dt>Done by</dt>
                <dd>
                  {(r as unknown as { harness_driver?: string }).harness_driver
                    ? String((r as unknown as { harness_driver?: string }).harness_driver).replace(/-/g, " ")
                    : r.actor
                      ? (r.actor.kind === "agent" ? (r.actor.harness ?? "an agent").replace(/-/g, " ") : (r.actor.login ?? "a person"))
                      : "Factory agent"}
                </dd>
                {r.pr != null && (
                  <>
                    <dt>Pull request</dt>
                    <dd>
                      <Out href={`https://github.com/${repo}/pull/${r.pr}`}>#{r.pr}</Out>
                    </dd>
                  </>
                )}
                {(r.artifacts?.stored?.length ?? 0) > 0 && (
                  <>
                    <dt>Proof kept</dt>
                    <dd>{r.artifacts?.stored?.length} files</dd>
                  </>
                )}
              </>
            )}
          </dl>
          <p className="ids">{id}</p>
        </aside>
      </div>
    </main>
  );
}
