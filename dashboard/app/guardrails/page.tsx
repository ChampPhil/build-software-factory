"use client";

import type { ReactNode } from "react";
import { day, plural } from "@/lib/view";
import { GUARD_KINDS, groupByKind, oldCasesFor, oldCasesTotal, originWords, proposedOf, scopeWords, type GuardrailEntry } from "@/lib/guardrails";
import { useFactoryState } from "@/lib/data";
import { useApp } from "@/components/app";
import { Bar, EmptyState, Loading, Problem } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

/**
 * The rules the code must keep: what is waiting for a person, what is in force (in four kinds,
 * each named by what it does), and the old cases still to clear.
 */
export default function Guardrails() {
  const { client, guardrails, act, installed, held, version, factoryState: sharedState } = useApp();
  useTitle("Guardrails");
  const localFactoryState = useFactoryState(sharedState ? null : client, version);
  const factoryState = sharedState ?? localFactoryState;
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;

  if (guardrails.state === "loading") return <Page><Loading what="the guardrails" /></Page>;
  if (guardrails.state === "error") return <Page><Problem error={guardrails.error} retry={guardrails.retry} /></Page>;
  const { list, baselines, coverage } = guardrails.data;
  const nothing = list === null && baselines === null && coverage === null;
  const waiting = proposedOf(list ?? []).filter((g) => !held(`guardrail-decided:${g.id}`));
  const groups = groupByKind(list ?? [])
    .map((g) => ({ ...g, items: g.items.filter((e) => !held(`guardrail-decided:${e.id}`)) }))
    .filter((g) => g.items.length > 0);
  const inForce = groups.reduce((n, g) => n + g.items.length, 0);
  const oldRules = Object.entries(baselines?.rules ?? {}).sort((a, b) => Number(a[1].retired === true) - Number(b[1].retired === true) || b[1].count - a[1].count);
  const oldLeft = oldCasesTotal(baselines);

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
              <EmptyState title="Nothing is waiting.">When the factory spots a rule worth keeping, it shows here for you to turn on.</EmptyState>
            ) : (
              waiting.map((g) => (
                <article className="cand" key={g.id}>
                  <h3>{g.title}</h3>
                  {g.rule !== "" && <p>{g.rule}</p>}
                  {g.why !== "" && <p className="muted small">Why: {g.why}</p>}
                  <p className="muted small">
                    {kindLabel(g)}. {scopeWords(g)}.{originWords(g.origin) !== "" ? ` ${originWords(g.origin)}.` : ""}
                  </p>
                  <p className="muted small">Turning it on asks the Chief of Staff to open a change for you to review.</p>
                  <div className="acts">
                    <button className="btn go" type="button" onClick={() => void act(() => client.turnOnGuardrail(g.id), "Asked the Chief of Staff to turn it on. It opens a change for you to review.", `guardrail-decided:${g.id}`)}>
                      Turn it on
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
                        <button className="btn small" type="button" onClick={() => void act(() => client.removeGuardrail(e.id), "Asked the Chief of Staff to remove it. It opens a change for you to review.", `guardrail-decided:${e.id}`)}>
                          Remove
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>

          <section>
            <h2 className="sect">
              Old cases to clear {oldRules.length > 0 && <span className="muted">{plural(oldLeft, "case")} left</span>}
            </h2>
            {oldRules.length === 0 ? (
              <EmptyState title="No old cases.">Every rule is checked in full. When a new rule is broken by code that already exists, the places are listed here, and the factory takes them off as it fixes them.</EmptyState>
            ) : (
              <>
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
                    <span role="cell" className="r">
                      {r.retired === true ? 0 : r.count}
                      {r.initial !== undefined && r.initial > (r.retired === true ? 0 : r.count) && <small>down from {r.initial}</small>}
                    </span>
                  </div>
                ))}
              </div>
              <p className="muted small">Old cases are the places that already broke a rule when it went in. They may stay for now, but no new ones may be added. The factory takes them off this list as it fixes them, and a rule with none left is checked in full.</p>
              </>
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
