"use client";

import { labelKey, labelsShown } from "@/lib/optimistic";
import Link from "next/link";
import type { ReactNode } from "react";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useBrainstorm, useFactoryState, useIssue, useIssueComments, useRunFiles, useWorkItems } from "@/lib/data";
import { canMove, MOVABLE } from "@/lib/routing";
import { questionFrom } from "@/lib/questions";
import { inferKindFromTitle, pipelineForKind } from "@/lib/request";
import { reasonText, routingSentence } from "@/lib/reasons";
import { workItemOfNeed } from "@/lib/truth";
import {
  CLOSED_STATUSES, OPEN_STATUSES, SOURCE, ago, clock, dur, formatCost, issueOf, pipeName, stepName, requestIds, requestsFrom, runsFor, runTotals, statusName, titleOf, usd, type Request,
} from "@/lib/view";
import type { RunFile, WorkItemDoc } from "@/lib/types";
import type { IssueSummary } from "@/lib/github";
import { useApp } from "@/components/app";
import { Conversation } from "@/components/conversation";
import { PullPane } from "@/components/pull";
import { LiveRun, RunCard } from "@/components/run-view";
import { Badge, Cross, Dialog, Loading, Out, Problem } from "@/components/ui";
import { Prose } from "@/components/prose";
import { RepairProgress } from "@/components/sandbox-repair";
import { repairView } from "@/lib/sandbox-repair";
import { useTitle } from "@/components/title";

type Tab = "talk" | "pr" | "runs" | "activity";

export default function RequestPage() {
  return (
    <Suspense fallback={<main className="wrap"><Loading what="the request" /></main>}>
      <OneRequest />
    </Suspense>
  );
}

/**
 * One request: the conversation about it, the pull request it became, the
 * runs it took and what happened when. Whichever needs the person opens
 * first; in conversation the chat is the page.
 */
