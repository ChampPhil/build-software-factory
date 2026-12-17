"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useFactoryState, useWorkItems } from "@/lib/data";
import { OPEN_STATUSES, PIPE, REQUEST_FILTERS, ago, pipeName, requestIds, requestsFrom, sortRequests, SOURCE, type RequestFilter } from "@/lib/view";
import { repairView } from "@/lib/sandbox-repair";
import { useApp } from "@/components/app";
import { PhaseLine } from "@/components/run-view";
import { Badge, Loading, Problem, Skel } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

/** Everything the factory has been asked to do, whatever it came in as. */
export default function Requests() {
  const { client, ledger, issues, installed, pendingRequests, signals, ready, live, version } = useApp();
  useTitle("Requests");
  const factoryState = useFactoryState(client, version);
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const L = ledger.state === "ready" ? ledger.data : null;
  const docs = useWorkItems(client, requestIds(L, 60));
  const legacyAll = requestsFrom(L, docs.state === "ready" ? docs.data : {}, issues.state === "ready" ? issues.data : [], pendingRequests);
  const legacyIds = new Set(legacyAll.map((r) => r.id));
  const legacyIssues = new Set(legacyAll.map((r) => r.issue).filter((n): n is number => n !== null && n > 0));
  const stateSourceById = new Map(
    (stateDoc?.open_items ?? []).map((item) => [
      item.id,
      item.chat_id ? "Chief of Staff" : item.issue !== null ? "GitHub issue" : item.pipeline === "gardening" || item.pipeline === "hardening" ? "Schedule" : "Factory",
    ]),
  );
  const stateItems = (stateDoc?.open_items ?? [])
    .filter((item) => !legacyIds.has(item.id) && (item.issue === null || !legacyIssues.has(item.issue)))
    .map((item) => ({
      id: item.id,
      title: item.title,
      status: repairView(item)?.state === "fixing" ? "repairing" : item.status,
      pipeline: item.pipeline,
      issue: item.issue,
      pr: item.pr,
      priority: "normal" as const,
      created_at: item.created_at,
      merged_at: null as string | null,
      open: OPEN_STATUSES.includes(item.status),
      ...(item.blocked_reason && repairView(item) === null
        ? { blocked: { kind: "person" as const, who: "you" as const, reason: item.blocked_reason, action: "Review in chat or PR", since: item.updated_at, ref: null } }
        : {}),
      doc: null,
    }));
  const stateTitles = new Set(stateItems.map((s) => s.title.trim().toLowerCase()));
  const dedupedLegacy = legacyAll.filter(
    (r) => !(r.pending !== undefined && r.issue === 0 && stateTitles.has(r.title.trim().toLowerCase())),
  );
  const all = [...dedupedLegacy, ...stateItems];
  const [filter, setFilter] = useState<RequestFilter>("open");
  useEffect(() => {
    const qf = new URLSearchParams(window.location.search).get("filter");
    if (qf && REQUEST_FILTERS.some((f) => f.id === qf)) setFilter(qf as RequestFilter);
  }, []);
  const [pipe, setPipe] = useState("all");
  const [q, setQ] = useState("");
  // Titles come from the work item files; until they land a row would show a raw id, so rows draw as grey bars.
  const settled = ready && docs.state !== "loading";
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
                  <Badge status={r.status} blocked={r.blocked} />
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
