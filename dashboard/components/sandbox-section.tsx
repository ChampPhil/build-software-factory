"use client";

import { useState } from "react";
import { explain, useApp } from "@/components/app";
import { Prose } from "@/components/prose";
import { useCheckRuns, usePolled, usePull } from "@/lib/data";
import { amendmentSummary, isAmendment, settledAmendments, waitsOnOwner } from "@/lib/amendments";
import type { PullSummary } from "@/lib/github";
import { ago } from "@/lib/view";

/**
 * The sandbox on the Briefing: amendments the factory has open (what each
 * changes and why, and the two actions when one waits on you), then what
 * happened to the recent ones. Nothing at all when there is no amendment to
 * speak of, so a quiet factory has a quiet page.
 */

function OpenAmendment({ pull }: { pull: PullSummary }) {
  const app = useApp();
  const detail = usePull(app.client, pull.number, app.version);
  const checks = useCheckRuns(app.client, pull.head.sha);
  const [busy, setBusy] = useState<"approve" | "close" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const summary = detail.state === "ready" ? amendmentSummary(detail.data?.body) : null;
  const waiting = checks.state === "ready" && waitsOnOwner(checks.data);

  const act = async (what: "approve" | "close"): Promise<void> => {
    setBusy(what);
    setError(null);
    try {
      if (what === "approve") {
        await app.client.approvePull(pull.number, "Approved from the factory dashboard.");
        await app.client.mergePull(pull.number, "squash");
      } else {
        await app.client.closePull(pull.number);
      }
      app.bump();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className={waiting ? "item ask sbx" : "item sbx"}>
      <div className="where">
        <span className={waiting ? "tag you" : "tag"}>{waiting ? "Waits for you" : "Checking"}</span>
        <span>Opened {ago(pull.created_at)}</span>
      </div>
      <h3>
        <a href={pull.html_url} target="_blank" rel="noopener noreferrer">
          {pull.title} #{pull.number}
        </a>
      </h3>
      {summary !== null ? (
        <Prose text={summary} className="sbx-sum" />
      ) : (
        <p className="muted small">{detail.state === "loading" ? "Reading what it changes…" : "Its description does not say what it changes; open it to see the diff."}</p>
      )}
      {waiting && (
        <div className="acts">
          <button className="btn go" type="button" disabled={busy !== null} onClick={() => void act("approve")}>
            {busy === "approve" ? "Merging…" : "Approve and merge"}
          </button>
          <button className="btn" type="button" disabled={busy !== null} onClick={() => void act("close")}>
            {busy === "close" ? "Closing…" : "Close it"}
          </button>
        </div>
      )}
      {error !== null && <p className="warn" role="alert">{error}</p>}
    </article>
  );
}

export function SandboxSection() {
  const app = useApp();
  const open = app.pulls.state === "ready" ? app.pulls.data.filter(isAmendment) : [];
  const closed = usePolled(() => app.client.pulls("closed"), 300_000, [app.client.repo, app.version]);
  const settled = closed.state === "ready" ? settledAmendments(closed.data) : [];
  if (open.length === 0 && settled.length === 0) return null;
  return (
    <section className="sandbox-sect" aria-labelledby="sandbox-h">
      <h2 className="part" id="sandbox-h">
        The sandbox
      </h2>
      {open.map((p) => (
        <OpenAmendment key={p.number} pull={p} />
      ))}
      {settled.length > 0 && (
        <ul className="sbx-history">
          {settled.map((s) => (
            <li key={s.number}>
              <span className={`sbx-how ${s.how}`}>{s.how === "merged" ? "Merged" : s.how === "not_needed" ? "No longer needed" : "Closed"}</span>
              <a href={s.url} target="_blank" rel="noopener noreferrer">
                {s.title} #{s.number}
              </a>
              <span className="muted">{ago(s.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
