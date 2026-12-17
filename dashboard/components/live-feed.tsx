"use client";

import { useEffect, useState } from "react";
import type { LiveFile } from "@/lib/types";
import { bad, freshness, type FeedLine } from "@/lib/live";
import { foldFeedLines } from "@bsf/shared";
import { useApp } from "@/components/app";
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
export const lineText = (l: FeedLine): string => (["say", "done", "text", "thinking"].includes(l.kind) ? plainText(l.text) : l.text.replace(/`/g, ""));

/** A glyph for what kind of thing a line is. Text, so it needs no icon set. */
export function glyph(l: FeedLine): string {
  if (l.kind === "stage" || l.kind === "phase") return "◆";
  if (l.kind === "text" || l.kind === "say") return "“";
  if (l.kind === "thinking") return "…";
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
 * What the run is doing right now: every step it took, newest first, and how
 * fresh that news is. Nothing shows until the run has published once.
 */
export function LiveFeed({ live, compact = false }: { live: LiveFile; compact?: boolean }) {
  const { client } = useApp();
  const now = useNow();
  const doc = live.feed;
  if (doc === undefined || doc.lines.length === 0) return null;
  const fresh = freshness(doc.updated_at, now);
  const lines = foldFeedLines(doc.lines).reverse().slice(0, compact ? 3 : 80);
  const ago = Math.max(0, Math.round((now - Date.parse(doc.updated_at)) / 1000));
  const repo = client?.repo;
  return (
    <div className={`live-feed ${fresh}`}>
      <div className="feed-head">
        <span className="pulse" aria-hidden="true" />
        <span className="now">{fresh === "fresh" ? "Live" : heartbeatState(doc.updated_at, now).text}</span>
        <span className={`fresh ${fresh}`}>
          {fresh === "fresh" ? `updated ${ago < 5 ? "just now" : `${ago}s ago`}` : fresh === "quiet" ? `quiet for ${clockSince(doc.updated_at, now)}` : `no word for ${clockSince(doc.updated_at, now)}: it may have stalled`}
        </span>
        {repo !== undefined && doc.actions_run_id != null && (
          <a className="out" href={`https://github.com/${repo}/actions/runs/${doc.actions_run_id}`} target="_blank" rel="noopener noreferrer">
            Log
          </a>
        )}
      </div>
      <ol className={compact ? "feed" : "feed feed-all"} aria-label="What the agent is doing, newest first" aria-live="polite">
        {lines.map((l, i) => (
          <li key={`${l.at}|${i}|${l.text}`} className={bad(l) ? `${l.kind} bad` : l.kind}>
            <span className="g" aria-hidden="true">{glyph(l)}</span>
            <span className="txt">{lineText(l)}</span>
            <time dateTime={l.at}>{clockSince(l.at, now)} ago</time>
          </li>
        ))}
      </ol>
    </div>
  );
}
