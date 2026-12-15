"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitPullRequest,
  PanelLeft,
  PanelLeftClose,
  Play,
  Plus,
  Send,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { ChatDoc, ChatTurn, LiveDoc, ProposedSpec, StateChatSummary, WorkItemDoc } from "@bsf/shared";
import { useApp } from "@/components/app";
import { useChatThread, useFactoryState, useLiveStream } from "@/lib/data";
import { TrajectoryDrawer } from "@/components/trajectory-drawer";

const STARTERS = [
  { label: "What shipped recently?", prompt: "What has the factory shipped or worked on in this repository recently?" },
  { label: "Build a feature", prompt: "Help me scope and build a new feature for this repository." },
  { label: "Fix a bug", prompt: "Help me investigate and fix a bug in this codebase." },
  { label: "Tighten guardrails", prompt: "Review our current guardrails and suggest improvements." },
] as const;

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function groupByRecency(chats: readonly StateChatSummary[]): readonly { readonly label: string; readonly items: readonly StateChatSummary[] }[] {
  const now = Date.now();
  const dayMs = 86_400_000;
  const today: StateChatSummary[] = [];
  const yesterday: StateChatSummary[] = [];
  const older: StateChatSummary[] = [];
  for (const c of chats) {
    const age = now - Date.parse(c.updated_at);
    if (age < dayMs) today.push(c);
    else if (age < 2 * dayMs) yesterday.push(c);
    else older.push(c);
  }
  return [
    ...(today.length ? [{ label: "Today", items: today }] : []),
    ...(yesterday.length ? [{ label: "Yesterday", items: yesterday }] : []),
    ...(older.length ? [{ label: "Earlier", items: older }] : []),
  ];
}

function CodeBlock({ children, className }: { readonly children?: React.ReactNode | undefined; readonly className?: string | undefined }) {
  const [copied, setCopied] = useState(false);
  const lang = className?.replace(/^language-/, "") ?? "";
  const text = typeof children === "string" ? children : "";
  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    }
  };
  if (!lang && !text.includes("\n")) return <code className={className}>{children}</code>;
  return (
    <div className="chat-code">
      <div className="chat-code-bar">
        <span>{lang || "code"}</span>
        <button type="button" className="chat-copy-btn" onClick={copy}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre><code className={className}>{children}</code></pre>
    </div>
  );
}

