"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Cpu, Terminal, Sparkles, X, MessageSquare } from "lucide-react";
import type { TrajectoryEvent } from "@bsf/shared";
import type { GitHubClient } from "@/lib/github";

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

  useEffect(() => {
    if (!client || !path) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const blob = await client.mediaFile(path, "refs/factory/media");
        if (!alive) return;
        if (!blob) {
          setError("No trajectory archive found for this run.");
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

  if (!path) return null;

  const toggle = (idx: number) => setOpenTurns((prev) => ({ ...prev, [idx]: !prev[idx] }));

  return (
    <div className="xray-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <aside className="xray-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="xray-head">
          <div>
            <div className="xray-kicker">Run X-Ray Trajectory</div>
            <h3>{title}</h3>
          </div>
          <button type="button" className="chat-icon-btn" onClick={onClose} aria-label="Close trajectory drawer">
            <X size={18} />
          </button>
        </header>

        <div className="xray-body">
          {loading && <p className="muted">Decompressing trajectory archive…</p>}
          {error && <p className="xray-err">{error}</p>}
          {!loading && !error && events.length === 0 && <p className="muted">No events recorded.</p>}
          {events.map((ev, idx) => {
            const expanded = Boolean(openTurns[idx]);
            const label =
              ev.kind === "tool_use"
                ? `Tool: ${ev.tool ?? "bash"}`
                : ev.kind === "tool_result"
                  ? ev.is_error ? "Tool output (error)" : "Tool output"
                  : ev.kind === "thinking"
                    ? "Thinking"
                    : ev.kind === "steer"
                      ? "Owner steer note"
                      : ev.kind === "usage"
                        ? `Usage: $${(ev.cost_usd ?? 0).toFixed(4)} (${ev.tokens_in ?? 0} in / ${ev.tokens_out ?? 0} out)`
                        : "Assistant reply";
            return (
              <div key={`${ev.at}-${idx}`} className={`xray-card xray-${ev.kind}`}>
                <button type="button" className="xray-row" onClick={() => toggle(idx)}>
                  <span className="xray-row-left">
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {ev.kind === "tool_use" || ev.kind === "tool_result" ? <Terminal size={14} /> : ev.kind === "thinking" ? <Sparkles size={14} /> : ev.kind === "steer" ? <MessageSquare size={14} /> : <Cpu size={14} />}
                    <strong>{label}</strong>
                  </span>
                  <span className="xray-meta">Turn {ev.turn}</span>
                </button>
                {expanded && (
                  <pre className="xray-pre">
                    {ev.text ?? (ev.input !== undefined ? JSON.stringify(ev.input, null, 2) : "")}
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
