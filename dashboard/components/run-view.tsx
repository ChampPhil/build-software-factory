"use client";

import Link from "next/link";
import { useState } from "react";
import { RunActivity } from "@/components/activity";
import type { LiveFile, RunFile } from "@/lib/types";
import type { WorkflowRunSummary } from "@/lib/github";
import { costMismatch, recordedModel, recordedTokens } from "@/lib/metrics";
import { hasNoDollarCap, NO_DOLLAR_CAP_NOTICE } from "@bsf/shared";
import { clock, costWords, dur, formatCost, pathFor, since, stepName, outcomeName, stationName, trailAt } from "@/lib/view";
import { Check, Cross, OutcomeBadge, Pending, Spin, Tries } from "@/components/ui";
import { LiveFeed, lineText, useNow } from "@/components/live-feed";
import { heartbeatState, nowWording, phaseTimes } from "@/lib/phase";
import { elapsedText } from "@/lib/phase";
import { useApp, useBilling } from "@/components/app";
import { RunHistory } from "@/components/run-history";
import { WhatRan } from "@/components/run-proof-gallery";
import type { RunAttemptRecord } from "@/lib/types";

/**
 * A model's name without the vendor prefix, or an empty string when the run
 * record holds no real model (a missing one, or the old "unknown" stand-in).
 *
 * m: the `model` field of a recorded step.
 */
const model = (m: string | undefined): string => (recordedModel(m) ?? "").replace(/^claude-/, "");