function ToolAccordion({ pills, streaming }: { readonly pills: readonly { readonly tool: string; readonly label: string }[]; readonly streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  if (pills.length === 0) return null;
  return (
    <div className="chat-tools">
      <button type="button" className="chat-tools-pill" onClick={() => setOpen((v) => !v)}>
        {streaming ? <span className="chat-pulse-dot" /> : <Wrench size={13} />}
        <span>{streaming ? `Working · ${pills[pills.length - 1]?.label ?? "Exploring…"}` : `Used ${pills.length} ${pills.length === 1 ? "tool" : "tools"}`}</span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <ul className="chat-tools-list">
          {pills.map((p, i) => (
            <li key={`${p.tool}-${i}`}>
              <Terminal size={12} />
              <span>{p.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SpecCard({
  spec,
  disabled,
  onApprove,
}: {
  readonly spec: ProposedSpec;
  readonly disabled: boolean;
  readonly onApprove: (candidates: 1 | 2) => void;
}) {
  const [candidates, setCandidates] = useState<1 | 2>(spec.candidates === 2 ? 2 : 1);
  return (
    <div className="chat-spec-card">
      <div className="chat-spec-head">
        <div>
          <span className="chat-pipe-badge">{spec.pipeline.replace("_", " ")}</span>
          <h4>{spec.title}</h4>
        </div>
        <div className="chat-seg" role="group" aria-label="Candidate count">
          <button type="button" className={candidates === 1 ? "on" : ""} onClick={() => setCandidates(1)}>1× Standard</button>
          <button type="button" className={candidates === 2 ? "on" : ""} onClick={() => setCandidates(2)}>2× Tournament</button>
        </div>
      </div>
      <div className="chat-spec-body">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{spec.spec_markdown}</ReactMarkdown>
      </div>
      <div className="chat-spec-foot">
        <span className="muted small">Edit in chat or approve directly to start the 1-VM pipeline.</span>
        <button type="button" className="btn go small" disabled={disabled} onClick={() => onApprove(candidates)}>
          <Play size={14} />
          <span>Approve &amp; Start</span>
        </button>
      </div>
    </div>
  );
}

function PipelineRunCard({
  item,
  live,
  onSteer,
  onOpenXray,
}: {
  readonly item: WorkItemDoc;
  readonly live: LiveDoc | null;
  readonly onSteer: (runId: string, note: string) => Promise<void>;
  readonly onOpenXray?: () => void;
}) {
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  const sendSteer = async () => {
    if (!live || !note.trim()) return;
    setSending(true);
    try {
      await onSteer(live.id, note.trim());
      setNote("");
      setSent(true);
      setTimeout(() => setSent(false), 3_000);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="chat-run-card">
      <div className="chat-run-top">
        <div className="chat-run-title">
          <span className={`chat-status-dot st-${item.status}`} />
          <strong>{item.title}</strong>
          <span className="chat-pipe-badge">{item.pipeline.replace("_", " ")}</span>
        </div>
        <div className="chat-run-meta">
          <span>${(live?.spent_usd ?? item.spent_usd).toFixed(2)}</span>
          {item.pr && (
            <Link href={`/request/?id=${encodeURIComponent(item.id)}&tab=pr`} className="chat-pr-link">
              <GitPullRequest size={14} /> PR #{item.pr}
            </Link>
          )}
          {onOpenXray && (
            <button type="button" className="link small" onClick={onOpenXray}>X-Ray</button>
          )}
        </div>
      </div>

      {live && (
        <div className="chat-run-live">
          <div className="chat-run-stage">
            <span className="chat-pulse-dot" />
            <span>{live.stage}{live.attempt ? ` · Attempt ${live.attempt}/${live.max_attempts ?? 3}` : ""}</span>
          </div>
          {live.lines.length > 0 && (
            <div className="chat-run-last">{live.lines[live.lines.length - 1]?.text}</div>
          )}
          <div className="chat-steer-row">
            <input
              type="text"
              className="chat-steer-input"
              placeholder="Steer running agent mid-flight…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void sendSteer(); }}
              disabled={sending}
            />
            <button type="button" className="btn small" disabled={sending || !note.trim()} onClick={() => void sendSteer()}>
              <Send size={13} />
              <span>{sent ? "Delivered" : "Steer"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ChatWorkspace() {
  const app = useApp();
  const { client } = app;
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [optimisticTurns, setOptimisticTurns] = useState<readonly ChatTurn[]>([]);
  const [sending, setSending] = useState(false);
  const [prewarmed, setPrewarmed] = useState(false);
  const [showJumpDown, setShowJumpDown] = useState(false);
  const [xray, setXray] = useState<{ path: string; title: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const stateRes = useFactoryState(client, app.version);
  const state = stateRes.state === "ready" ? stateRes.data : null;
  const chatRes = useChatThread(client, activeChatId, app.version);
  const chatDoc: ChatDoc | null = chatRes.state === "ready" ? chatRes.data : null;

  const isWarm = useMemo(() => {
    if (!state?.warm_chat?.heartbeat_at) return false;
    return Date.now() - Date.parse(state.warm_chat.heartbeat_at) < 60_000;
  }, [state]);

  const liveChatRes = useLiveStream(client, activeChatId, true);
  const liveChat = liveChatRes.state === "ready" ? liveChatRes.data : null;

  const mergedTurns = useMemo(() => {
    const base = chatDoc?.turns ?? [];
    const ids = new Set(base.map((t) => t.id));
    return [...base, ...optimisticTurns.filter((t) => !ids.has(t.id))];
  }, [chatDoc, optimisticTurns]);

  // Clear optimistic turns once persisted
  useEffect(() => {
    if (!chatDoc) return;
    const persisted = new Set(chatDoc.turns.map((t) => t.id));
    setOptimisticTurns((prev) => prev.filter((t) => !persisted.has(t.id)));
  }, [chatDoc]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  useEffect(() => {
    if (!showJumpDown) scrollToBottom();
  }, [mergedTurns.length, liveChat?.streaming_markdown, showJumpDown, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpDown(dist > 140);
  };

  // First-keystroke pre-warm so GitHub Actions VM boots while user finishes typing.
  const handleInputChange = (val: string) => {
    setInput(val);
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = "auto";
      ta.style.height = `${Math.min(200, ta.scrollHeight)}px`;
    }
    if (val.length === 1 && !prewarmed && !isWarm && client && !app.demo) {
      setPrewarmed(true);
      void client.dispatchFactoryChat("warm", activeChatId ? { chatId: activeChatId } : {}).catch(() => undefined);
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !client || app.demo || sending) return;
    const chatId = activeChatId ?? randomId("chat");
    if (!activeChatId) setActiveChatId(chatId);

    const turnId = randomId("t");
    const now = new Date().toISOString();
    setOptimisticTurns((prev) => [...prev, { id: turnId, role: "user", actor: "you", at: now, text }]);
    setInput("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setSending(true);
    try {
      const envId = randomId("inb");
      await client.writeInboxEnvelope({
        id: envId,
        kind: "chat_turn",
        chat_id: chatId,
        actor: "owner",
        text,
        title: text.slice(0, 72),
        at: now,
      });
      if (!isWarm) {
        await client.dispatchFactoryChat("warm", { chatId, inboxId: envId });
      }
      app.bump();
    } finally {
      setSending(false);
    }
  };

  const approveSpec = async (spec: ProposedSpec, candidates: 1 | 2) => {
    if (!client || app.demo) return;
    const chatId = activeChatId ?? randomId("chat");
    const envId = randomId("inb");
    await client.writeInboxEnvelope({
      id: envId,
      kind: "approve",
      chat_id: chatId,
      spec: { ...spec, candidates },
      actor: "owner",
      at: new Date().toISOString(),
    });
    await client.dispatchFactoryChat("approve", { chatId, inboxId: envId });
    app.bump();
  };

  const steerRun = async (runId: string, note: string) => {
    if (!client || app.demo) return;
    await client.writeInboxEnvelope({
      id: randomId("inb"),
      kind: "steer",
      run_id: runId,
      actor: "owner",
      note,
      at: new Date().toISOString(),
    });
  };

  const groups = useMemo(() => groupByRecency(state?.recent_chats ?? []), [state]);

  return (
    <div className="chat-shell">
      <aside className={`chat-sidebar ${sidebarOpen ? "open" : "closed"}`}>
        <div className="chat-sidebar-top">
          <button
            type="button"
            className="chat-new-btn"
            onClick={() => {
              setActiveChatId(null);
              setOptimisticTurns([]);
            }}
          >
            <Plus size={16} />
            <span>New chat</span>
          </button>
          <button type="button" className="chat-icon-btn" onClick={() => setSidebarOpen(false)} aria-label="Collapse sidebar">
            <PanelLeftClose size={17} />
          </button>
        </div>

        <div className="chat-thread-list">
          {groups.length === 0 && (
            <p className="chat-sidebar-empty">Start a conversation with Chief of Staff to ask questions or launch work.</p>
          )}
          {groups.map((g) => (
            <div key={g.label} className="chat-thread-group">
              <div className="chat-group-label">{g.label}</div>
              {g.items.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`chat-thread-item ${activeChatId === c.id ? "active" : ""}`}
                  onClick={() => {
                    setActiveChatId(c.id);
                    setOptimisticTurns([]);
                  }}
                >
                  {c.active_work_item && <span className="chat-pulse-dot" />}
                  <span className="chat-thread-title">{c.title}</span>
                  {c.issue && <span className="chat-issue-tag">#{c.issue}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="chat-sidebar-foot">
          <div className="chat-warm-pill">
            <span className={isWarm ? "chat-pulse-dot" : "chat-idle-dot"} />
            <span>{isWarm ? "Chief of Staff warm" : "Ready · auto-warms on type"}</span>
          </div>
          {state && (
            <div className="chat-foot-metrics">
              <span>${state.metrics.total_cost_usd_30d.toFixed(2)} (30d)</span>
              <span>{state.open_items.length} open</span>
            </div>
          )}
        </div>
      </aside>

      <section className="chat-main">
        {!sidebarOpen && (
          <button type="button" className="chat-open-sidebar" onClick={() => setSidebarOpen(true)} aria-label="Open sidebar">
            <PanelLeft size={18} />
          </button>
        )}

        <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
          <div className="chat-column">
            {mergedTurns.length === 0 && !liveChat ? (
              <div className="chat-welcome">
                <div className="chat-welcome-icon"><Sparkles size={24} /></div>
                <h1>What should the factory work on?</h1>
                <p>Ask anything about your codebase, recent runs, or spend—or describe a feature, fix, or guardrail and I will scope and delegate it.</p>
                <div className="chat-starters">
                  {STARTERS.map((s) => (
                    <button key={s.label} type="button" className="chat-starter-chip" onClick={() => void sendMessage(s.prompt)}>
                      <strong>{s.label}</strong>
                      <span>{s.prompt}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {mergedTurns.map((turn) => {
                  const launchedItem = turn.launched_work_item
                    ? state?.open_items.find((i) => i.id === turn.launched_work_item) ?? null
                    : null;
                  return (
                    <article key={turn.id} className={`chat-turn chat-turn-${turn.role}`}>
                      {turn.role === "user" ? (
                        <div className="chat-user-bubble">{turn.text}</div>
                      ) : (
                        <div className="chat-assistant-body">
                          {turn.tool_summary && <ToolAccordion pills={turn.tool_summary} />}
                          <div className="chat-prose">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              rehypePlugins={[rehypeHighlight]}
                              components={{ code: CodeBlock }}
                            >
                              {turn.text}
                            </ReactMarkdown>
                          </div>
                          {turn.proposed_spec && (
                            <SpecCard
                              spec={turn.proposed_spec}
                              disabled={app.demo}
                              onApprove={(c) => void approveSpec(turn.proposed_spec!, c)}
                            />
                          )}
                          {launchedItem && (
                            <PipelineRunCard
                              item={launchedItem}
                              live={null}
                              onSteer={steerRun}
                              onOpenXray={() => {
                                const run = state?.recent_runs.find((r) => r.work_item === launchedItem.id);
                                if (run) setXray({ path: `runs/${run.id}/trajectories/builder-attempt-1.jsonl.gz`, title: launchedItem.title });
                              }}
                            />
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}

                {liveChat && (
                  <article className="chat-turn chat-turn-assistant">
                    <div className="chat-assistant-body">
                      <ToolAccordion pills={liveChat.tool_pills ?? [{ tool: "chat", label: liveChat.stage }]} streaming />
                      {liveChat.streaming_markdown && (
                        <div className="chat-prose">
                          <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{ code: CodeBlock }}>
                            {liveChat.streaming_markdown}
                          </ReactMarkdown>
                        </div>
                      )}
                    </div>
                  </article>
                )}
              </>
            )}
          </div>
        </div>

        {showJumpDown && (
          <button type="button" className="chat-jump-down" onClick={scrollToBottom} aria-label="Scroll to latest">
            <ArrowDown size={16} />
          </button>
        )}

        <div className="chat-composer-wrap">
          <div className="chat-composer">
            <textarea
              ref={textareaRef}
              rows={1}
              className="chat-textarea"
              placeholder={app.demo ? "Demo mode — sign in to chat with Chief of Staff…" : "Message Chief of Staff…"}
              value={input}
              disabled={app.demo || sending}
              onChange={(e) => handleInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
            />
            <button
              type="button"
              className="chat-send-btn"
              disabled={app.demo || sending || !input.trim()}
              onClick={() => void sendMessage()}
              aria-label="Send message"
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </section>

      <TrajectoryDrawer
        client={client}
        path={xray?.path ?? null}
        title={xray?.title ?? ""}
        onClose={() => setXray(null)}
      />
    </div>
  );
}
