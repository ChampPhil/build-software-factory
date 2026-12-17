"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useFactoryState } from "@/lib/data";
import { blockedRows, sourceOfStateItem } from "@/lib/request-rows";
import { PIPE, REQUEST_FILTERS, ago, pipeName, sortRequests, SOURCE, type RequestFilter } from "@/lib/view";
import { useApp } from "@/components/app";
import { PhaseLine } from "@/components/run-view";
import { Badge, Loading, Problem, Skel } from "@/components/ui";
import { useTitle } from "@/components/title";
import { ContinueNow } from "@/components/paused";
import { pausedShort } from "@/lib/paused";
import { EmptyFactoryNote } from "@/components/empty-factory";

/** Everything the factory has been asked to do, whatever it came in as. */
export default function Requests() {
  const { client, ledger, installed, pendingRequests, signals, ready, requests, requestsReady, live, version, act, ask, held } = useApp();
  useTitle("Requests");
  const factoryState = useFactoryState(client, version);
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const L = ledger.state === "ready" ? ledger.data : null;
  // The nav number counts these same rows with the same rule (lib/request-rows).
  const all = requests;
  const stateSourceById = new Map((stateDoc?.open_items ?? []).map((item) => [item.id, sourceOfStateItem(item)]));
  const stuck = blockedRows(all, signals).filter((r) => !held(`dropped:${r.id}`) && !held(`retry:${r.id}`));
  const [filter, setFilter] = useState<RequestFilter>("open");
  useEffect(() => {
    const qf = new URLSearchParams(window.location.search).get("filter");
    if (qf && REQUEST_FILTERS.some((f) => f.id === qf)) setFilter(qf as RequestFilter);
  }, []);
  const [pipe, setPipe] = useState("all");
  const [q, setQ] = useState("");
  // Titles come from the work item files; until they land a row would show a raw id, so rows draw as grey bars.
  const settled = ready && requestsReady;
  const fit = (f: (typeof REQUEST_FILTERS)[number]) => (r: (typeof all)[number]) => f.fits(r, signals);

  const needle = q.trim().toLowerCase().replace(/^#/, "");
  const list = sortRequests(
    all
      .filter(fit(REQUEST_FILTERS.find((f) => f.id === filter)!))
      .filter((r) => pipe === "all" || r.pipeline === pipe)
      .filter((r) => needle === "" || r.title.toLowerCase().includes(needle) || String(r.issue ?? "").includes(needle) || r.id.includes(needle)),
  );

  return (
    <main className="wrap">
      <header className="page-head">
        <h1>Requests</h1>
        <p className="rest">Everything the factory has been asked to do: from issues, from here, from the nightly schedule and from its own reviews.</p>
      </header>
      {(ledger.state === "loading" && factoryState.state === "loading") && <Loading what="the requests" />}
      {ledger.state === "error" && stateDoc === null && <Problem error={ledger.error} retry={ledger.retry} />}
      {ledger.state === "ready" && factoryState.state !== "loading" && L === null && stateDoc === null && pendingRequests.length === 0 && <EmptyFactoryNote installed={installed} />}
      {(L !== null || stateDoc !== null || pendingRequests.length > 0) && (
        <>
          {client !== null && stuck.length > 0 && (
            <div className="stuck-bar" role="status">
              <p>
                {stuck.length === 1 ? "1 request is blocked." : `${stuck.length} requests are blocked.`} Some may be left over from before the factory was fixed. Each one shows why below.
              </p>
              <div className="acts">
                <button className="btn go" type="button" onClick={() => void (async () => { for (const r of stuck) await act(() => client.retryRequest(r.id), "Asked the factory to try again.", `retry:${r.id}`); })()}>
                  Try {stuck.length === 1 ? "it" : "them"} again
                </button>
                <button
                  className="btn quiet"
                  type="button"
                  onClick={() => void (async () => {
                    const why = await ask({ title: stuck.length === 1 ? "Drop this request?" : `Drop these ${stuck.length} requests?`, body: "The factory stops working on them and closes their pull requests with your reason.", placeholder: "Why", confirm: "Drop", danger: true });
                    if (why !== null) await act(() => client.dropRequests(stuck.map((r) => r.id), why), "Dropped. The factory stops working on them in about a minute.", `dropped:${stuck[0]!.id}`);
                  })()}
                >
                  Drop {stuck.length === 1 ? "it" : "them"}
                </button>
              </div>
            </div>
          )}
          <div className="toolbar">
            <div className="seg" role="tablist" aria-label="Filter by state">
              {REQUEST_FILTERS.map((f) => (
                <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>
                  {f.label} {settled && <span>{all.filter(fit(f)).length}</span>}
                </button>
              ))}
            </div>
            <label>
              <span className="vh">Kind of work</span>
              <select className="field" value={pipe} onChange={(e) => setPipe(e.target.value)}>
                <option value="all">All kinds</option>
                {Object.entries(PIPE).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <input className="field find" type="search" value={q} placeholder="Filter by title or number" aria-label="Filter requests" onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="table req-t" role="table" aria-label="Requests">
            <div className="tr th" role="row">
              <span role="columnheader">Request</span>
              <span role="columnheader">State</span>
              <span role="columnheader">Kind</span>
              <span role="columnheader">From</span>
              <span role="columnheader">When</span>
            </div>
            {!settled && [0, 1, 2].map((i) => (
              <div className="tr" role="row" key={i} aria-hidden="true">
                <span role="cell" className="t">
                  <Skel size="long" />
                </span>
                <span role="cell"><Skel size="short" /></span>
                <span role="cell"><Skel size="short" /></span>
                <span role="cell"><Skel size="short" /></span>
                <span role="cell"><Skel size="short" /></span>
              </div>
            ))}
            {settled && list.map((r) => (
              <Link
                className="tr"
                role="row"
                key={r.id}
                href={r.id.startsWith("issue-") && r.issue !== null ? `/request/?issue=${r.issue}&tab=talk` : `/request/?id=${encodeURIComponent(r.id)}`}
              >
                <span role="cell" className="t">
                  <b title={r.title}>{r.title}</b>
                  <small>
                    {r.issue === null ? r.id : `#${r.issue}`}
                    {r.pr !== null ? `, PR #${r.pr}` : ""}
                    {r.priority === "high" ? ", high priority" : ""}
                  </small>
                  {r.blocked && <small className="req-block-note" title={r.blocked.reason}>{r.blocked.reason}</small>}
                </span>
                <span role="cell">
                  <Badge status={r.status === "paused" && held(`resume:${r.id}`) ? "resuming" : r.status} blocked={r.blocked} />
                  {r.status === "paused" && r.pause !== undefined && (
                    <>
                      <small className="paused-note">{pausedShort(r.pause, new Date()).replace(/^Paused, /, "").replace(/^./, (c) => c.toUpperCase())}</small>
                      <ContinueNow id={r.id} pipeline={r.pipeline} quiet small stop />
                    </>
                  )}
                  {(() => {
                    const g = live.state === "ready" ? live.data.find((l) => l.work_item === r.id) : undefined;
                    return g === undefined ? null : <PhaseLine live={g} requestKind={r.request_kind} />;
                  })()}
                </span>
                <span role="cell">{pipeName(r.pipeline)}</span>
                <span role="cell">{r.doc !== null && r.doc.source.actor !== "" && r.doc.source.actor !== "factory" ? r.doc.source.actor : (stateSourceById.get(r.id) ?? (r.doc === null ? "Factory" : (SOURCE[r.doc.source.kind] ?? r.doc.source.kind)))}</span>
                <span role="cell">{ago(r.merged_at ?? r.created_at)}</span>
              </Link>
            ))}
            {settled && list.length === 0 && (
              <div className="empty-row">
                {all.length === 0 ? (
                  <>
                    No requests yet.{" "}
                    <Link className="link" href="/?new=1">
                      Ask Chief of Staff
                    </Link>
                  </>
                ) : (
                  <>
                    No requests match.{" "}
                    <button className="link" type="button" onClick={() => { setFilter("all"); setPipe("all"); setQ(""); }}>
                      Show all
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </main>
  );
}