/** Each step and each gate attempt, in the order they happened. Supports both v1 and v2 run shapes. */
export function StepsAndGates({ run }: { run: RunFile }) {
  const billing = useBilling();
  const steps: RunFile["steps"] = Array.isArray(run.steps) ? run.steps : [];
  const rawGates = (run as unknown as { gates?: unknown }).gates;
  const v1Gates = Array.isArray(rawGates) ? (rawGates as RunFile["gates"]) : [];
  const tryList = (run as unknown as { attempts?: unknown }).attempts;
  const hasTries = Array.isArray(tryList) && tryList.length > 0;
  const v2Gates =
    !hasTries && !Array.isArray(rawGates) && rawGates !== null && typeof rawGates === "object"
      ? (Object.entries(rawGates as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v !== "skip") as [string, string][])
      : [];
  const v2GateLabel: Record<string, string> = {
    static: "Static checks",
    formal: "Formal proofs",
    prose: "Code rules",
    verifier: "Independent verifier",
  };
  return (
    <>
      {steps.length === 0 ? (
        v2Gates.length === 0 && !hasTries ? <p className="muted small">This run recorded no steps.</p> : null
      ) : (
        <ol className="steps-tl">
          {steps.map((s, i) => (
            <li className={s.exit ?? "ok"} key={i}>
              <span className="rung" aria-hidden="true" />
              <b>
                {stepName(s.role)}
                {(s.attempt ?? 1) > 1 ? `, try ${s.attempt}` : ""}
              </b>
              <span>{model(s.model)}</span>
              <span>{dur(s.duration_sec)}</span>
              <span>{(() => {
                const t = recordedTokens(s);
                return t === null ? "" : `${(t.in + t.out).toLocaleString("en-US")} tokens`;
              })()}</span>
              <span>{s.cost_usd === undefined ? "" : costWords(s.cost_usd, billing)}</span>
              <span className="exit">{s.exit === "ok" || s.exit === undefined ? "done" : s.exit}</span>
            </li>
          ))}
        </ol>
      )}
      {v2Gates.length > 0 && (
        <div className="gates">
          {v2Gates.map(([name, result]) => (
            <div className={`gate ${result === "skip" ? "skipped" : result}`} key={name}>
              {result === "pass" ? <Check /> : result === "fail" ? <Cross /> : <Pending />}
              <span>
                <b>{v2GateLabel[name] ?? name}</b>
                {result === "skip" ? ", skipped" : result === "pass" ? ", passed" : result === "fail" ? ", failed" : `, ${result}`}
              </span>
            </div>
          ))}
        </div>
      )}
      {v1Gates.length > 0 && (
        <div className="gates">
          {v1Gates.map((g, i) => (
            <div className={`gate ${g.result}`} key={i}>
              {g.result === "pass" ? <Check /> : g.result === "fail" ? <Cross /> : <Pending />}
              <span>
                <b>{g.gate === "static" ? "Static gate" : g.gate === "agent" ? "Agent verification" : "Verification gate"}</b>, try {g.attempt}
                {g.commit !== undefined && (
                  <>
                    , commit <code>{g.commit.slice(0, 7)}</code>
                  </>
                )}
                {g.coverage?.diff_pct !== undefined && `, ${g.coverage.diff_pct}% of new lines tested`}
                {g.result === "skipped" && ", skipped"}
                {(g.failures?.length ?? 0) > 0 && (
                  <ul>
                    {(g.failures ?? []).map((f, j) => (
                      <li key={j}>
                        <code>{f.rule}</code>
                        {f.file !== undefined && (
                          <>
                            {" "}in <code>{f.file}{f.line !== undefined ? `:${f.line}` : ""}</code>
                          </>
                        )}
                        {f.message !== undefined && `: ${f.message}`}
                      </li>
                    ))}
                  </ul>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** What talking the request through cost, on the run that built it. */
export function ConversationSpend({ run }: { run: RunFile }) {
  const billing = useBilling();
  const c = run.conversation;
  if (c === undefined) return null;
  return (
    <p className="muted small">
      {billing === "api_key" ? `The conversation before this run cost ${costWords(c.cost_usd, billing)}` : `The conversation before this run: ${costWords(c.cost_usd, billing)}`}
      {c.duration_sec === undefined ? "" : ` over ${dur(c.duration_sec)}`}, recorded as{" "}
      {c.runs.map((id, i) => (
        <span key={id}>
          {i > 0 ? ", " : ""}
          <Link href={`/runs/?id=${encodeURIComponent(id)}`}>{c.runs.length === 1 ? "its own run" : `run ${i + 1}`}</Link>
        </span>
      ))}
      . It is not part of this run&apos;s total.
    </p>
  );
}

/** One run, folded, inside a request. */
export function RunCard({ run, open }: { run: RunFile; open: boolean }) {
  const { client } = useApp();
  const gap = costMismatch(run);
  const billing = useBilling();
  // The activity is read only once the card has been opened.
  const [shown, setShown] = useState(open);
  return (
    <details className="run-card" open={open} onToggle={(e) => e.currentTarget.open && setShown(true)}>
      <summary>
        <span className="t">
          {outcomeName(run.outcome)}
          {run.pr != null ? `, PR #${run.pr}` : ""}
        </span>
        <span className="m">
          {clock(run.started_at)}{dur(run.duration_sec) ? `, ${dur(run.duration_sec)}` : ""}, {formatCost(run.cost_usd, (run as unknown as { billing_mode?: string }).billing_mode)}
        </span>
      </summary>
      <StepsAndGates run={run} />
      <WhatRan tries={(run as unknown as { attempts?: RunAttemptRecord[] }).attempts} gates={(() => { const g: unknown = (run as unknown as { gates?: unknown }).gates; return typeof g === "object" && g !== null && !Array.isArray(g) ? (g as Record<string, string>) : null; })()} />
      <ConversationSpend run={run} />
      {run.summary !== undefined && <p className="small">{run.summary}</p>}
      <RunHistory run={run} title="Run" />
      {shown && (run.activity?.length ?? 0) > 0 && <RunActivity client={client} run={run} />}
      {gap !== null && <p className="muted small">The steps add up to {costWords(run.cost_usd - gap, billing)}; the run recorded {costWords(run.cost_usd, billing)}, which is the figure used everywhere.</p>}
      <div className="acts">
        <Link className="btn quiet" href={`/runs/?id=${encodeURIComponent(run.id)}`}>
          Open the run
        </Link>
      </div>
    </details>
  );
}

/**
 * What the run is doing right now, between stations: "Spec done. Waiting for a runner to start Build, 1m 10s".
 * When the last heartbeat is older than `LIVE_HEARTBEAT_SEC` it says how long the run has been quiet
 * instead, in the warning colour, never as live.
 */
export function PhaseNow({ live, requestKind }: { live: LiveFile; requestKind?: string | null | undefined }) {
  const now = useNow();
  const text = nowWording(live, now, requestKind);
  const beat = heartbeatState(live.heartbeat_at ?? live.updated_at, now);
  if (text === null && beat.live) return null;
  return (
    <p className={beat.live ? "phase-now" : "phase-now quiet"} aria-live="polite">
      {text}
      {text !== null && !beat.live ? ". " : ""}
      {beat.live ? "" : `${beat.text.charAt(0).toUpperCase()}${beat.text.slice(1)}`}
    </p>
  );
}

/** How long a finished run spent in each phase. Nothing when the run recorded none. */
export function PhaseTimes({ run }: { run: RunFile }) {
  const rows = phaseTimes(run.phases);
  if (rows.length === 0) return null;
  return (
    <>
      <h2 className="sect">Where the time went</h2>
      <dl className="phase-times">
        {rows.map((r, i) => (
          <div key={i}>
            <dt>{r.label}</dt>
            <dd>{elapsedText(r.ms)}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** A run that is going now: where it is, how long, what it has spent. */
export function LiveRun({ live, title, requestKind }: { live: LiveFile; title?: string | undefined; requestKind?: string | null | undefined }) {
  const billing = useBilling();
  const spent = live.cost_usd_so_far;
  const path = pathFor(live.pipeline, requestKind);
  const at = trailAt(live.step);
  return (
    <section className="live-run" aria-label="Running now">
      {title !== undefined && <p className="muted small" title={title}>{title}</p>}
      <p className="live-line">
        <Spin />
        {stepName(live.step)}
        {(typeof live.detail === "string" && live.detail !== "") || (typeof live.phase === "string" && live.phase !== "") ? <span className="muted">: {typeof live.detail === "string" && live.detail !== "" ? live.detail : (live.phase as string)}</span> : null}
        {(live.attempt ?? 1) > 1 ? `, try ${live.attempt} of ${live.of ?? 3}` : ""}.
        <Tries attempt={live.attempt ?? 1} of={live.of ?? 3} />
      </p>
      <span className="trail" aria-hidden="true">
        {path.map((p, j) => (
          <i key={p} className={j < at ? "ok" : j === at ? "at" : ""}>
            {stationName(p, requestKind)}
          </i>
        ))}
      </span>
      <PhaseNow live={live} requestKind={requestKind} />
      <div className="live-figs">
        <div>
          <span className="fig">{since(live.started_at) || "just now"}</span>
          <span>so far</span>
        </div>
        <div>
          <span className="fig">{costWords(spent, billing)}</span>
          <span>{billing === "api_key" ? "spent so far" : "so far"}</span>
        </div>
        {live.attempt !== undefined ? (
          <div>
            <span className="fig">
              {live.attempt} of {live.of ?? 3}
            </span>
            <span>attempt</span>
          </div>
        ) : (
          <div>
            <button className="fig mono copy" type="button" title={`Copy the run id (${live.run})`} onClick={() => void navigator.clipboard?.writeText(live.run)}>
              {live.run.slice(-6)}
            </button>
            <span>run</span>
          </div>
        )}
      </div>
      {hasNoDollarCap(billing) && <p className="muted small">{NO_DOLLAR_CAP_NOTICE}</p>}
      <LiveFeed live={live} />
    </section>
  );
}

/** The latest thing a run did, as one muted line, for rows that cannot afford a list. Says so when the run has gone quiet. */
export function PhaseLine({ live, requestKind }: { live: LiveFile; requestKind?: string | null | undefined }) {
  const now = useNow(5000);
  const last = live.feed?.lines.at(-1);
  const text = last !== undefined ? lineText(last) : nowWording(live, now, requestKind);
  const beat = heartbeatState(live.heartbeat_at ?? live.updated_at, now);
  if (text === null && beat.live) return null;
  return <span className={beat.live ? "phase-line" : "phase-line quiet"}>{beat.live ? text : (text === null ? beat.text : `${text}. ${beat.text}`)}</span>;
}

export function WorkflowState({ run }: { run: WorkflowRunSummary }) {
  if (run.status !== "completed") return <><Spin /> Running</>;
  if (run.conclusion === "success") return <><Check /> Passed</>;
  if (run.conclusion === "cancelled" || run.conclusion === "skipped") return <>{run.conclusion === "cancelled" ? "Cancelled" : "Skipped"}</>;
  return <><Cross /> Failed</>;
}

export { OutcomeBadge };
