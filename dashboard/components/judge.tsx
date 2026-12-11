"use client";

import { useEffect, useState } from "react";
import { usePolled, type Loaded } from "@/lib/data";
import type { CheckRunSummary, GitHubClient } from "@/lib/github";
import { ago } from "@/lib/view";
import { Check, Spin } from "@/components/ui";
import {
  isPicture, judgeJob, judgeView, nextAfterNo, readEveryMs, waitingParts,
  type JudgeRecord, type JudgeSurface, type WaitingRecord,
} from "@/lib/judge";

/**
 * The acceptance judge and the reason a change is parked, on the pull request page.
 *
 * Two small files on the data ref feed it: the judge's progress and the
 * request's `waiting` note. The judge's file is read every five seconds while
 * its job runs and not at all once it has an answer for this commit.
 */

interface RequestDoc {
  readonly status?: string;
  readonly waiting?: WaitingRecord;
}

/** The request's own file: its status and why it is parked. One read every half minute. */
export function useRequestWaiting(client: GitHubClient | null, workItem: string | null): Loaded<RequestDoc | null> {
  const load = client === null || workItem === null ? null : () => client.fileFromRef<RequestDoc>(`work-items/${workItem}.json`).catch(() => null);
  return usePolled(load, 30_000, [client?.repo, workItem]);
}

/**
 * The judge's progress record, read on a schedule it sets itself: fast while the
 * job runs, slow while other checks run, and never again once it has an answer.
 */