function OneRequest() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const issueParam = params.get("issue");
  const issueNum = issueParam !== null && /^\d+$/.test(issueParam) ? Number(issueParam) : null;
  const asked = params.get("tab") as Tab | null;
  const { client, ledger, issues, index, pendingRequests, version, ready, needs, live } = useApp();
  const factoryState = useFactoryState(client, version);
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const L = ledger.state === "ready" ? ledger.data : null;
  const ids = [...new Set([...requestIds(L), ...(id === "" ? [] : [id])])];
  const docs = useWorkItems(client, ids);
  const docMap = docs.state === "ready" ? docs.data : {};
  const issueList = issues.state === "ready" ? issues.data : [];
  const allRequests = requestsFrom(L, docMap, issueList, pendingRequests);

  let request: Request | undefined =
    id !== ""
      ? allRequests.find((r) => r.id === id)
      : issueNum !== null
        ? allRequests.find((r) => r.issue === issueNum)
        : undefined;
  const doc: WorkItemDoc | undefined = id === "" ? undefined : docMap[id];
  // The factory's state is read more often than the item's own file, so an open item is told from there.
  if (request === undefined && doc !== undefined && !stateDoc?.open_items.some((i) => i.id === doc.id)) request = fromDoc(doc, issueList);
  const stateItem =
    request === undefined && stateDoc !== null
      ? stateDoc.open_items.find((i) => (id !== "" && i.id === id) || (issueNum !== null && i.issue === issueNum))
      : undefined;
  if (request === undefined && stateItem !== undefined) {
    request = {
      id: stateItem.id,
      title: stateItem.title,
      status: stateItem.status,
      pipeline: stateItem.pipeline,
      pr: stateItem.pr,
      issue: stateItem.issue,
      priority: "normal",
      created_at: stateItem.created_at,
      merged_at: null,
      open: true,
      ...(stateItem.blocked_reason && repairView(stateItem) === null
        ? { blocked: { kind: "person" as const, who: "you" as const, reason: stateItem.blocked_reason, action: "Review in chat or PR", since: stateItem.updated_at, ref: null } }
        : {}),
      doc: doc ?? null,
    };
  }

  const singleIssue = useIssue(client, request === undefined && issueNum !== null ? issueNum : null, version);
  if (request === undefined && issueNum !== null) {
    const foundIssue = issueList.find((i) => i.number === issueNum) ?? (singleIssue.state === "ready" ? (singleIssue.data ?? undefined) : undefined);
    if (foundIssue !== undefined) {
      const kind = inferKindFromTitle(foundIssue.title);
      request = {
        id: `issue-${foundIssue.number}`,
        title: titleOf(null, foundIssue, `issue-${foundIssue.number}`),
        status: "starting",
        pipeline: pipelineForKind(kind ?? "feature"),
        ...(kind === undefined ? {} : { request_kind: kind }),
        pr: null,
        issue: foundIssue.number,
        priority: "normal",
        created_at: foundIssue.created_at,
        merged_at: null,
        open: true,
        doc: null,
      };
    }
  }

  const runIds = [
    ...new Set([
      ...(index.state === "ready" ? (index.data?.recent_runs ?? []) : []),
      ...(stateDoc?.recent_runs.map((r) => r.id) ?? []),
    ]),
  ];
  const runs = useRunFiles(client, runIds.slice(0, 40));
  const resolvedId = request !== undefined && request.pending === undefined && !request.id.startsWith("issue-") ? request.id : (id === "" ? null : id);
  const convo = useBrainstorm(client, resolvedId, version);
  useTitle(request === undefined ? "Request" : `${request.issue === null ? "" : `#${request.issue} `}${request.title}`);

  if (id === "" && issueNum === null) return <Missing why="No request was named in the address." />;
  if (
    (ledger.state === "loading" && factoryState.state === "loading") ||
    !ready ||
    docs.state === "loading" ||
    (request === undefined && factoryState.state === "loading") ||
    (request === undefined && issueNum !== null && singleIssue.state === "loading")
  ) {
    return (
      <main className="wrap">
        <Link className="back" href="/requests/">All requests</Link>
        <Loading what="the request" />
      </main>
    );
  }
  if (ledger.state === "error" && stateDoc === null) return <main className="wrap"><Problem error={ledger.error} retry={ledger.retry} /></main>;
  if (request === undefined) {
    const label = id !== "" ? id : `#${issueNum}`;
    return <Missing why={`There's no request called ${label} in the factory's records. It may be older than the records kept here.`} />;
  }

  const r = request;
  // What the page calls this request: the ledger's word, unless the factory's own records say it has stopped or failed.
  const need = needs.find((n) => workItemOfNeed(n) === r.id);
  const repair = repairView(stateDoc?.open_items.find((x) => x.id === r.id));
  const shownStatus = repair?.state === "fixing" ? "repairing" : need?.kind === "stalled" ? "stalled" : need?.kind === "failed" ? "verify_failed" : r.status;
  const mine = runs.state === "ready" ? runsFor(runs.data, r.id) : [];
  const totals = runTotals(mine, live.state === "ready" ? live.data : [], r.id);
  const spent = totals.spentUsd;
  const hasTalk = r.issue !== null || (convo.state === "ready" && convo.data !== null);
  const tabs: { id: Tab; label: string; count?: number }[] = [];
  if (hasTalk) tabs.push({ id: "talk", label: "Conversation" });
  if (r.pr !== null) tabs.push({ id: "pr", label: "Pull request" });
  tabs.push({ id: "runs", label: "Runs", count: totals.count });
  tabs.push({ id: "activity", label: "Activity" });
  const prefersTalk =
    hasTalk &&
    (r.status === "starting" ||
      r.status === "needs_info" ||
      r.status === "in_conversation" ||
      (r.status === "running" && r.pr === null && (r.request_kind === "feature" || r.request_kind === "bug")));
  const fallback: Tab = prefersTalk ? "talk" : r.pr !== null ? "pr" : r.status === "running" || r.status === "escalated" ? "runs" : hasTalk ? "talk" : "activity";
  const tab: Tab = asked !== null && tabs.some((t) => t.id === asked) ? asked : fallback;

  const baseHref =
    r.id.startsWith("issue-") && r.issue !== null
      ? `/request/?issue=${r.issue}`
      : `/request/?id=${encodeURIComponent(r.id)}`;
  const tabRow = (
    <div className="tabs" role="tablist" aria-label="Request">
      {tabs.map((t) => (
        <Link key={t.id} role="tab" aria-selected={tab === t.id} href={`${baseHref}&tab=${t.id}`} replace scroll={false}>
          {t.label}
          {t.count !== undefined && <span> {t.count}</span>}
        </Link>
      ))}
    </div>
  );

  const head = (
    <header className="req-head">
      <div className="where">
        <Badge status={shownStatus} blocked={r.blocked} />
        <span>{r.issue === null ? "no issue" : `#${r.issue}`}</span>
        <span>{pipeName(r.pipeline)}</span>
        {r.pr !== null && <span>PR #{r.pr}</span>}
        {spent > 0 && <span>{usd(spent)} spent</span>}
      </div>
      <h1 title={r.title}>{r.title}</h1>
    </header>
  );

  const pane =
    tab === "talk" ? (
      <Conversation request={r} />
    ) : tab === "pr" && r.pr !== null ? (
      <PullPane number={r.pr} workItem={r.id} />
    ) : tab === "runs" ? (
      <RunsPane request={r} runs={mine} loading={runs.state === "loading"} />
    ) : (
      <Activity request={r} runs={mine} />
    );

  if (tab === "talk") {
    return <TalkLayout request={r} head={head} tabRow={tabRow} spent={spent} runs={totals.count} going={totals.going} pane={pane} />;
  }

  return (
    <main className="wrap">
      <Link className="back" href="/requests/">All requests</Link>
      {head}
      {tabRow}
      <div className="req-cols">
        <details className="m-details">
          <summary>
            Details: {statusName(r.status).toLowerCase()}, {pipeName(r.pipeline).toLowerCase()}
            {spent > 0 ? `, ${usd(spent)} spent` : ""}
          </summary>
          <Details request={r} spent={spent} runs={totals.count} going={totals.going} />
        </details>
        <div className="req-main">
          <Callout request={r} />
          {pane}
        </div>
        <aside className="details" aria-label="Details">
          <Details request={r} spent={spent} runs={totals.count} going={totals.going} />
        </aside>
      </div>
    </main>
  );
}

function TalkLayout({ request, head, tabRow, spent, runs, going, pane }: { request: Request; head: ReactNode; tabRow: ReactNode; spent: number; runs: number; going: boolean; pane: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const built = request.status === "queued" || request.status === "running";
  return (
    <main className="wrap talking">
      <Link className="back" href="/requests/">All requests</Link>
      {head}
      <div className="tabs-row">
        {tabRow}
        <button className="btn quiet small" type="button" onClick={() => setDrawer(true)}>
          Details
        </button>
      </div>
      <div className="req-main">
        {!built && <Callout request={request} />}
        {pane}
        {/* Once agreed, the run follows the conversation it came out of, where the person already is. */}
        {built && <Callout request={request} />}
      </div>
      {drawer && (
        <Dialog onClose={() => setDrawer(false)} size="drawer" label="Details">
          <div className="drawer-head">
            <h2>Details</h2>
            <button className="btn quiet small" type="button" onClick={() => setDrawer(false)}>
              Close
            </button>
          </div>
          <div className="details">
            <Details request={request} spent={spent} runs={runs} going={going} />
          </div>
        </Dialog>
      )}
    </main>
  );
}

function Missing({ why }: { why: string }) {
  return (
    <main className="wrap">
      <Link className="back" href="/requests/">All requests</Link>
      <header className="page-head">
        <h1>No such request</h1>
        <p className="rest">{why}</p>
      </header>
    </main>
  );
}

function fromDoc(doc: WorkItemDoc, issues: readonly IssueSummary[]): Request {
  const v2Issue = (doc as unknown as { issue?: unknown }).issue;
  const issue = issueOf(doc.source?.ref) ?? (typeof v2Issue === "number" ? v2Issue : null);
  return {
    id: doc.id,
    title: titleOf(doc, issues.find((i) => i.number === issue), doc.id),
    status: doc.status,
    pipeline: doc.pipeline,
    pr: doc.pr,
    issue,
    priority: "normal",
    created_at: doc.created_at,
    merged_at: null,
    open: OPEN_STATUSES.includes(doc.status),
    doc,
  };
}

/** What the state asks of the person, said once above whatever tab is open. */
function Callout({ request: r }: { request: Request }) {
  const { client, act, ask, live, version, held, needs, factoryState } = useApp();
  const target = r.pr ?? r.issue;
  const comments = useIssueComments(client, r.status === "escalated" ? target : null, version);
  const need = needs.find((n) => workItemOfNeed(n) === r.id);
  const item = factoryState?.state === "ready" ? factoryState.data?.open_items.find((i) => i.id === r.id) : undefined;
  if (item !== undefined && repairView(item) !== null) {
    const lines = live.state === "ready" ? live.data.find((l) => l.work_item === r.id)?.feed?.lines : undefined;
    return (
      <div className="callout">
        <RepairProgress item={item} lines={lines ?? []} chatLink />
      </div>
    );
  }
  if (need?.kind === "failed") {
    return (
      <div className="callout care">
        <h2>Stalled: verification failed</h2>
        <p className="voice small">The factory built this and stopped. The sandbox check found {need.failures.length === 1 ? "a problem" : `${need.failures.length} problems`}, and nothing is working on it now.</p>
        <ul className="verdict" aria-label="What failed">
          {need.failures.slice(0, 4).map((f, i) => (
            <li key={i}>
              <Cross /> <span>{f}</span>
            </li>
          ))}
        </ul>
        <div className="acts">
          <button className="btn go" type="button" disabled={held(`retry:${r.id}`)} onClick={() => void act(() => client.retryRequest(r.id), "Asked the factory to try again.", `retry:${r.id}`)}>
            {held(`retry:${r.id}`) ? "Starting…" : "Ask the factory to try again"}
          </button>
          <DropButton id={r.id} />
        </div>
      </div>
    );
  }
  if (need?.kind === "stalled") {
    const since = need.live?.started_at ?? r.created_at ?? undefined;
    return (
      <div className="callout care">
        <h2>Stopped responding</h2>
        <p className="voice small">
          {need.live === null ? "The factory says it is running this, but nothing has reported" : `The last thing it reported was ${stepName(need.live.step).toLowerCase()}. Nothing has reported`}
          {since === undefined ? " for hours" : ` for ${dur((Date.now() - Date.parse(since)) / 1000)}`}. It is probably stuck or was cancelled on GitHub.
        </p>
        <div className="acts">
          <button className="btn go" type="button" disabled={held(`retry:${r.id}`)} onClick={() => void act(() => client.retryRequest(r.id), "Started again now.", `retry:${r.id}`)}>
            {held(`retry:${r.id}`) ? "Starting…" : "Retry now"}
          </button>
          <DropButton id={r.id} />
        </div>
      </div>
    );
  }
  if (r.status === "escalated") {
    const said = comments.state === "ready" ? questionFrom(comments.data) : null;
    return (
      <div className="callout care">
        <h2>Stuck, and waiting for you</h2>
        <Prose className="voice small" text={r.last_error ?? said ?? "It used its attempts without passing the gates, and stopped rather than guess."} />
        <div className="acts">
          {target !== null && (
            <button
              className="btn go"
              type="button"
              onClick={() => void (async () => {
                const words = await ask({ title: "Reply, and hand it back", body: "Answer its question or say what to try. It starts again with your note.", placeholder: "What it should do", confirm: "Send and retry" });
                if (words !== null) await act(() => client.comment(target, `${words}\n\n/retry`), "Sent. It tries again with your note.");
              })()}
            >
              Reply and retry
            </button>
          )}
          <button className="btn" type="button" disabled={held(`retry:${r.id}`)} onClick={() => void act(() => client.retryRequest(r.id), "Started again from the first attempt.", `retry:${r.id}`)}>
            {held(`retry:${r.id}`) ? "Starting…" : "Try again as it is"}
          </button>
          <DropButton id={r.id} />
        </div>
      </div>
    );
  }
  if (r.status === "waiting_trust" && r.issue !== null) {
    const issue = r.issue;
    if (held(`issue-gone:${issue}`)) return <p className="muted">Closed #{issue}.</p>;
    return (
      <div className="callout">
        <h2>Asked by someone who can&rsquo;t start work</h2>
        <p>Only people with write access start work, so the factory will not start this one. You can close it.</p>
        <div className="acts">
          <button className="btn quiet" type="button" onClick={() => void act(() => client.setIssueState(issue, "closed"), `Closed #${issue}.`, `issue-gone:${issue}`)}>
            Close it
          </button>
        </div>
      </div>
    );
  }
  if (r.status === "starting") {
    return (
      <LiveRun
        requestKind={r.request_kind}
        live={{
          schema: "live/1",
          run: r.id,
          work_item: r.id,
          pipeline: r.pipeline,
          step: "starting",
          started_at: r.created_at ?? new Date().toISOString(),
        }}
      />
    );
  }
  if (r.status === "queued") {
    if ((r.requeues ?? 0) > 0 && r.last_error != null) {
      return (
        <div className="callout care">
          <h2>Attempt {r.requeues} hit a snag</h2>
          <Prose className="voice small" text={r.last_error} />
          <div className="acts">
            <button className="btn go" type="button" disabled={held(`retry:${r.id}`)} onClick={() => void act(() => client.retryRequest(r.id), "Started again now.", `retry:${r.id}`)}>
              {held(`retry:${r.id}`) ? "Starting…" : "Retry now"}
            </button>
            {!r.id.startsWith("issue-") && <DropButton id={r.id} />}
          </div>
        </div>
      );
    }
    const othersRunning = live.state === "ready" ? live.data.some((l) => l.work_item !== r.id) : false;
    return (
      <div className="callout">
        <h2>{othersRunning ? "Queued" : "Picking this up"}</h2>
        <p>{r.priority === "high" ? "High priority, so it goes next." : othersRunning ? "It starts when the active run frees up." : "The factory is starting your request now."}</p>
        {!r.id.startsWith("issue-") && (
          <div className="acts">
            {!othersRunning && (
              <button className="btn" type="button" disabled={held(`retry:${r.id}`)} onClick={() => void act(() => client.retryRequest(r.id), "Started now.", `retry:${r.id}`)}>
                Start now
              </button>
            )}
            <DropButton id={r.id} />
          </div>
        )}
      </div>
    );
  }
  if (r.status === "running") {
    const going = live.state === "ready" ? live.data.find((l) => l.work_item === r.id) : undefined;
    const shownLive =
      going ?? {
        schema: "live/1",
        run: r.id,
        work_item: r.id,
        pipeline: r.pipeline,
        step: "starting" as const,
        started_at: r.created_at ?? new Date().toISOString(),
      };
    return <LiveRun live={shownLive} requestKind={r.request_kind} />;
  }
  if (r.status === "duplicate") {
    const parent = r.doc?.parent ?? null;
    return (
      <div className="callout">
        <h2>
          Closed as a duplicate{parent !== null && <> of <Link href={`/request/?id=${encodeURIComponent(parent)}`}>{parent}</Link></>}
        </h2>
        <p>The factory folded it into the earlier request rather than build the same thing twice.</p>
        {r.issue !== null && <ReopenButton issue={r.issue} />}
      </div>
    );
  }
  if (r.status === "rejected") {
    // Triage records why it turned something down. Without that, a person closed it.
    const triaged = r.doc?.triage_reason;
    return (
      <div className="callout">
        <h2>{triaged !== undefined ? "Turned down at triage" : r.pr !== null ? "Closed without merging" : "Closed before anything was built"}</h2>
        <p>{triaged !== undefined ? reasonText(triaged) : r.pr !== null ? "Its pull request was closed, so the factory stopped." : "The factory stopped working on it."}</p>
        {r.issue !== null && <ReopenButton issue={r.issue} />}
      </div>
    );
  }
  return null;
}

function DropButton({ id }: { id: string }) {
  const { client, act, ask, held } = useApp();
  return (
    <button
      className="btn quiet"
      type="button"
      disabled={held(`dropped:${id}`)}
      onClick={() => void (async () => {
        const why = await ask({ title: "Drop this request?", body: "The factory stops working on it and closes its pull request with your reason. The request's issue stays open.", placeholder: "Why", confirm: "Drop it", danger: true });
        if (why !== null) await act(() => client.dropRequests([id], why), "Dropped. Its pull request closes in a minute.", `dropped:${id}`);
      })()}
    >
      {held(`dropped:${id}`) ? "Dropping…" : "Drop the request"}
    </button>
  );
}

function ReopenButton({ issue }: { issue: number }) {
  const { client, act, held } = useApp();
  const done = held(`issue-open:${issue}`);
  return (
    <div className="acts">
      <button className="btn" type="button" disabled={done} onClick={() => void act(() => client.setIssueState(issue, "open"), `Reopened #${issue}. The factory reads it again.`, `issue-open:${issue}`)}>
        {done ? `Reopened #${issue}` : `Reopen #${issue}`}
      </button>
    </div>
  );
}

function Details({ request: r, spent, runs, going }: { request: Request; spent: number; runs: number; going: boolean }) {
  const { client, act, ask, issues, repo, held, heldAll, needs, settings, factoryState } = useApp();
  const need = needs.find((n) => workItemOfNeed(n) === r.id);
  // The kind of work the person just chose shows at once, until the factory's records agree.
  const movedTo = Object.keys(heldAll).filter((k) => k.startsWith(`moved:${r.id}:`)).sort((a, b) => (heldAll[a] ?? 0) - (heldAll[b] ?? 0)).at(-1)?.slice(`moved:${r.id}:`.length);
  const pipelineShown = movedTo ?? r.pipeline;
  const fixing = repairView(factoryState?.state === "ready" ? factoryState.data?.open_items.find((x) => x.id === r.id) : undefined)?.state === "fixing";
  const shownStatus = fixing ? "repairing" : need?.kind === "stalled" ? "stalled" : need?.kind === "failed" ? "verify_failed" : r.status;
  const doc = r.doc;
  const issue = r.issue === null || issues.state !== "ready" ? undefined : issues.data.find((i) => i.number === r.issue);
  const movable = canMove(r.status);
  return (
    <>
      <dl>
        <dt>State</dt>
        <dd>
          <Badge status={shownStatus} blocked={r.blocked} />
        </dd>
        <dt>Kind of work</dt>
        <dd>
          {movable && (MOVABLE as readonly string[]).includes(r.pipeline) ? (
            <select
              className="field"
              aria-label="Move to another kind of work"
              value={pipelineShown}
              onChange={(e) => {
                const to = e.target.value;
                void act(() => client.moveRequest(r.id, to), `Moving it to ${pipeName(to).toLowerCase()}. It updates once the factory has applied it.`, `moved:${r.id}:${to}`);
              }}
            >
              {MOVABLE.map((p) => (
                <option key={p} value={p}>
                  {pipeName(p)}
                </option>
              ))}
            </select>
          ) : (
            pipeName(pipelineShown)
          )}
          {doc?.routing !== undefined && (
            <small>
              {routingSentence(doc.routing, pipeName(r.pipeline).toLowerCase())}
            </small>
          )}
          {(doc?.routing?.overrides ?? []).map((o) => (
            <small key={o.at}>
              {o.by} moved it from {pipeName(o.from).toLowerCase()} to {pipeName(o.to).toLowerCase()}, {ago(o.at)}
            </small>
          ))}
          {!movable && OPEN_STATUSES.includes(r.status) && <small>It can&rsquo;t move once work has started.</small>}
        </dd>
        <dt>Priority</dt>
        <dd>{r.priority === "high" ? "High" : "Normal"}</dd>
        {issue !== undefined && (
          <>
            <dt>Labels</dt>
            <dd>
              {labelsShown(issue.labels.map((l) => l.name), issue.number, heldAll).map((name) => (
                <span className="chip" key={name}>
                  {name}
                  <button type="button" aria-label={`Remove ${name}`} onClick={() => void act(() => client.removeLabel(issue.number, name), `Removed ${name}.`, labelKey("removed", issue.number, name))}>
                    ×
                  </button>
                </span>
              ))}
              <button
                className="chip add"
                type="button"
                onClick={() => void (async () => {
                  const name = await ask({ title: `Add a label to #${issue.number}`, placeholder: "For example: priority:high", confirm: "Add label" });
                  if (name !== null) await act(() => client.addLabels(issue.number, [name.trim()]), `Added ${name.trim()}.`, labelKey("added", issue.number, name.trim()));
                })()}
              >
                Add label
              </button>
            </dd>
          </>
        )}
        {doc !== null && doc.source != null && (
          <>
            <dt>Asked by</dt>
            <dd>
              {doc.source.actor === "factory" ? "The factory" : doc.source.actor}, from {SOURCE[doc.source.kind] ?? doc.source.kind}
            </dd>
          </>
        )}
        {r.created_at !== null && (
          <>
            <dt>Opened</dt>
            <dd>{clock(r.created_at)}</dd>
          </>
        )}
        {r.merged_at !== null && (
          <>
            <dt>Merged</dt>
            <dd>{clock(r.merged_at)}</dd>
          </>
        )}
        <dt>Spent</dt>
        <dd>
          {(() => {
            const billing =
              settings.state === "ready" && /\bauth:\s*["']?subscription["']?/m.test(settings.data ?? "")
                ? "subscription"
                : undefined;
            if (spent === 0 && runs > 0 && !going && billing === undefined) return "Not measured yet";
            return `${formatCost(spent, billing)} over ${runs} ${runs === 1 ? "run" : "runs"}${going ? ", with a step still running" : ""}`;
          })()}
        </dd>
        {doc?.goal !== undefined && (
          <>
            <dt>What it&rsquo;s for</dt>
            <dd><Prose text={doc.goal} /></dd>
          </>
        )}
        {doc?.success_check !== undefined && (
          <>
            <dt>How you&rsquo;ll know</dt>
            <dd><Prose text={doc.success_check} /></dd>
          </>
        )}
        {r.pr !== null && (
          <>
            <dt>Pull request</dt>
            <dd>
              <Link href={`/request/?id=${encodeURIComponent(r.id)}&tab=pr`}>#{r.pr}</Link>
            </dd>
          </>
        )}
        {doc?.parent != null && (
          <>
            <dt>Part of</dt>
            <dd>
              <Link href={`/request/?id=${encodeURIComponent(doc.parent)}`}>{doc.parent}</Link>
            </dd>
          </>
        )}
      </dl>
      <div className="side-acts">
        {r.issue !== null &&
          (CLOSED_STATUSES.includes(r.status) || r.status === "merged" ? (
            <button
              className="btn"
              type="button"
              disabled={held(`issue-open:${r.issue}`)}
              onClick={() => void act(() => client.setIssueState(r.issue!, "open"), `Reopened #${r.issue}.`, `issue-open:${r.issue}`)}
            >
              {held(`issue-open:${r.issue}`) ? "Reopening…" : "Reopen the issue"}
            </button>
          ) : (
            <button
              className="btn"
              type="button"
              disabled={held(`issue-gone:${r.issue}`)}
              onClick={() => void (async () => {
                const ok = await ask({ title: `Close #${r.issue}?`, body: "Closing the issue stops the factory working on it.", confirm: "Close it", noText: true });
                if (ok !== null) await act(() => client.setIssueState(r.issue!, "closed"), `Closed #${r.issue}.`, `issue-gone:${r.issue}`);
              })()}
            >
              {held(`issue-gone:${r.issue}`) ? "Closing…" : "Close the issue"}
            </button>
          ))}
        {r.open && !r.id.startsWith("issue-") && <DropButton id={r.id} />}
        {r.issue !== null && <Out href={`https://github.com/${repo}/issues/${r.issue}`}>Open on GitHub</Out>}
      </div>
      <p className="ids">{r.id}</p>
    </>
  );
}

function RunsPane({ request: r, runs, loading }: { request: Request; runs: readonly RunFile[]; loading: boolean }) {
  const { live, factoryState } = useApp();
  // A sandbox fix says its own steps above the tabs; the build path drawn here would not describe it.
  const fixing = factoryState?.state === "ready" && factoryState.data?.open_items.find((i) => i.id === r.id)?.repair?.state === "fixing";
  const going = live.state === "ready" && !fixing ? live.data.filter((l) => l.work_item === r.id) : [];
  if (loading && runs.length === 0) return <Loading what="the runs" />;
  return (
    <>
      {r.status !== "running" && going.map((g) => <LiveRun key={g.run} live={g} />)}
      {r.status === "running" && going.length > 0 && (
        <p className="muted">One run is going now; its progress is at the top of this page. A run is listed here once it ends.</p>
      )}
      {runs.map((x, i) => (
        <RunCard key={x.id} run={x} open={i === 0} />
      ))}
      {runs.length === 0 && going.length === 0 && (
        <p className="muted">
          No runs yet.{" "}
          {r.status === "waiting_trust" ? "It starts once you let it." : r.status === "queued" ? "It starts when a slot frees up." : r.status === "needs_info" ? "It starts once the question is answered." : r.status === "in_conversation" ? "It starts once you agree to what will be built." : ""}
        </p>
      )}
    </>
  );
}

/** What happened, in order, from the factory's own records. */
function Activity({ request: r, runs }: { request: Request; runs: readonly RunFile[] }) {
  const doc = r.doc;
  const events: { at: string; who: string; text: string }[] = [];
  if (doc !== null) {
    if (doc.source != null) {
      events.push({ at: doc.created_at, who: doc.source.actor === "factory" ? "The factory" : doc.source.actor, text: `Asked for this, from ${SOURCE[doc.source.kind] ?? doc.source.kind}.` });
    } else {
      events.push({ at: doc.created_at, who: "You", text: "Created from Chief of Staff chat." });
    }
    if (doc.routing !== undefined) events.push({ at: doc.routing.at, who: doc.routing.by === "person" ? "A person" : "The factory", text: routingSentence(doc.routing, pipeName(doc.pipeline).toLowerCase()) });
    for (const o of doc.routing?.overrides ?? []) events.push({ at: o.at, who: o.by, text: `Moved it from ${pipeName(o.from).toLowerCase()} to ${pipeName(o.to).toLowerCase()}.` });
  }
  for (const x of runs) {
    events.push({ at: x.started_at, who: "The factory", text: `Started a run (${x.id}).` });
    if (x.ended_at != null) {
      events.push({ at: x.ended_at, who: "The factory", text: `Finished: ${x.outcome.replace(/_/g, " ")}${x.pr != null ? `, PR #${x.pr}` : ""}, ${usd(x.cost_usd)}.` });
    }
  }
  if (r.merged_at !== null) events.push({ at: r.merged_at, who: "GitHub", text: `Merged${r.pr !== null ? ` #${r.pr}` : ""}.` });
  events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (
    <div className="thread compact">
      {events.length === 0 && <p className="muted">Nothing recorded yet beyond the request itself.</p>}
      {events.map((e, i) => (
        <div className="turn p" key={i}>
          <div className="who">
            <span>{e.who}</span>
            <span>{clock(e.at)}</span>
          </div>
          <div className="text">{e.text}</div>
        </div>
      ))}
    </div>
  );
}
