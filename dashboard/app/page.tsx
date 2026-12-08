"use client";

import Link from "next/link";
import { useActions, useAuditFile, useBudget, useFirstRequest, useRunFiles, useSetupSentence, useStandingGoals, useWaitingSettings, useWorkItems } from "@/lib/data";
import { heldFromBudget, oneTimeSetupUsd, spendAsideFromSetup, spendFromBudget } from "@/lib/spend";
import { auditNeedsYou, auditNote, failedFactoryAudit, type AuditFile, type AuditWorkflowRun } from "@/lib/audit";
import { liveGoals } from "@/lib/routing";
import { readSettings } from "@/lib/settings";
import { workItemOfNeed } from "@/lib/truth";
import { countWord, day, hourLocal, issueOf, pct, pipeName, requestIds, titleOf, usd, whenLine, ago, clock } from "@/lib/view";
import { reasonText } from "@/lib/reasons";
import type { LiveFile, WorkItemDoc } from "@/lib/types";
import { useApp } from "@/components/app";
import { useTitle } from "@/components/title";
import { NeedCard, SettingsBlock } from "@/components/needs";
import { WorkItemCard } from "@/components/run-view";
import { SandboxSection } from "@/components/sandbox-section";
import { RequestForm } from "@/components/request-form";
import { EmptyFactoryNote } from "@/components/empty-factory";
import { Bar, Check, EmptyState, Out, Part, Problem, Skel } from "@/components/ui";

/** How many merges it takes before "needed no edits" is a rate worth quoting rather than a single example. */
const MIN_MERGES_FOR_RATE = 5;

/**
 * The briefing: the page a person opens first, every time.
 *
 * It answers three questions in sentences, in this order: what needs me, what
 * is happening, and what landed while I was away. Everything that needs a
 * person can be dealt with on this page; the rest of the dashboard is for
 * when they want to look closer.
 *
 * Nothing is judged until every record it depends on has arrived: the ledger, the live runs, the
 * pull requests and the work item files. Until then the page draws its final layout with grey bars,
 * so it can never say "Nothing needs you" or show a raw id for something that is merely loading.
 */
