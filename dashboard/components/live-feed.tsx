"use client";

import { useEffect, useState } from "react";
import type { GitHubClient } from "@/lib/github";
import type { LiveFile } from "@/lib/types";
import { bad, freshness, useLiveProgress, type LiveLine, type LiveProgress } from "@/lib/live-progress";
import type { Loaded } from "@/lib/data";
import { usd } from "@/lib/view";
import { heartbeatState } from "@/lib/phase";
import { plainText } from "@/lib/markdown";

/** Seconds since an instant, ticking on the client. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

/** `6m 10s`, `1h 4m`. */
export function clockSince(fromIso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(fromIso)) / 1000));
  if (!Number.isFinite(s)) return "";
  const m = Math.floor(s / 60);
  return m === 0 ? `${s}s` : m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}


/** A line as it reads: what the agent said is Markdown, shown as its words. */
export const lineText = (l: LiveLine): string => (l.kind === "say" || l.kind === "done" ? plainText(l.text) : l.text.replace(/`/g, ""));

/** A glyph for what kind of thing a line is. Text, so it needs no icon set. */
export function glyph(l: LiveLine): string {
  if (l.kind === "phase") return "◆";
  if (l.kind === "say") return "“";
  if (l.kind === "result") return bad(l) ? "×" : "✓";
  if (l.kind === "error") return "!";
  if (l.kind === "done") return "■";
  switch (l.tool) {
    case "Bash": return "$";
    case "Read": return "◉";
    case "Edit":
    case "MultiEdit":
    case "Write": return "✎";
    case "Grep":
    case "Glob": return "⌕";
    default: return l.tool?.startsWith("mcp__playwright") === true ? "◧" : "•";
  }
}

/**
 * What the running step is doing right now: its latest lines, newest first,
 * what it has spent against its cap, how long it has run, and how fresh that
 * news is. Nothing shows until the step's reporter has published once.
 */
export function LiveFeed({ client, live, compact = false, progress }: { client: GitHubClient | null; live: LiveFile; compact?: boolean; progress?: Loaded<LiveProgress | null> }) {
  // A parent that already polls the check passes what it has, so the check is read once.
  const own = useLiveProgress(progress === undefined ? client : null, live);
  const loaded = progress ?? own;
  const now = useNow();
  const p = loaded.state === "ready" ? loaded.data : null;
  const phase = typeof live.detail === "string" && live.detail !== "" ? live.detail : typeof live.phase === "string" ? live.phase : null;
  if (p === null) {
    if (phase === null) return null;
    return (
      <div className="live-feed" aria-live="polite">
        <ol className="feed">
          <li className="phase" key={phase}>
            <span className="g" aria-hidden="true">◆</span>
            <span className="txt">{phase}</span>
          </li>
        </ol>
      </div>
    );
  }
  const fresh = freshness(p.heartbeatAt, now);
  const lines = [...p.lines].reverse().slice(0, compact ? 3 : 8);
  const pct = p.spentUsd !== null && p.capUsd !== null && p.capUsd > 0 ? Math.min(100, (p.spentUsd / p.capUsd) * 100) : null;
  const ago = Math.max(0, Math.round((now - Date.parse(p.heartbeatAt)) / 1000));
  return (
    <div className={`live-feed ${fresh}`} aria-live="polite">
      <div className="feed-head">
        <span className="pulse" aria-hidden="true" />
        <span className="now">{p.finished === null ? (fresh === "fresh" ? "Live" : heartbeatState(p.heartbeatAt, now).text) : p.finished === "success" ? "Finished" : "Stopped"}</span>
        <span className="clock">{clockSince(p.startedAt, now)}</span>
        <span className={`fresh ${fresh}`}>
          {fresh === "fresh" ? `updated ${ago < 5 ? "just now" : `${ago}s ago`}` : fresh === "quiet" ? `quiet for ${clockSince(p.heartbeatAt, now)}` : `no word for ${clockSince(p.heartbeatAt, now)}: it may have stalled`}
        </span>
        {p.url !== null && (
          <a className="out" href={p.url} target="_blank" rel="noopener noreferrer">
            Log
          </a>
        )}
      </div>
      {p.builderPhases?.map((phase, i) => {
        const next = p.builderPhases?.[i + 1];
        const end = next?.at ?? (p.finished === null ? now : Date.parse(p.heartbeatAt));
        const endSpend = next === undefined ? p.spentUsd : next.spendAtStart;
        const cost = endSpend === null || (phase.spendAtStart === null && i > 0) ? null : Math.max(0, endSpend - (phase.spendAtStart ?? 0));
        return <p key={phase.name}>{phase.name[0]?.toUpperCase()}{phase.name.slice(1)} · {clockSince(phase.at, typeof end === "number" ? end : Date.parse(end))}{cost === null ? "" : ` · about ${usd(cost)}`}</p>;
      })}
      {lines.length > 0 && (
        <ol className="feed">
          {lines.map((l) => (
            <li key={`${l.at}|${l.text}`} className={bad(l) ? `${l.kind} bad` : l.kind}>
              <span className="g" aria-hidden="true">{glyph(l)}</span>
              <span className="txt">{lineText(l)}</span>
              <time dateTime={l.at}>{clockSince(l.at, now)} ago</time>
            </li>
          ))}
        </ol>
      )}
      {p.spentUsd !== null && (
        <div className="lmeter" title={p.capUsd === null ? undefined : `This step may spend up to ${usd(p.capUsd)}`}>
          <span className="lbl">
            <b>{usd(p.spentUsd)}</b>
            {p.capUsd !== null && <> of {usd(p.capUsd)} for this step</>}
          </span>
          {pct !== null && (
            <span className="bar" aria-hidden="true">
              <i style={{ width: `${pct}%` }} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}