function useJudgeRecord(client: GitHubClient | null, workItem: string | null, head: string | null, checks: readonly CheckRunSummary[]): JudgeRecord | null | undefined {
  const [record, setRecord] = useState<JudgeRecord | null | undefined>(undefined);
  const job = judgeJob(checks);
  const checksRunning = checks.some((c) => c.status !== "completed");
  useEffect(() => {
    if (client === null || workItem === null || head === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: JudgeRecord | null | undefined = undefined;
    const tick = async (): Promise<void> => {
      if (document.hidden) {
        timer = setTimeout(() => void tick(), 5_000);
        return;
      }
      try {
        last = await client.fileFromRef<JudgeRecord>(`judge/${workItem}.json`).catch(() => null);
      } catch {
        last = null;
      }
      if (!alive) return;
      setRecord(last);
      const every = readEveryMs(last, head, job, checksRunning);
      if (every !== null) timer = setTimeout(() => void tick(), every);
    };
    void tick();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, workItem, head, job, checksRunning]);
  return record;
}

/** The clock, ticking once a second only while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** Where each capture is kept, from the judge's stored answer. */
interface StoredJudge {
  readonly acceptance?: {
    readonly commit?: string;
    readonly captures?: readonly { readonly surface: string; readonly file: string; readonly media_prefix: string }[];
  };
}

function useStoredCaptures(client: GitHubClient | null, workItem: string | null, head: string | null, wanted: boolean): readonly { surface: string; file: string; media_prefix: string }[] {
  const load = client === null || workItem === null || head === null || !wanted ? null : () => client.fileFromRef<StoredJudge>(`reports/${workItem}/acceptance.json`).catch(() => null);
  const r = usePolled(load, 120_000, [client?.repo, workItem, head, wanted]);
  return r.state === "ready" && r.data?.acceptance?.commit === head ? [...(r.data.acceptance.captures ?? [])] : [];
}

/** A stored picture, as an object URL. */
function Shot({ client, path, alt }: { client: GitHubClient; path: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    client.mediaFile(path).then(
      (blob) => {
        if (!alive) return;
        if (blob === null) return setFailed(true);
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [client, path]);
  if (failed) return <span className="judge-shot gone">The picture is no longer kept.</span>;
  return url === null ? <span className="judge-shot gone">Loading the picture</span> : <img className="judge-shot" src={url} alt={alt} />;
}

function Amber() {
  return (
    <svg className="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="8" fill="var(--care)" />
      <path d="M8 4.2v4.6" stroke="var(--sheet)" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="8" cy="11.5" r="1" fill="var(--sheet)" />
    </svg>
  );
}

function SurfaceRow({ s, client, where }: { s: JudgeSurface; client: GitHubClient; where: ReadonlyMap<string, string> }) {
  const mark = s.state === "accepted" ? <Check /> : s.state === "refused" ? <Amber /> : <Spin />;
  return (
    <li className={`judge-surface ${s.state}`} data-state={s.state}>
      <div className="judge-surface-head">
        <span className="mark">{mark}</span>
        <b>{s.name}</b>
        <span className="muted small">
          {s.state === "waiting" ? `a ${s.kind}, not answered yet` : s.state === "accepted" ? `a ${s.kind}: the person who asked would accept it` : `a ${s.kind}: they would not accept it`}
        </span>
      </div>
      {s.state === "waiting" && s.shown.length > 0 && <p className="muted small judge-shown">Shown: {s.shown.join(", ")}</p>}
      {s.problems.map((p, i) => {
        // A problem that names no picture is shown beside the first one stored for its surface.
        const file = p.file ?? where.get(`${s.name}\n`);
        const path = file === undefined ? null : where.get(`${s.name}\n${file}`) ?? null;
        return (
          <div className="judge-problem" key={i}>
            <p>{p.what}</p>
            {file !== undefined && path !== null && isPicture(file) && <Shot client={client} path={path} alt={`What the judge looked at: ${file}`} />}
            {file !== undefined && (path === null || !isPicture(file)) && <p className="muted small">Seen in {file}.</p>}
          </div>
        );
      })}
    </li>
  );
}

/**
 * The judge's card and the waiting note for one pull request.
 *
 * @param client - the signed-in client
 * @param workItem - the request, or null when the pull request has none
 * @param head - the pull request's commit
 * @param checks - the checks reported on that commit
 * @param request - the request's own file (its status and why it is parked)
 */
export function JudgePanel({ client, workItem, head, checks, request }: {
  client: GitHubClient;
  workItem: string | null;
  head: string | null;
  checks: readonly CheckRunSummary[];
  request: RequestDoc | null;
}) {
  const record = useJudgeRecord(client, workItem, head, checks);
  const job = judgeJob(checks);
  const running = record !== undefined && record !== null && record.commit === head && (record.state === "starting" || record.state === "asking");
  const now = useNow(running);
  const view = judgeView(record ?? null, head, job, now);
  const refused = view.kind === "no";
  const captures = useStoredCaptures(client, workItem, head, refused);
  const where = new Map<string, string>();
  for (const c of captures) {
    where.set(`${c.surface}\n${c.file}`, `${c.media_prefix}/${c.file}`);
    // The surface's first picture (else its first file) stands in for a problem that names none; the key with no file holds its name.
    const first = where.get(`${c.surface}\n`);
    if (first === undefined || (isPicture(c.file) && !isPicture(first))) where.set(`${c.surface}\n`, c.file);
  }
  const waiting = request?.waiting ?? null;
  return (
    <>
      {waiting !== null && <WaitingNote waiting={waiting} />}
      {view.kind !== "hidden" && (
        <section className={`judge ${view.kind}`} aria-label="The acceptance judge" data-judge={view.kind}>
          {view.kind === "queued" ? (
            <>
              <h2 className="sect">The acceptance judge</h2>
              {view.lines.map((l, i) => <p key={i} className={i === 0 ? "judge-lead" : "muted"}>{l}</p>)}
            </>
          ) : (
            <>
              <h2 className="sect">The acceptance judge</h2>
              <p className="judge-lead">
                {view.kind === "working" && <Spin />} {view.headline}
              </p>
              {view.lines.map((l, i) => <p key={i} className="muted">{l}</p>)}
              {(view.kind === "working" || view.kind === "yes" || view.kind === "no") && view.surfaces.length > 0 && (
                <ul className="judge-surfaces">
                  {view.surfaces.map((s) => <SurfaceRow key={s.name} s={s} client={client} where={where} />)}
                </ul>
              )}
              {view.kind === "no" && <p className="judge-next"><b>What happens next.</b> {nextAfterNo(waiting, request?.status)}</p>}
            </>
          )}
        </section>
      )}
    </>
  );
}

/** What a parked change waits for, what ends the wait and since when. Amber: waiting is not broken. */
export function WaitingNote({ waiting }: { waiting: WaitingRecord }) {
  const w = waitingParts(waiting);
  return (
    <section className={`waiting-note${w.acting ? " acting" : ""}`} aria-label="What the factory is waiting for" data-waiting={waiting.state}>
      <p className="waiting-lead">{w.acting ? <Spin /> : null} {w.acting ? "The factory is working on this." : "The factory is waiting."}</p>
      <dl>
        <dt>{w.acting ? "What it is doing" : "Waiting for"}</dt>
        <dd>{w.what}</dd>
        <dt>It ends when</dt>
        <dd>{w.ends}</dd>
        <dt>Since</dt>
        <dd>{ago(w.since)}</dd>
      </dl>
    </section>
  );
}
