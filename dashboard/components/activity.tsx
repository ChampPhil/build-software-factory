"use client";

import { useState } from "react";
import type { GitHubClient } from "@/lib/github";
import type { ActivityDoc, RunFile } from "@/lib/types";
import { useActivity } from "@/lib/data";
import { bad } from "@/lib/live";
import { clockSince, glyph, lineText } from "@/components/live-feed";
import { costWords, dur, stepName } from "@/lib/view";
import { useBilling } from "@/components/app";
import { Loading, Out, Problem } from "@/components/ui";

/** How many lines a step shows before the rest is asked for. */
const FIRST = 8;

/**
 * Everything each step of a finished run showed while it ran, in the order it
 * happened: the same lines the live panel had, kept after the run ended.
 */
export function RunActivity({ client, run }: { client: GitHubClient | null; run: RunFile }) {
  const paths = run.activity ?? [];
  const docs = useActivity(client, paths);
  if (paths.length === 0) return <p className="muted small">This run kept no activity: it ran before the factory started keeping it, or no step got as far as reporting.</p>;
  if (docs.state === "loading") return <Loading what="what each step did" />;
  if (docs.state === "error") return <Problem error={docs.error} retry={docs.retry} />;
  const steps = [...docs.data].sort((a, b) => a.started_at.localeCompare(b.started_at));
  return (
    <div className="activity">
      {steps.map((d, i) => (
        <StepActivity key={`${d.actions_run}:${d.role}:${d.attempt}:${i}`} doc={d} repo={client?.repo ?? null} />
      ))}
    </div>
  );
}

function StepActivity({ doc, repo }: { doc: ActivityDoc; repo: string | null }) {
  const billing = useBilling();
  const [all, setAll] = useState(false);
  const lines = all ? doc.lines : doc.lines.slice(-FIRST);
  const hidden = doc.lines.length - lines.length;
  const took = Math.max(0, Math.round((Date.parse(doc.ended_at) - Date.parse(doc.started_at)) / 1000));
  return (
    <section className="activity-step" aria-label={`${stepName(doc.role)} activity`}>
      <div className="feed-head">
        <span className="now">
          {stepName(doc.role)}
          {doc.attempt > 1 ? `, try ${doc.attempt}` : ""}
        </span>
        <span className="clock">{dur(took)}</span>
        {doc.spent_usd !== null && <span>{costWords(doc.spent_usd, billing)}</span>}
        {doc.finished !== "success" && <span className="fresh quiet">stopped</span>}
        <span className="links">
          {repo !== null && doc.check_id !== null && <Out href={`https://github.com/${repo}/runs/${doc.check_id}`}>Check</Out>}
          {doc.run_url !== null && <Out href={doc.run_url}>Job</Out>}
        </span>
      </div>
      {hidden > 0 && (
        <button type="button" className="btn small quiet" onClick={() => setAll(true)}>
          Show the {hidden} earlier {hidden === 1 ? "line" : "lines"}
        </button>
      )}
      {doc.lines.length === 0 ? (
        <p className="muted small">It reported no lines.</p>
      ) : (
        <ol className="feed kept">
          {lines.map((l, i) => (
            <li key={`${l.at}|${i}`} className={bad(l) ? `${l.kind} bad` : l.kind}>
              <span className="g" aria-hidden="true">{glyph(l)}</span>
              <span className="txt">{lineText(l)}</span>
              <time dateTime={l.at} title={l.at}>+{clockSince(doc.started_at, Date.parse(l.at))}</time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
