"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Cpu, Terminal, Sparkles, X, MessageSquare, Coins } from "lucide-react";
import type { TrajectoryEvent } from "@bsf/shared";
import type { GitHubClient } from "@/lib/github";

type FilterKind = "all" | "tools" | "thinking" | "reply" | "usage";

async function decompressGzipText(blob: Blob): Promise<string> {
  if (typeof DecompressionStream !== "undefined") {
    const stream = blob.stream().pipeThrough(new DecompressionStream("gzip"));
    return await new Response(stream).text();
  }
  return await blob.text();
}

export function TrajectoryDrawer({
  client,
  path,
  title,
  onClose,
}: {
  readonly client: GitHubClient | null;
  readonly path: string | null;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<readonly TrajectoryEvent[]>([]);
  const [openTurns, setOpenTurns] = useState<Record<number, boolean>>({});
  const [filter, setFilter] = useState<FilterKind>("all");

  useEffect(() => {
    if (!path) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [path, onClose]);

  useEffect(() => {
    if (!client || !path) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setOpenTurns({});
    setFilter("all");
    void (async () => {
      try {
        let blob = await client.mediaFile(path, "refs/factory/media");
        // If attempt-1 isn't there or a later attempt exists, check the run record or higher attempt numbers.
        const runMatch = /^runs\/([^/]+)\/trajectories\/(.+)$/.exec(path);
        if (runMatch) {
          const runId = runMatch[1];
          const runDoc = await client.fileFromRef<{
            readonly attempts?: readonly { readonly trajectory_path?: string }[];
            readonly trajectories?: readonly string[];
          }>(`runs/${runId}.json`).catch(() => null);
          const candidatePaths: string[] = [];
          const attempts = runDoc?.attempts;
          if (attempts !== undefined) {
            for (let i = attempts.length - 1; i >= 0; i--) {
              const tp = attempts[i]?.trajectory_path;
              if (typeof tp === "string" && tp.trim() !== "") candidatePaths.push(tp);
            }
          }
          const trajectories = runDoc?.trajectories;
          if (trajectories !== undefined) {
            for (let i = trajectories.length - 1; i >= 0; i--) {
              const tp = trajectories[i];
              if (typeof tp === "string" && tp.trim() !== "") candidatePaths.push(tp);
            }
          }
          if (!blob) {
            candidatePaths.push(
              `runs/${runId}/trajectories/builder-attempt-3.jsonl.gz`,
              `runs/${runId}/trajectories/builder-attempt-2.jsonl.gz`,
            );
          }
          for (const cand of candidatePaths) {
            if (cand === path && blob) break;
            const found = await client.mediaFile(cand, "refs/factory/media").catch(() => null);
            if (found) {
              blob = found;
              break;
            }
          }
        }
        if (!alive) return;
        if (!blob) {
          setError("No step-by-step log was saved for this run yet.");
          setEvents([]);
          return;
        }
        const raw = await decompressGzipText(blob);
        if (!alive) return;
        const parsed: TrajectoryEvent[] = [];
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            parsed.push(JSON.parse(line) as TrajectoryEvent);
          } catch {
            // skip torn line
          }
        }
        setEvents(parsed);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "Could not load trajectory.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [client, path]);

  const filtered = useMemo(() => {
    if (filter === "all") return events;
    if (filter === "tools") return events.filter((e) => e.kind === "tool_use" || e.kind === "tool_result");
    if (filter === "thinking") return events.filter((e) => e.kind === "thinking");
    if (filter === "usage") return events.filter((e) => e.kind === "usage");
    return events.filter((e) => e.kind !== "tool_use" && e.kind !== "tool_result" && e.kind !== "thinking" && e.kind !== "usage");
  }, [events, filter]);

  const totalCost = useMemo(
    () => events.reduce((sum, e) => sum + (e.kind === "usage" ? (e.cost_usd ?? 0) : 0), 0),
    [events],
  );

  if (!path) return null;

  const toggle = (idx: number) => setOpenTurns((prev) => ({ ...prev, [idx]: !prev[idx] }));
  const allExpanded = filtered.length > 0 && filtered.every((_, idx) => Boolean(openTurns[idx]));
  const toggleAll = () => {
    if (allExpanded) {
      setOpenTurns({});
    } else {
      const next: Record<number, boolean> = {};
      filtered.forEach((_, idx) => { next[idx] = true; });
      setOpenTurns(next);
    }
  };

  return (
    <div className="xray-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <aside className="xray-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="xray-head">
          <div className="xray-head-info">
            <div className="xray-kicker">Step-by-step run log</div>
            <h3>{title}</h3>
          </div>
          <button type="button" className="chat-icon-btn" onClick={onClose} aria-label="Close trajectory drawer">
            <X size={18} />
          </button>
        </header>

        {!loading && !error && events.length > 0 && (
          <div className="xray-toolbar">
            <div className="xray-filters" role="tablist" aria-label="Filter trajectory events">
              {([
                ["all", `All (${events.length})`],
                ["tools", "Tools"],
                ["thinking", "Thinking"],
                ["reply", "Replies"],
                ["usage", "Usage"],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={filter === k}
                  className={filter === k ? "on" : ""}
                  onClick={() => { setFilter(k); setOpenTurns({}); }}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="xray-toolbar-right">
              {totalCost > 0 && <span className="xray-cost">${totalCost.toFixed(3)}</span>}
              <button type="button" className="link small" onClick={toggleAll}>
                {allExpanded ? "Collapse all" : "Expand all"}
              </button>
            </div>
          </div>
        )}

        <div className="xray-body">
          {loading && (
            <div className="xray-empty">
              <span className="chat-pulse-dot" />
              <span>Decompressing trajectory archive…</span>
            </div>
          )}
          {error && <p className="xray-err">{error}</p>}
          {!loading && !error && filtered.length === 0 && (
            <p className="muted">No matching events recorded for this filter.</p>
          )}
          {filtered.map((ev, idx) => {
            const expanded = Boolean(openTurns[idx]);
            const label =
              ev.kind === "tool_use"
                ? `Tool: ${ev.tool ?? "shell"}`
                : ev.kind === "tool_result"
                  ? ev.is_error ? "Tool output (error)" : "Tool output"
                  : ev.kind === "thinking"
                    ? "Thinking"
                    : ev.kind === "steer"
                      ? "Owner steer note"
                      : ev.kind === "usage"
                        ? `Usage · $${(ev.cost_usd ?? 0).toFixed(4)} (${(ev.tokens_in ?? 0).toLocaleString()} in / ${(ev.tokens_out ?? 0).toLocaleString()} out)`
                        : "Assistant reply";
            const preview = (ev.text ?? (ev.input !== undefined ? JSON.stringify(ev.input) : "")).replace(/\s+/g, " ").trim();
            return (
              <div key={`${ev.at}-${idx}`} className={`xray-card xray-${ev.kind}`}>
                <button type="button" className="xray-row" onClick={() => toggle(idx)}>
                  <span className="xray-row-left">
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {ev.kind === "tool_use" || ev.kind === "tool_result" ? (
                      <Terminal size={14} />
                    ) : ev.kind === "thinking" ? (
                      <Sparkles size={14} />
                    ) : ev.kind === "steer" ? (
                      <MessageSquare size={14} />
                    ) : ev.kind === "usage" ? (
                      <Coins size={14} />
                    ) : (
                      <Cpu size={14} />
                    )}
                    <strong>{label}</strong>
                    {!expanded && preview && ev.kind !== "usage" && (
                      <span className="xray-preview">{preview.slice(0, 72)}</span>
                    )}
                  </span>
                  <span className="xray-meta">Turn {ev.turn}</span>
                </button>
                {expanded && (
                  <pre className="xray-pre">
                    {ev.text ?? (ev.input !== undefined ? JSON.stringify(ev.input, null, 2) : "(empty)")}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
