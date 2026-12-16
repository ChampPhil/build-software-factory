"use client";

import { useEffect, useState } from "react";
import type { WorkflowRunSummary } from "@/lib/github";
import { storedEnforcement } from "@/lib/settings";
import { useActions, useFactoryState, useHealthIssues, useWriters } from "@/lib/data";
import { ago, workflowName } from "@/lib/view";
import { useApp } from "@/components/app";
import { AskFactory, HarnessSummaryCard, NotifySetting, SettingsForm } from "@/components/settings";
import { WorkflowState } from "@/components/run-view";
import { Check, Cross, Loading, Out, Skel } from "@/components/ui";
import { useTitle } from "@/components/title";
import { EmptyFactoryNote } from "@/components/empty-factory";

const SECTIONS = [
  ["settings", "Settings"],
  ["workflows", "Workflows"],
  ["people", "People"],
  ["health", "Health"],
  ["install", "Installation"],
  ["ask", "Ask for a change"],
] as const;

/** Workflows that can be started by hand with no input. The rest start from a request or an event. */
const RUNNABLE = new Set(["factory-schedule.yml"]);
/** What each workflow the factory installs does. A workflow not listed here is shown under its own name. */
const WHAT: Readonly<Record<string, string>> = {
  "factory-chat.yml": "Chief of Staff chat and direct factory edits",
  "factory-work.yml": "Builds, verifies, opens pull requests, and fixes conflicts",
  "factory-check.yml": "Protected path policy, Factory-Clear, pull request reviews, and CI repairs",
  "factory-schedule.yml": "Scheduled gardening, hardening, and upgrade checks",
};

/**
 * The problems the factory reported about itself, one row each, grouped by what failed.
 *
 * GitHub's agent tooling files a fresh issue every time a workflow fails, so the same failure can
 * repeat many times. Repeats collapse under one heading with a count and a "Close all" button.
 *
 * issues: the open health issues; closeOne and closeMany close them on GitHub.
 */
