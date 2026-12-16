"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useFactoryState, useImprovement, useRunFiles } from "@/lib/data";
import { reviewDueNow, reviewInputFrom } from "@/lib/review-due";
import { day, pct, plural } from "@/lib/view";
import { GUARD_KINDS, auditSummary, groupByKind, oldCasesFor, oldCasesTotal, originWords, proposedOf, scopeWords, type GuardrailEntry } from "@/lib/guardrails";
import type { ReviewFile } from "@/lib/types";
import { useApp } from "@/components/app";
import { Bar, EmptyState, Loading, Problem } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

/**
 * The rules the code must keep: what is waiting for a person, what is in force (in four kinds,
 * each named by what it does), the old cases still to clear, and when the whole codebase was last
 * checked. Below that, the factory's review of its own recent work.
 */
export default function Guardrails() {
  const { client, guardrails, act, installed, compose, demo, index, held, version, factoryState: sharedState } = useApp();
  useTitle("Guardrails");
  const localFactoryState = useFactoryState(sharedState ? null : client, version);
  const factoryState = sharedState ?? localFactoryState;
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const improvement = useImprovement(client);
  const recent = [
    ...new Set([
      ...(stateDoc?.recent_runs.map((r) => r.id) ?? []),
      ...(index.state === "ready" ? (index.data?.recent_runs ?? []) : []),
    ]),
  ];
  const runFiles = useRunFiles(client, recent.slice(0, 60));

  if (guardrails.state === "loading") return <Page><Loading what="the guardrails" /></Page>;
  if (guardrails.state === "error") return <Page><Problem error={guardrails.error} retry={guardrails.retry} /></Page>;
  const { list, baselines, coverage, audit } = guardrails.data;
  const nothing = list === null && baselines === null && coverage === null;
  const waiting = proposedOf(list ?? []).filter((g) => !held(`guardrail-decided:${g.id}`));
  const groups = groupByKind(list ?? [])
    .map((g) => ({ ...g, items: g.items.filter((e) => !held(`guardrail-decided:${e.id}`)) }))
    .filter((g) => g.items.length > 0);
  const inForce = groups.reduce((n, g) => n + g.items.length, 0);
  const oldRules = Object.entries(baselines?.rules ?? {}).sort((a, b) => Number(a[1].retired === true) - Number(b[1].retired === true) || b[1].count - a[1].count);
  const oldLeft = oldCasesTotal(baselines);
  const checked = auditSummary(audit);
  const reviews = improvement.state === "ready" ? improvement.data.reviews : [];
  const latest: ReviewFile | undefined = reviews[0];
  const due =
    runFiles.state === "ready" && improvement.state === "ready"
      ? reviewDueNow(reviewInputFrom(runFiles.data, latest?.window.to ?? null, new Date().toISOString()))
      : null;

  return (
    <Page>
      {nothing && factoryState.state !== "loading" && stateDoc === null && <EmptyFactoryNote installed={installed} />}
      <div className="cols">
        <div className="main-col">
          <section>
            <h2 className="sect">
              Waiting for you {waiting.length > 0 && <span className="count">{waiting.length}</span>}
            </h2>
            {waiting.length === 0 ? (
              <EmptyState title="Nothing is waiting.">When the factory spots a rule worth keeping, it shows here for you to turn on or turn down.</EmptyState>
            ) : (
              waiting.map((g) => (
                <article className="cand" key={g.id}>
                  <h3>{g.title}</h3>
                  {g.rule !== "" && <p>{g.rule}</p>}
                  {g.why !== "" && <p className="muted small">Why: {g.why}</p>}
                  <p className="muted small">
                    {kindLabel(g)}. {scopeWords(g)}.{originWords(g.origin) !== "" ? ` ${originWords(g.origin)}.` : ""}
                  </p>
                  <p className="muted small">Turning it on asks the factory to open a change for you to review. Turning it down means it is not proposed again.</p>
                  <div className="acts">
                    <button className="btn go" type="button" onClick={() => void act(() => client.decideGuardrail(g.id, "accept"), "Accepted. The factory turns it on in a change for you to review.", `guardrail-decided:${g.id}`)}>
                      Turn it on
                    </button>
                    <button className="btn" type="button" onClick={() => void act(() => client.decideGuardrail(g.id, "reject"), "Noted. It won't be proposed again.", `guardrail-decided:${g.id}`)}>
                      Not a guardrail
                    </button>
                  </div>
                </article>
              ))
            )}
          </section>

          <section>
            <h2 className="sect">
              In force <span className="muted">{plural(inForce, "guardrail")}</span>
            </h2>
            {inForce === 0 && <EmptyState title="Nothing is in force yet.">Setup writes the first guardrails from what the repository already says.</EmptyState>}
            {groups.map((g) => (
              <div className="guard-group" key={g.kind.id}>
                <h3 className="sub">
                  {g.kind.label} <span className="muted">{g.items.length}</span>
                </h3>
                <p className="muted small">
                  {g.kind.note} {g.kind.guards}
                </p>
                <ul className="guard-list">
                  {g.items.filter((e) => !held(`guardrail-decided:${e.id}`)).map((e) => {
                    const old = oldCasesFor(e, baselines);
                    return (
                      <li key={e.id} className="guard-row">
                        <span className="guard-name">{e.title}</span>
                        <span className={old !== null && old > 0 ? "badge" : "badge done"}>{old !== null && old > 0 ? `${plural(old, "old case")} left` : "On"}</span>
                        {e.rule !== "" && <span className="guard-source small">{e.rule}</span>}
                        <span className="guard-source muted small">
                          {scopeWords(e)}.{originWords(e.origin) !== "" ? ` ${originWords(e.origin)}.` : ""}
                          {e.why !== "" ? ` Why: ${e.why}` : ""}
                        </span>
                        <button className="btn small" type="button" onClick={() => void act(() => client.removeGuardrail(e.id), "Removal requested. The factory opens a change for you to review.", `guardrail-decided:${e.id}`)}>
                          Remove
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>

          {oldRules.length > 0 && (
            <section>
              <h2 className="sect">
                Old cases to clear <span className="muted">{plural(oldLeft, "case")} left</span>
              </h2>
              <div className="table rules-t" role="table" aria-label="Old cases to clear">
                <div className="tr th" role="row">
                  <span role="columnheader">Rule</span>
                  <span role="columnheader">Where they are</span>
                  <span role="columnheader">Checked by</span>
                  <span role="columnheader" className="r">Left</span>
                </div>
                {oldRules.map(([id, r]) => (
                  <div className="tr" role="row" key={id}>
                    <span role="cell" className="t">
                      <code>{id}</code>
                      {r.recorded_at !== undefined && <small>since {day(r.recorded_at)}</small>}
                    </span>
                    <span role="cell">
                      {r.retired === true || r.count === 0
                        ? "None left."
                        : Object.keys(r.by_file ?? {}).length > 0
                          ? Object.entries(r.by_file ?? {}).map(([f, n]) => `${f} (${n})`).join(", ")
                          : "Spread across the codebase."}
                    </span>
                    <span role="cell">{r.native ?? "the factory"}</span>
                    <span role="cell" className="r">{r.retired === true ? 0 : r.count}</span>
                  </div>
                ))}
              </div>
              <p className="muted small">Old cases are the places that already broke a rule when it went in. Nightly upkeep clears some, and the number can only go down.</p>
            </section>
          )}

          <section>
            <h2 className="sect">Last check of the whole codebase</h2>
            <p className={audit === null ? "muted" : ""}>{checked.said}</p>
            {audit !== null && checked.parts > 0 && <p className="muted small">Also tried by using the app, as the guardrails that need it describe: {checked.partNames.join(", ")}.</p>}
          </section>

          <section>
            <h2 className="sect">The factory&rsquo;s self-review</h2>
            {improvement.state === "loading" && <Loading what="the reviews" />}
            {latest === undefined && improvement.state === "ready" && <EmptyState title="No review yet.">The factory grades its own recent work every few days.</EmptyState>}
            {due !== null && (
              <p className="muted small">
                {due.due ? "A review is due now and the scheduled run will start one" : "No review is due yet; the scheduled run skips itself"}: {due.reason}. Run a review now always starts one.
              </p>
            )}
            {latest !== undefined && <Review review={latest} onAsk={(title) => compose({ title, details: "", goal: "", kind: "harden" })} />}
            <div className="acts">
              <button
                className="btn small"
                type="button"
                disabled={held("run-review")}
                onClick={() =>
                  void act(
                    () => client.runWorkflowNow(stateDoc !== null ? "factory-schedule.yml" : "factory-review.yml"),
                    "The review is running. It shows here when it finishes.",
                    "run-review",
                  )
                }
              >
                {held("run-review") ? "Starting…" : "Run a review now"}
              </button>
              {demo && <span className="muted small">In the demo this is refused, like every change.</span>}
            </div>
            {reviews.length > 1 && (
              <details className="past">
                <summary>{plural(reviews.length - 1, "earlier review")}</summary>
                <ul className="plain-list">
                  {reviews.slice(1).map((r) => (
                    <li key={r.id}>
                      {day(r.window.from)} to {day(r.window.to)}: {plural(r.window.runs, "run")}, {plural(r.problems.length, "problem")} sent to hardening.
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </div>

        <aside className="rail">
          <section>
            <h2 className="part">Coverage</h2>
            {coverage === null ? (
              <p className="muted">No coverage floor recorded.</p>
            ) : (
              <div className="cov">
                <Bar fraction={coverage.high_pct / 100} mark={coverage.floor_pct / 100} label={`${coverage.high_pct}% tested, floor ${coverage.floor_pct}%`} />
                <p>
                  <b>{coverage.high_pct}%</b> of lines are tested at best. A change may not take it below the floor of {coverage.floor_pct}%, and its own new lines need {coverage.diff_min_pct}%.
                </p>
                <p className="muted small">
                  {coverage.skips.count} of {coverage.skips.cap} allowed test skips used.
                </p>
              </div>
            )}
          </section>
          <section>
            <h2 className="part">How strict it is</h2>
            <p className="muted">
              {plural(inForce, "guardrail")} in force, {plural(oldLeft, "old case")} left to clear.
            </p>
          </section>
          {latest !== undefined && (
            <section>
              <h2 className="part">Last review</h2>
              <p className="muted">
                {day(latest.window.to)}, over {plural(latest.window.runs, "run")}. {pct(passRate(latest))} of scores passed.
              </p>
            </section>
          )}
        </aside>
      </div>
    </Page>
  );
}

const kindLabel = (g: GuardrailEntry): string => GUARD_KINDS.find((k) => k.id === g.kind)?.label ?? "";

function Page({ children }: { children: ReactNode }) {
  return (
    <main className="wrap">
      <header className="page-head">
        <h1>Guardrails</h1>
        <p className="rest">The rules your code must keep. Every change is held to them before you see it.</p>
      </header>
      {children}
    </main>
  );
}

const passRate = (r: ReviewFile): number => (r.scores.length === 0 ? 0 : r.scores.filter((s) => s.score > 2).length / r.scores.length);

function Review({ review, onAsk }: { review: ReviewFile; onAsk: (title: string) => void }) {
  const by = new Map<string, number[]>();
  for (const s of review.scores) by.set(s.criterion, [...(by.get(s.criterion) ?? []), s.score]);
  const rows = [...by.entries()].map(([criterion, scores]) => ({ criterion, avg: scores.reduce((a, b) => a + b, 0) / scores.length })).sort((a, b) => a.avg - b.avg);
  return (
    <>
      <p>
        {plural(review.window.runs, "run")} from {day(review.window.from)} to {day(review.window.to)}, each scored out of 5.
      </p>
      <div className="scores">
        {rows.map((r) => (
          <div className="score" key={r.criterion}>
            <span>{r.criterion.replace(/_/g, " ")}</span>
            <span className="bar">
              <i style={{ width: `${(r.avg / 5) * 100}%` }} />
            </span>
            <b>{r.avg.toFixed(1)}</b>
          </div>
        ))}
      </div>
      {(review.problems.length > 0 || (review.unrouted?.length ?? 0) > 0) && (
        <>
          <h3 className="sub">What it found, and what it did about it</h3>
          <ul className="plain-list">
            {review.problems.map((p, i) => (
              <li key={i}>
                <b>{p.title}</b> ({plural(p.runs.length, "run")}). Sent to hardening
                {p.work_item !== undefined && (
                  <>
                    {" "}as <Link href={`/request/?id=${encodeURIComponent(p.work_item)}`}>{p.work_item}</Link>
                  </>
                )}
                {p.pr !== undefined ? `, merged in #${p.pr}` : ", queued"}.
              </li>
            ))}
            {sameLeftForYou(review.unrouted ?? []).map(({ u, n }, i) => (
              <li key={`u${i}`}>
                <b>Left for you{n > 1 ? ` (${n} times)` : ""}:</b> {u.reason} {u.detail ?? ""}{" "}
                <button className="link" type="button" onClick={() => onAsk(u.reason.replace(/\.$/, ""))}>
                  Make it a request
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** The same reason and detail listed once, with how many times it came up. */
function sameLeftForYou<T extends { reason: string; detail?: string | undefined }>(all: readonly T[]): readonly { u: T; n: number }[] {
  const seen = new Map<string, { u: T; n: number }>();
  for (const u of all) {
    const key = `${u.reason} ${u.detail ?? ""}`;
    const at = seen.get(key);
    if (at === undefined) seen.set(key, { u, n: 1 });
    else at.n += 1;
  }
  return [...seen.values()];
}