export default function Briefing() {
  const app = useApp();
  const { client, ledger, index, live, issues, installed, needs, stalled } = app;
  const L = ledger.state === "ready" ? ledger.data : null;
  const ids = requestIds(L);
  const docs = useWorkItems(client, ids);
  const docMap: Readonly<Record<string, WorkItemDoc>> = docs.state === "ready" ? docs.data : {};
  const issueList = issues.state === "ready" ? issues.data : [];
  const title = (id: string | null | undefined, fallback: string): string => {
    if (id == null) return fallback.replace(/^\[\w+\]\s*/, "");
    const doc = docMap[id];
    const open = L?.open.find((o) => o.work_item === id);
    const n = /^#(\d+)$/.exec(open?.source_ref ?? doc?.source.ref ?? "")?.[1];
    return titleOf(doc, n === undefined ? undefined : issueList.find((i) => i.number === Number(n)), fallback === id ? id : fallback);
  };
  const recentRuns = (index.state === "ready" ? (index.data?.recent_runs ?? []) : []).slice(0, 20);
  const runs = useRunFiles(client, recentRuns);
  const cost = (id: string | null): number | null => {
    if (id === null || runs.state !== "ready") return null;
    const mine = runs.data.filter((r) => r.work_item === id);
    return mine.length === 0 ? null : mine.reduce((n, r) => n + r.cost_usd, 0);
  };
  const goals = useStandingGoals(client);
  const actions = useActions(client, app.version);
  const setupRun = actions.state === "ready" ? (actions.data?.runs ?? []).find((r) => r.status !== "completed" && /factory-setup/.test(`${r.path ?? ""} ${r.name}`)) : undefined;
  const setupSentence = useSetupSentence(client, actions.state === "ready" ? (actions.data?.runs ?? []) : null);
  const audit = actions.state === "ready" && actions.data !== null ? failedFactoryAudit(actions.data.runs) : null;
  const auditFile = useAuditFile(client, app.version);
  const auditCare = auditNeedsYou(auditFile.state === "ready" ? auditFile.data : null);
  const auditLine = auditNote(auditFile.state === "ready" ? auditFile.data : null);
  const untouched =
    ledger.state === "ready" &&
    app.pendingRequests.length === 0 &&
    (L === null || (L.open.length === 0 && L.recent.length === 0));
  const first = useFirstRequest(client, untouched);

  const settings = useWaitingSettings(client, app.version);
  const budgetFile = useBudget(client, app.version);
  const waitingSettings = settings.state === "ready" ? (settings.data?.waiting ?? 0) : 0;
  const liveNow = live.state === "ready" ? live.data : [];
  useTitle(needs.length > 0 ? `(${needs.length}) Briefing` : "Briefing");

  // One in-flight list, so the count in the opening line and the "Happening now" list can never disagree.
  const liveItems = new Set(liveNow.map((g) => g.work_item));
  // A request already on the Waiting on you list (stalled, stuck, failed) is not also "running".
  const needing = new Set(needs.flatMap((n) => { const id = workItemOfNeed(n); return id === null ? [] : [id]; }));
  const openIssueNums = new Set(
    (L?.open ?? []).flatMap((o) => {
      const n = issueOf(o.source_ref);
      return n === null ? [] : [n];
    }),
  );
  const pendingGoing: readonly { readonly live: LiveFile; readonly title: string; readonly href: string; readonly requestKind?: string | undefined }[] =
    app.pendingRequests
      .filter((p) => !openIssueNums.has(p.issue))
      .map((p) => ({
        live: {
          schema: "live/1",
          run: `issue-${p.issue}`,
          work_item: `issue-${p.issue}`,
          pipeline: p.pipeline,
          step: "starting",
          started_at: p.created_at,
        },
        title: p.title,
        href: `/request/?issue=${p.issue}&tab=talk`,
        requestKind: p.kind,
      }));
  const activeLiveGoing = liveNow.map((g) => {
    const openEntry = L?.open.find((o) => o.work_item === g.work_item);
    return {
      live: g,
      title: title(g.work_item, g.work_item),
      href: `/request/?id=${encodeURIComponent(g.work_item)}&tab=${g.step === "talk" || g.step === "brainstorm" ? "talk" : "runs"}`,
      requestKind: openEntry?.request_kind ?? docMap[g.work_item]?.request_kind,
    };
  });
  const ledgerRunningGoing = (L?.open ?? [])
    .filter((o) => o.status === "running" && !liveItems.has(o.work_item) && !needing.has(o.work_item))
    .map((o) => ({
      live: {
        schema: "live/1",
        run: o.work_item,
        work_item: o.work_item,
        pipeline: o.pipeline,
        step: "starting" as const,
        started_at: o.created_at ?? new Date().toISOString(),
      },
      title: title(o.work_item, o.work_item),
      href: `/request/?id=${encodeURIComponent(o.work_item)}&tab=${o.request_kind === "feature" || o.request_kind === "bug" ? "talk" : "runs"}`,
      requestKind: o.request_kind ?? docMap[o.work_item]?.request_kind,
    }));
  const going = [...pendingGoing, ...activeLiveGoing, ...ledgerRunningGoing];
  // `#12` or 12 as a link on this repository; GitHub redirects issues/N to the PR when N is one.
  const ghLink = (ref: string | number | null | undefined, kind: "issues" | "pull"): string | null => {
    const n = typeof ref === "number" ? ref : typeof ref === "string" ? Number(/^#?(\d+)$/.exec(ref)?.[1] ?? NaN) : NaN;
    return Number.isFinite(n) && n > 0 ? `https://github.com/${app.client.repo}/${kind}/${n}` : null;
  };
  const runningCount = going.length;
  const requeuedFailures = (L?.open ?? []).filter((o) => o.status === "queued" && (o.requeues ?? 0) > 0 && o.last_error != null);
  const day1 = Date.now() - 36 * 3_600_000;
  const landed = (L?.recent ?? []).filter((r) => r.status === "merged" && r.merged_at !== undefined).slice(0, 6);
  const overnight = landed.filter((r) => Date.parse(r.merged_at ?? "") > day1).length;

  // Everything the page judges must have arrived. An errored record counts as arrived: the page then says what it knows.
  const loaded = app.ready && docs.state !== "loading";

  if (ledger.state === "error") {
    return (
      <main className="wrap">
        <section className="lede">
          <h1>The briefing could not load.</h1>
        </section>
        <Problem error={ledger.error} retry={ledger.retry} />
      </main>
    );
  }

  if (!loaded) return <BriefingSkeleton />;

  if (untouched) {
    const suggestion = first.state === "ready" ? first.data : null;
    return (
      <main className="wrap">
        <section className="lede">
          <p className="when">{L === null ? "Nothing waiting on you yet." : `${whenLine()} Nothing is waiting on you.`}</p>
          <h1>{audit !== null ? "The factory audit could not run." : installed === false ? "There's no factory here yet." : "The factory is ready for its first request."}</h1>
          <p className="rest">
            Describe one change. It will ask you a few questions, build it, check it in a sandbox, and come back with a pull request and a recording of it working.
          </p>
        </section>
        <div className="cols">
          <div className="main-col">
            {audit !== null && <AuditAlarm run={audit} />}
            <EmptyFactoryNote installed={installed} />
            {installed === true && <RequestForm first={suggestion !== null} initial={suggestion ?? undefined} />}
          </div>
          <aside className="rail" aria-label="How it works">
            <section>
              <h2 className="part">How a request goes</h2>
              <ol className="how">
                <li><b>It asks.</b> What it needs, together when the questions are independent, until it can say what it&rsquo;s about to build.</li>
                <li><b>It builds.</b> Usually 10 to 40 minutes on GitHub Actions, inside your budget.</li>
                <li><b>It proves.</b> Drives your app in a sandbox and records what it sees.</li>
                <li><b>You merge.</b> From here; you shouldn&rsquo;t need to open GitHub.</li>
              </ol>
            </section>
          </aside>
        </div>
      </main>
    );
  }

  const attention = needs.length + (audit === null ? 0 : 1) + (auditCare === null ? 0 : 1);
  const head = attention === 0 ? "Nothing needs you." : `${countWord(attention)} ${attention === 1 ? "thing needs" : "things need"} you.`;
  const queued = (L?.open ?? []).filter((o) => o.status === "queued");
  const queue = L?.merge_queue ?? [];
  const m = index.state === "ready" ? index.data?.metrics : undefined;
  const budgetSpent = budgetFile.state === "ready" ? spendFromBudget(budgetFile.data?.spent_usd) : null;
  const held = heldFromBudget(budgetFile.state === "ready" ? budgetFile.data : null);
  const setupUsd = oneTimeSetupUsd(budgetFile.state === "ready" ? budgetFile.data?.spent_usd : undefined);
  const shownSpend = budgetSpent ?? m?.spend_usd ?? 0;
  const sinceSetup = spendAsideFromSetup(shownSpend, setupUsd);
  const goalList = liveGoals(goals.state === "ready" ? goals.data : null);
  const read = app.settings.state === "ready" && app.settings.data !== null ? readSettings(app.settings.data) : null;
  const hour = typeof read?.["gardening_hour"] === "number" ? read["gardening_hour"] : null;
  // The index may not carry a budget; the setting the Factory page edits always does.
  const settingBudget = typeof read?.["monthly_budget"] === "number" ? read["monthly_budget"] : 0;
  const budget = (m?.budget_usd ?? 0) > 0 ? (m?.budget_usd ?? 0) : settingBudget;
  const merged = m?.merged ?? 0;
  const happening = going.length > 0 || requeuedFailures.length > 0 || setupRun !== undefined;
  const nothingWaiting = needs.length === 0 && audit === null && auditCare === null && waitingSettings === 0;

  return (
    <main className="wrap">
      <section className="lede">
        <p className="when">{whenLine()}</p>
        <h1>{head}</h1>
        <p className="rest">
          {runningCount === 0 ? "Nothing is running." : `${countWord(runningCount)} ${runningCount === 1 ? "run is" : "runs are"} going.`}{" "}
          {overnight > 0 ? (
            <>
              <a href="#landed">{countWord(overnight)} {overnight === 1 ? "change" : "changes"} landed</a> in the last day.
            </>
          ) : landed.length > 0 ? (
            <>
              The last change <a href="#landed">landed {ago(landed[0]?.merged_at)}</a>.
            </>
          ) : (
            "No merges yet."
          )}
        </p>
      </section>
      <div className="cols">
        <div className="main-col">
          {happening && (
            <section className="in-progress-main" aria-labelledby="in-progress-h">
              <Part id="in-progress-h" count={going.length}>Happening now</Part>
              {setupRun !== undefined && (
                <p className="setup-line">
                  <a href={setupRun.html_url}>{setupSentence.state === "ready" && setupSentence.data !== null ? setupSentence.data : "Setup is running."}</a>
                </p>
              )}
              {going.map((g) => (
                <WorkItemCard
                  key={g.live.run}
                  live={g.live}
                  title={g.title}
                  href={g.href}
                  requestKind={g.requestKind}
                  issueUrl={ghLink(L?.open.find((o) => o.work_item === g.live.work_item)?.source_ref ?? (g.live.work_item.startsWith("issue-") ? `#${g.live.work_item.slice(6)}` : null), "issues")}
                  prUrl={ghLink(L?.open.find((o) => o.work_item === g.live.work_item)?.pr, "pull")}
                />
              ))}
              {requeuedFailures.map((f) => (
                <article className="item care" key={f.work_item}>
                  <div className="where">
                    <span className="tag care">Attempt {f.requeues} failed</span>
                    {f.source_ref != null && <span>{f.source_ref}</span>}
                  </div>
                  <h3 title={title(f.work_item, f.work_item)}>
                    <Link href={`/request/?id=${encodeURIComponent(f.work_item)}`}>{title(f.work_item, f.work_item)}</Link>
                  </h3>
                  <p>{reasonText(f.last_error) || f.last_error}</p>
                </article>
              ))}
            </section>
          )}
          <section className="waiting" aria-labelledby="waiting-h">
            <Part id="waiting-h" count={attention + (waitingSettings > 0 ? 1 : 0)}>Waiting on you</Part>
            {waitingSettings > 0 && <SettingsBlock count={waitingSettings} />}
            {nothingWaiting ? (
              <EmptyState title="Nothing is waiting on you.">
                A question to answer, a change to merge or a request that got stuck shows up here first.
                <div className="acts">
                  <button className="btn" type="button" onClick={() => app.compose()}>
                    Ask for something new
                  </button>
                </div>
              </EmptyState>
            ) : (
              <div className="needs" aria-label="Waiting on you">
                {audit !== null && <AuditAlarm run={audit} />}
                {auditCare !== null && <AuditCare file={auditCare} />}
                {needs.some((n) => n.kind === "blocked") && <span id="blocked" />}
                {needs.map((n, i) => (
                  <NeedCard key={`${n.kind}-${i}`} need={n} title={title} cost={cost} issues={issueList} />
                ))}
              </div>
            )}
          </section>
          <SandboxSection />
          {landed.length > 0 && (
            <section className="landed" id="landed" aria-labelledby="landed-h">
              <Part id="landed-h" count={landed.length}>Landed recently</Part>
              {auditLine !== null && <p className="audit-note">{auditLine}</p>}
              <ul className={landed.length >= 6 ? "done-list wide" : "done-list"}>
                {landed.map((r) => {
                  const c = cost(r.work_item);
                  return (
                    <li key={r.work_item}>
                      <Link className="done" href={`/request/?id=${encodeURIComponent(r.work_item)}`}>
                        <Check />
                        <span className="done-title">{title(r.work_item, r.work_item)}</span>
                        <span className="done-facts">
                          Merged {clock(r.merged_at)}
                          {r.pr != null ? ` · #${r.pr}` : ""}
                          {c !== null && c > 0 ? ` · ${usd(c)}` : ""}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
        <aside className="rail" aria-label="The factory right now">
          {(queued.length > 0 || queue.length > 0) && (
            <section>
              <h2 className="part">Up next</h2>
              <ul className="mini-list">
                {queued.map((q) => (
                  <li key={q.work_item}>
                    <Link href={`/request/?id=${encodeURIComponent(q.work_item)}`}>{title(q.work_item, q.work_item)}</Link>
                    <span>
                      {pipeName(q.pipeline)}
                      {q.priority === "high" ? ", high priority" : ""}
                    </span>
                  </li>
                ))}
                {queue.map((q) => (
                  <li key={q.pr}>
                    {q.work_item !== undefined ? <Link href={`/request/?id=${encodeURIComponent(q.work_item)}&tab=pr`}>{title(q.work_item, `PR #${q.pr}`)}</Link> : <b>PR #{q.pr}</b>}
                    <span>
                      PR #{q.pr} merges itself {Date.parse(q.eligible_at) > Date.now() ? `at ${clock(q.eligible_at)}` : "next"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {m !== undefined && (
            <section>
              <h2 className="part">This month</h2>
              <div className="meter">
                {budget > 0 && <Bar fraction={shownSpend / budget} label={`${pct(shownSpend / budget)} of the budget`} />}
                <p>
                  <b>{usd(shownSpend)}</b>
                  {budget > 0 ? ` of your ${usd(budget)} budget.` : " spent."}
                  {setupUsd > 0 && ` ${usd(setupUsd)} of that was one-time setup. ${usd(sinceSetup)} is the factory working since then.`}
                  {held.steps > 0 && ` ${countWord(held.steps)} running ${held.steps === 1 ? "step holds" : "steps hold"} up to ${usd(held.usd)} more; what they spend shows on each run as it happens.`}
                  {m.automation_rate !== undefined && merged >= MIN_MERGES_FOR_RATE && ` ${pct(m.automation_rate)} of merges needed no edits.`}
                  {m.automation_rate !== undefined && merged > 0 && merged < MIN_MERGES_FOR_RATE && ` ${merged === 1 ? "One merge" : `${countWord(merged)} merges`} so far.`}{" "}
                  <Link href="/spend/">Spend</Link>
                </p>
              </div>
            </section>
          )}
          <section>
            <h2 className="part">{goalList.length === 1 ? "Standing goal" : "Standing goals"}</h2>
            {goalList.length === 0 ? (
              <p className="muted">None. The factory takes requests in the order they come.</p>
            ) : (
              goalList.map((g) => (
                <p className="goal" key={g.id}>
                  {g.text}
                  <span>
                    {g.lane === null ? "Any work" : pipeName(g.lane)}
                    {g.until !== null ? `, until ${day(g.until)}` : ""}
                  </span>
                </p>
              ))
            )}
            <Link href="/factory/#goals">Manage goals</Link>
          </section>
          {index.state === "ready" && index.data?.health?.gardening_schedule_active !== false && (
            <section>
              <h2 className="part">Tonight</h2>
              <p className="muted">Gardening tidies the code nightly{hour === null ? "" : ` at ${hourLocal(hour)}`}, and lowers the guardrail baselines a little each time.</p>
            </section>
          )}
        </aside>
      </div>
      {stalled.length > 0 && <span className="vh" role="status">{stalled.length} {stalled.length === 1 ? "run has" : "runs have"} stopped responding.</span>}
    </main>
  );
}

/**
 * The briefing's final layout drawn in grey, shown until every record the page judges has arrived.
 *
 * It keeps the page from jumping when the real text lands, and from claiming "Nothing needs you" or
 * naming a request by its raw id for the second or two the records take to load.
 */
function BriefingSkeleton() {
  return (
    <main className="wrap" aria-busy="true">
      <section className="lede">
        <p className="when">{whenLine()}</p>
        <h1>
          <Skel size="head" />
          <span className="vh">Reading the factory&rsquo;s records</span>
        </h1>
        <p className="rest">
          <Skel size="long" />
        </p>
      </section>
      <div className="cols">
        <div className="main-col">
          <h2 className="part">
            <span>Waiting on you</span>
          </h2>
          <div className="skel-card">
            <Skel size="short" />
            <Skel size="long" />
            <Skel size="mid" />
          </div>
        </div>
        <aside className="rail" aria-hidden="true">
          <section>
            <Skel size="short" />
            <Skel size="long" />
          </section>
        </aside>
      </div>
    </main>
  );
}

/**
 * An amber item for an audit that found something a person should act on: a
 * merge whose checks failed or never ran, a direct push, a stale workflow.
 * Nothing in the factory is broken, so it is not red; it names the one
 * action that fixes it.
 */
function AuditCare({ file }: { file: AuditFile }) {
  const { client, act, repo, held } = useApp();
  const pr = file.prs?.[0];
  const recompile = /factory-recompile/.test(file.action ?? "");
  return (
    <article className="item care">
      <div className="where">
        <span className="tag care">Needs you</span>
        <span>{ago(file.at)}</span>
      </div>
      <h3>{file.headline}</h3>
      {file.action !== null && <p>{file.action}</p>}
      <div className="acts">
        {recompile && (
          <button className="btn small" type="button" disabled={held("run-start:factory-recompile.yml")} onClick={() => void act(() => client.runWorkflowNow("factory-recompile.yml"), "Started factory-recompile.", "run-start:factory-recompile.yml")}>
            {held("run-start:factory-recompile.yml") ? "Starting…" : "Recompile now"}
          </button>
        )}
        {pr !== undefined && <Out href={`https://github.com/${repo}/pull/${pr}`}>Open #{pr}</Out>}
        {file.run_url !== undefined && <Out href={file.run_url}>Open the audit</Out>}
      </div>
    </article>
  );
}

/**
 * A red briefing item for an audit that could not run at all: the one audit
 * result that means the factory itself is failing.
 *
 * It stays until a later run of that workflow succeeds. The link is the
 * Actions log the dashboard already has for that run.
 *
 * run: the failed factory-audit run to show.
 */
function AuditAlarm({ run }: { run: AuditWorkflowRun }) {
  const { client, act, held } = useApp();
  return (
    <article className="item alarm">
      <div className="where">
        <span className="tag stop">Audit could not run</span>
        <span>{ago(run.created_at)}</span>
      </div>
      <h3>The factory audit could not run</h3>
      <p>factory-audit stopped before it could judge what landed. It stays here until a fresh run of that workflow finishes.</p>
      <div className="acts">
        <button
          className="btn small"
          type="button"
          disabled={held("run-start:factory-audit.yml")}
          onClick={() => void act(() => client.runWorkflowNow("factory-audit.yml"), "Started factory-audit. Refresh in a minute to check.", "run-start:factory-audit.yml")}
        >
          {held("run-start:factory-audit.yml") ? "Starting…" : "Run audit now"}
        </button>
        <Out href={run.html_url}>Open the run</Out>
      </div>
    </article>
  );
}