function HealthIssues({
  issues,
  held,
  closeOne,
  closeMany,
}: {
  issues: readonly { number: number; title: string; html_url: string }[];
  held: (key: string) => boolean;
  closeOne: (n: number) => void;
  closeMany: (ns: readonly number[]) => void;
}) {
  const groups = new Map<string, typeof issues[number][]>();
  for (const i of issues) {
    const key = i.title.replace(/^\[aw\]\s*/i, "").replace(/\s*[-\u2013\u2014:]?\s*#?\d+\s*$/, "").trim() || i.title;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  return (
    <div className="health-issues">
      <h3>Problems the factory reported about itself</h3>
      {[...groups.entries()].map(([name, list]) => (
        <div className="health-group" key={name}>
          <div className="health-head">
            <b>{name}</b>
            <span className="part-count">{list.length}</span>
            {list.length > 1 && (
              <button
                className="btn small quiet"
                type="button"
                disabled={held(`issue-group:${name}`)}
                onClick={() => closeMany(list.map((i) => i.number))}
              >
                {held(`issue-group:${name}`) ? "Closing…" : "Close all"}
              </button>
            )}
          </div>
          <ul className="health-rows">
            {list.map((i) => (
              <li key={i.number}>
                <Cross /> <Out href={i.html_url}>#{i.number} {i.title}</Out>
                <button
                  className="btn small"
                  type="button"
                  disabled={held(`issue-gone:${i.number}`)}
                  onClick={() => closeOne(i.number)}
                >
                  {held(`issue-gone:${i.number}`) ? "Closing…" : "Close"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** How the factory runs here: what it may spend, what merges itself, what it is focused on, and what it runs on. */
export default function Factory() {
  const { client, settings, installed, act, repo, version, held } = useApp();
  useTitle("Factory");
  const factoryState = useFactoryState(client, version);
  const stateDoc = factoryState.state === "ready" ? factoryState.data : null;
  const writers = useWriters(client);
  const actions = useActions(client, version);
  const healthIssues = useHealthIssues(client, version);
  // The shared list holds the newest runs of everything; a quiet workflow can fall off it, so ask for its own last run.
  const [fetched, setFetched] = useState<Record<number, WorkflowRunSummary | null>>({});
  useEffect(() => {
    const list = actions.state === "ready" ? actions.data : null;
    if (list === null) return;
    for (const w of list.workflows) {
      if (list.runs.some((r) => r.workflow_id === w.id) || w.id in fetched) continue;
      void client.lastRunOf(w.id).then((r) => setFetched((f) => ({ ...f, [w.id]: r }))).catch(() => setFetched((f) => ({ ...f, [w.id]: null })));
    }
  }, [actions, client, fetched]);
  const name = repo.split("/")[1] ?? repo;

  return (
    <main className="wrap">
      <header className="page-head">
        <h1>Factory</h1>
        <p className="rest">How the factory runs on {name}: what it may spend, what it merges by itself, and what it runs on.</p>
      </header>
      <div className="fac">
        <nav className="subnav" aria-label="Factory sections">
          {SECTIONS.map(([id, label]) => (
            <a key={id} href={`#${id}`}>
              {label}
            </a>
          ))}
        </nav>
        <div className="fac-main">
          {factoryState.state !== "loading" && stateDoc === null && <EmptyFactoryNote installed={installed} />}

          <section id="settings">
            <h2 className="sect">Settings</h2>
            {settings.state === "loading" && <Loading what="the settings" />}
            {settings.state === "ready" && settings.data === null && <p className="muted">There&rsquo;s no settings file yet. Setup writes it.</p>}
            {settings.state === "ready" && settings.data !== null && (
              <>
                <HarnessSummaryCard yaml={settings.data} />
                <SettingsForm yaml={settings.data} enforcement={storedEnforcement(settings.data)} />
              </>
            )}
            <NotifySetting />
          </section>

          <section id="workflows">
            <h2 className="sect">Workflows</h2>
            <p className="muted">The GitHub Actions workflows the factory installed. Run any that can start by hand, or re-run one whose last run failed.</p>
            {actions.state === "loading" && <Loading what="the workflows" />}
            {actions.state === "ready" && actions.data === null && <p className="muted">This sign-in can&rsquo;t read GitHub Actions, so the workflows aren&rsquo;t shown. <Out href={`https://github.com/${repo}/actions`}>See them on GitHub</Out></p>}
            {actions.state === "ready" && actions.data !== null && actions.data.workflows.length === 0 && <p className="muted">No factory workflows on this repository yet.</p>}
            {actions.state === "ready" && actions.data !== null && actions.data.workflows.length > 0 && (
              <div className="table wf-t" role="table" aria-label="Workflows">
                {actions.data.workflows.map((w) => {
                  const file = w.path.split("/").pop() ?? w.path;
                  const last = actions.data!.runs.find((r) => r.workflow_id === w.id) ?? fetched[w.id] ?? undefined;
                  return (
                    <div className="tr" role="row" key={w.id}>
                      <span role="cell" className="t">
                        <b>{WHAT[file] ?? workflowName(file)}</b>
                        <small>
                          <code>{file}</code>
                          {w.state !== "active" ? `, ${w.state.replace(/_/g, " ")}` : ""}
                        </small>
                      </span>
                      <span role="cell" className="wf-state">
                        {last === undefined ? <span className="muted">No recent run</span> : <><WorkflowState run={last} /><small>{ago(last.created_at)}</small></>}
                      </span>
                      <span role="cell" className="r">
                        {last?.conclusion === "failure" && (
                          <button className="btn small" type="button" disabled={held(`run-rerun:${last.id}`)} onClick={() => void act(() => client.rerunFailedJobs(last.id), "Re-running the failed jobs.", `run-rerun:${last.id}`)}>
                            {held(`run-rerun:${last.id}`) ? "Re-running…" : "Re-run failed jobs"}
                          </button>
                        )}
                        {last !== undefined && last.status !== "completed" && (
                          <button className="btn small" type="button" disabled={held(`run-cancel:${last.id}`)} onClick={() => void act(() => client.cancelWorkflowRun(last.id), "Cancelling.", `run-cancel:${last.id}`)}>
                            {held(`run-cancel:${last.id}`) ? "Cancelling…" : "Cancel"}
                          </button>
                        )}
                        {RUNNABLE.has(file) ? (
                          <button className="btn small" type="button" disabled={held(`run-start:${file}`)} onClick={() => void act(() => client.runWorkflowNow(file), `Started ${file}.`, `run-start:${file}`)}>
                            {held(`run-start:${file}`) ? "Starting…" : "Run now"}
                          </button>
                        ) : (
                          <small className="muted">Starts by itself</small>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section id="people">
            <h2 className="sect">People</h2>
            <p className="muted">Anyone with write access can start work. Requests from anyone else wait for one of you to let them start.</p>
            {writers.state === "ready" && writers.data === null && <p className="muted">This sign-in can&rsquo;t list who has access.</p>}
            {writers.state === "ready" && writers.data !== null && (
              <ul className="goals">
                {writers.data.map((w) => (
                  <li key={w.login}>
                    <span>
                      <b>{w.login}</b>
                      <small>{w.role === "admin" ? "Admin" : w.role === "maintain" ? "Maintain" : "Write"} access</small>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Out href={`https://github.com/${repo}/settings/access`}>Add or remove people on GitHub</Out>
          </section>

          <section id="health">
            <h2 className="sect">Health</h2>
            {healthIssues.state === "ready" && healthIssues.data.length > 0 && (
              <HealthIssues
                issues={healthIssues.data.filter((i) => !held(`issue-gone:${i.number}`))}
                held={held}
                closeOne={(n) => void act(() => client.setIssueState(n, "closed"), "Closed. It comes back only if the problem does.", `issue-gone:${n}`)}
                closeMany={(ns) => void act(async () => { for (const n of ns) await client.setIssueState(n, "closed"); }, `Closed ${ns.length}. They come back only if the problem does.`, `issue-group:${ns.join(",")}`)}
              />
            )}
            {factoryState.state === "loading" ? (
              <Skel size="long" />
            ) : stateDoc !== null ? (
              <ul className="plain-list ok-list">
                <li>
                  <Check />
                  {actions.state === "ready" && actions.data?.workflows.some((w) => w.path.endsWith("factory-schedule.yml") && w.state === "active")
                    ? "Scheduled gardening and hardening workflow is active."
                    : "Scheduled maintenance is configured in factory-schedule.yml."}
                </li>
                <li>
                  <Check />
                  {storedEnforcement(settings.state === "ready" ? settings.data : null) === "audit"
                    ? "Advisory mode: checks run on pull requests and report findings without blocking merges."
                    : "Strict mode: pull requests must pass the factory checks before merging."}
                </li>
                <li>
                  <Check />
                  Last state update {ago(stateDoc.updated_at)}.
                </li>
              </ul>
            ) : (
              <p className="muted">Nothing recorded yet. The first run writes it.</p>
            )}
          </section>

          <section id="install">
            <h2 className="sect">Installation</h2>
            {factoryState.state === "loading" ? (
              <Skel size="long" />
            ) : stateDoc === null ? (
              <p className="muted">Not set up yet.</p>
            ) : (
              <dl className="kv wide">
                <dt>Factory state</dt>
                <dd>Active (updated {ago(stateDoc.updated_at)})</dd>
                <dt>Records</dt>
                <dd>
                  Kept in this repository under <code>refs/factory/data</code>.
                </dd>
              </dl>
            )}
            <p className="muted small">
              To remove the factory, run <code>npx build-software-factory uninstall</code> in this repository.
            </p>
          </section>

          <section id="ask">
            <h2 className="sect">Ask for a change</h2>
            <p className="muted">For something there&rsquo;s no control for here. Say it in your own words; it&rsquo;s filed as a request and answered on the issue.</p>
            <AskFactory />
          </section>
        </div>
      </div>
    </main>
  );
}
