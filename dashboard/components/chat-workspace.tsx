"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { dur, formatCost } from "@/lib/view";
import {
  loadOptimisticChats,
  mergeOptimisticChats,
  saveOptimisticChats,
  type RecentChatSummary,
} from "@/lib/optimistic-chats";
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
  Download,
  FileCode2,
  FileText,
  Film,
  GitPullRequest,
  Image as ImageIcon,
  Music,
  PanelLeft,
  PanelLeftClose,
  Paperclip,
  Play,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type {
  ChatAttachment,
  ChatAttachmentKind,
  ChatDoc,
  ChatTurn,
  LiveDoc,
  ChatOperation,
  PipelineResultCard,
  ProofMedia,
  ProposedDefinitionEdit,
  ProposedSpec,
  StateChatSummary,
  WorkItemDoc,
  WorkItemStatus,
} from "@bsf/shared";
import { isStoppedStatus } from "@bsf/shared";
import { useApp } from "@/components/app";
import { useChatThread, useFactoryState, useLiveStream } from "@/lib/data";
import { RepairProgress } from "@/components/sandbox-repair";
import { repairView } from "@/lib/sandbox-repair";
import { PausedCard } from "@/components/paused";
import { isPausedItem, suggestsGuardrail } from "@/lib/paused";
import { lineText } from "@/components/live-feed";
import { TrajectoryDrawer } from "@/components/trajectory-drawer";
import { Diagram } from "@/components/diagram";
import { JsxSandbox } from "@/components/jsx-sandbox";
import { checksLine, clampSummary, fileSize, groupProof, resultHeadline } from "@/lib/result-card";
import { OperationRefused, runOperation, type OperationWorld } from "@/lib/chat-operations";
import { OperationList } from "@/components/chat-operations";
import type { GitHubClient } from "@/lib/github";

const STARTERS = [
  { label: "What shipped recently?", prompt: "What has the factory shipped or worked on in this repository recently?" },
  { label: "Build a feature", prompt: "Help me scope and build a new feature for this repository." },
  { label: "Fix a bug", prompt: "Help me investigate and fix a bug in this codebase." },
  { label: "Tighten guardrails", prompt: "Review our current guardrails and suggest improvements." },
] as const;

const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
const MAX_UPLOAD_TOTAL_BYTES = 25 * 1024 * 1024;

interface PendingUpload {
  readonly id: string;
  readonly file: File;
  readonly kind: ChatAttachmentKind;
  readonly previewUrl?: string;
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+/, "") || "file.bin";
}

function classifyFileKind(file: { name: string; type: string }): ChatAttachmentKind {
  const t = file.type.toLowerCase();
  const n = file.name.toLowerCase();
  if (t.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg)$/.test(n)) return "image";
  if (t.startsWith("video/") || /\.(mp4|webm|mov)$/.test(n)) return "video";
  if (t.startsWith("audio/") || /\.(mp3|wav|ogg|m4a)$/.test(n)) return "audio";
  if (/\.(pdf|docx?|pptx?|xlsx?|md|txt|html?)$/.test(n)) return "document";
  if (/\.(csv|tsv|json|ya?ml)$/.test(n)) return "data";
  if (/\.(jsx?|tsx?|py|sh|sql|css|go|rs|java)$/.test(n)) return "code";
  return "file";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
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

function useMediaBlobUrl(client: GitHubClient | null, path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!client || !path) return;
    let alive = true;
    let objectUrl: string | null = null;
    void client.mediaFile(path).then((blob) => {
      if (!alive || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    }).catch(() => undefined);
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, path]);
  return url;
}

function AttachmentIcon({ kind }: { readonly kind: ChatAttachmentKind }) {
  if (kind === "image") return <ImageIcon size={15} />;
  if (kind === "video") return <Film size={15} />;
  if (kind === "audio") return <Music size={15} />;
  if (kind === "code" || kind === "data") return <FileCode2 size={15} />;
  return <FileText size={15} />;
}

function MediaArtifactCard({
  client,
  item,
  compact,
  onLightbox,
}: {
  readonly client: GitHubClient | null;
  readonly item: ChatAttachment;
  readonly compact?: boolean;
  readonly onLightbox?: (url: string, name: string) => void;
}) {
  const blobUrl = useMediaBlobUrl(client, item.path);

  if (item.kind === "image" && blobUrl) {
    return (
      <div className={`chat-artifact-img ${compact ? "compact" : ""}`}>
        <button type="button" className="chat-artifact-img-btn" onClick={() => onLightbox?.(blobUrl, item.name)}>
          <img src={blobUrl} alt={item.title ?? item.name} />
        </button>
        <div className="chat-artifact-meta">
          <span title={item.name}>{item.name}</span>
          <a href={blobUrl} download={item.name} className="chat-dl-link" aria-label={`Download ${item.name}`}>
            <Download size={13} />
          </a>
        </div>
      </div>
    );
  }

  if (item.kind === "video" && blobUrl) {
    return (
      <div className="chat-artifact-media">
        <video controls playsInline src={blobUrl} />
        <div className="chat-artifact-meta">
          <span>{item.name} · {formatBytes(item.size)}</span>
          <a href={blobUrl} download={item.name} className="chat-dl-link">
            <Download size={13} /> Download
          </a>
        </div>
      </div>
    );
  }

  if (item.kind === "audio" && blobUrl) {
    return (
      <div className="chat-artifact-media">
        <audio controls src={blobUrl} />
        <div className="chat-artifact-meta">
          <span>{item.name} · {formatBytes(item.size)}</span>
          <a href={blobUrl} download={item.name} className="chat-dl-link">
            <Download size={13} /> Download
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="chat-file-card">
      <AttachmentIcon kind={item.kind} />
      <div className="chat-file-info">
        <strong title={item.name}>{item.title ?? item.name}</strong>
        <span>{item.mime} · {formatBytes(item.size)}</span>
      </div>
      {blobUrl && (
        <a href={blobUrl} download={item.name} className="btn small">
          <Download size={13} /> Download
        </a>
      )}
    </div>
  );
}

function CodeBlock({ children, className }: { readonly children?: React.ReactNode | undefined; readonly className?: string | undefined }) {
  const [copied, setCopied] = useState(false);
  const lang = (className?.replace(/^language-/, "") ?? "").toLowerCase();
  const text = typeof children === "string" ? children : "";

  if (lang === "mermaid" && text.trim()) {
    return <Diagram source={text.trim()} />;
  }
  if ((lang === "jsx-artifact" || lang === "tsx-artifact" || lang === "react") && text.trim()) {
    return <JsxSandbox code={text.trim()} />;
  }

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
  alreadyApproved,
  lastRunStopped,
  onApprove,
}: {
  readonly spec: ProposedSpec;
  readonly disabled: boolean;
  readonly alreadyApproved?: boolean;
  readonly lastRunStopped?: boolean;
  readonly onApprove: (candidates: 1 | 2) => Promise<void> | void;
}) {
  const [candidates, setCandidates] = useState<1 | 2>(spec.candidates === 2 ? 2 : 1);
  const [status, setStatus] = useState<"idle" | "approving" | "approved">(alreadyApproved ? "approved" : "idle");
  const isApproved = Boolean(alreadyApproved || status === "approved");
  const isBusy = status === "approving";

  const handleApprove = async () => {
    if (disabled || isApproved || isBusy) return;
    setStatus("approving");
    try {
      await onApprove(candidates);
      setStatus("approved");
    } catch {
      setStatus("idle");
    }
  };

  return (
    <div className="chat-spec-card">
      <div className="chat-spec-head">
        <div>
          <span className="chat-pipe-badge">{spec.pipeline.replace("_", " ")}</span>
          <h4>{spec.title}</h4>
        </div>
        <div className="chat-seg" role="group" aria-label="Candidate count">
          <button type="button" disabled={isApproved || isBusy} className={candidates === 1 ? "on" : ""} onClick={() => setCandidates(1)}>1× Standard</button>
          <button type="button" disabled={isApproved || isBusy} className={candidates === 2 ? "on" : ""} onClick={() => setCandidates(2)}>2× Tournament</button>
        </div>
      </div>
      <div className="chat-spec-body">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{spec.spec_markdown}</ReactMarkdown>
      </div>
      <div className="chat-spec-foot">
        <span className="muted small">
          {isApproved
            ? "Approved — pipeline queued and starting."
            : lastRunStopped
              ? "The last run stopped before finishing. You can start it again."
              : "Edit in chat or approve directly to start the cloud build."}
        </span>
        <button
          type="button"
          className="btn go small"
          disabled={disabled || isApproved || isBusy}
          onClick={() => void handleApprove()}
        >
          {isApproved ? <Check size={14} /> : <Play size={14} />}
          <span>{isApproved ? "Approved" : isBusy ? "Starting…" : "Approve & Start"}</span>
        </button>
      </div>
    </div>
  );
}

function DefinitionEditCard({
  edit,
  disabled,
  onApply,
}: {
  readonly edit: ProposedDefinitionEdit;
  readonly disabled: boolean;
  readonly onApply: () => Promise<void>;
}) {
  const [openFile, setOpenFile] = useState<string | null>(edit.edits[0]?.path ?? null);
  const [applying, setApplying] = useState(false);
  const [appliedLocal, setAppliedLocal] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const isDone = Boolean(edit.applied_pr || edit.applied_sha || appliedLocal);

  const handleApply = async () => {
    setApplying(true);
    setApplyError(null);
    try {
      await onApply();
      setAppliedLocal(true);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Could not apply this edit. Try again.");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="chat-def-card">
      <div className="chat-def-head">
        <div className="chat-def-title">
          <Settings2 size={15} />
          <strong>{edit.summary}</strong>
        </div>
        <span className="chat-pipe-badge">
          {edit.applied_pr ? (edit.auto_applied ? `Merged · PR #${edit.applied_pr}` : `PR #${edit.applied_pr}`) : "factory definition"}
        </span>
      </div>
      <div className="chat-def-files">
        {edit.edits.map((f) => {
          const isOpen = openFile === f.path;
          return (
            <div key={f.path} className="chat-def-file">
              <button type="button" className="chat-def-file-btn" onClick={() => setOpenFile(isOpen ? null : f.path)}>
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <code>{f.path}</code>
              </button>
              {isOpen && (
                <pre className="chat-def-pre"><code>{f.content}</code></pre>
              )}
            </div>
          );
        })}
      </div>
      {!isDone && (
        <div className="chat-spec-foot">
          <span className={applyError ? "small" : "muted small"} style={applyError ? { color: "var(--stop)" } : undefined}>
            {applyError ?? "Validated against policy & JSON schemas."}
          </span>
          <button type="button" className="btn go small" disabled={disabled || applying} onClick={() => void handleApply()}>
            <Check size={14} />
            <span>{applying ? "Applying…" : "Apply Edit"}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function LivePipelineCard({
  client,
  item,
  liveId,
  billingMode,
  onSteer,
  onOpenXray,
}: {
  readonly client: GitHubClient | null;
  readonly item: { readonly id: string; readonly title: string; readonly pipeline: string; readonly status: string; readonly spent_usd: number; readonly pr: number | null } & Partial<Pick<WorkItemDoc, "repair" | "waiting" | "blocked_reason" | "paused" | "updated_at">>;
  readonly liveId: string | null;
  readonly billingMode?: string | null | undefined;
  readonly onSteer: (runId: string, note: string) => Promise<void>;
  readonly onOpenXray?: () => void;
}) {
  const asItem = item as WorkItemDoc;
  // Waiting for a usage limit: calm, with its own words and its own button. It is not running, so nothing is watched live.
  const pausedItem = isPausedItem(item) ? item : null;
  const isRunning = pausedItem === null && (item.status === "queued" || item.status === "running");
  const repair = repairView(asItem);
  const liveRes = useLiveStream(client, isRunning ? liveId : null, true);
  const live: LiveDoc | null = liveRes.state === "ready" ? liveRes.data : null;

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
          <span className={`chat-status-dot st-${pausedItem !== null ? "paused" : item.status}`} />
          <strong>{item.title}</strong>
          <span className="chat-pipe-badge">{item.pipeline.replace("_", " ")}</span>
        </div>
        <div className="chat-run-meta">
          <span>{formatCost(live?.spent_usd ?? item.spent_usd, billingMode, { compact: true })}</span>
          {item.pr && (
            <Link href={`/request/?id=${encodeURIComponent(item.id)}&tab=pr`} className="chat-pr-link">
              <GitPullRequest size={14} /> PR #{item.pr}
            </Link>
          )}
          {onOpenXray ? (
            <button type="button" className="link small" onClick={onOpenXray}>Run log</button>
          ) : liveId ? (
            <Link href={`/runs/?id=${encodeURIComponent(liveId)}`} className="link small">Live run</Link>
          ) : (
            <span className="muted small">{pausedItem !== null ? "Paused" : item.status === "queued" ? "Queued" : item.status === "running" ? "Running" : ""}</span>
          )}
        </div>
      </div>

      {pausedItem !== null && repair === null && (
        <PausedCard id={item.id} pipeline={item.pipeline} paused={pausedItem.paused} updated_at={pausedItem.updated_at ?? new Date().toISOString()} inChat />
      )}

      {repair !== null && (
        <div className="chat-run-live">
          <RepairProgress item={asItem} lines={live?.lines ?? []} inChat />
        </div>
      )}

      {repair === null && live && (
        <div className="chat-run-live">
          <div className="chat-run-stage">
            <span className="chat-pulse-dot" />
            <span>
              {live.stage}
              {live.attempt && !live.stage.toLowerCase().includes("attempt")
                ? ` · Attempt ${live.attempt}/${live.max_attempts ?? 3}`
                : ""}
            </span>
          </div>
          {live.lines.length > 0 && (
            <ol className="chat-run-lines" aria-label="What the agent is doing, newest first">
              {[...live.lines].reverse().slice(0, 4).map((l, i) => <li key={`${l.at}|${i}`}>{lineText(l)}</li>)}
            </ol>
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

function ProofThumb({ client, media, onLightbox }: { readonly client: GitHubClient | null; readonly media: ProofMedia; readonly onLightbox: (url: string, name: string) => void }) {
  const url = useMediaBlobUrl(client, media.path);
  if (media.kind === "video") {
    return (
      <div className="chat-thumb video" title={media.caption ?? media.name}>
        {url ? <video controls playsInline preload="metadata" src={url} /> : <span className="chat-thumb-wait" />}
      </div>
    );
  }
  return (
    <button type="button" className="chat-thumb" title={media.caption ?? media.name} disabled={!url} onClick={() => url && onLightbox(url, media.name)}>
      {url ? <img src={url} alt={media.caption ?? media.name} /> : <span className="chat-thumb-wait" />}
    </button>
  );
}

function ProofFiles({ client, files }: { readonly client: GitHubClient | null; readonly files: readonly ProofMedia[] }) {
  const [open, setOpen] = useState(false);
  const save = async (m: ProofMedia): Promise<void> => {
    const blob = client ? await client.mediaFile(m.path).catch(() => null) : null;
    if (!blob) return;
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = m.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };
  if (files.length === 0) return null;
  return (
    <div className="chat-files">
      <button type="button" className="chat-files-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {files.length === 1 ? "1 file" : `${files.length} files`}
        <span className="muted"> · logs and notes from the run</span>
      </button>
      {open && (
        <ul className="chat-files-list">
          {files.map((m) => (
            <li key={m.path}>
              <FileText size={14} aria-hidden="true" />
              <span className="chat-files-name" title={m.caption ?? m.name}>{m.name}</span>
              {fileSize(m.size) !== null && <span className="muted">{fileSize(m.size)}</span>}
              <button type="button" className="link small" onClick={() => void save(m)}>Download</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PipelineResultView({
  client,
  result,
  status,
  billingMode,
  world,
  demo,
  onOpenXray,
  onQuickReply,
  onLightbox,
  paused,
}: {
  readonly client: GitHubClient | null;
  readonly result: PipelineResultCard;
  /** Where the request stands now, so a merged or dropped one stops offering actions. */
  readonly status: WorkItemStatus | undefined;
  /** The request is waiting for a usage limit now. */
  readonly paused?: boolean;
  readonly billingMode?: string | null | undefined;
  readonly world: OperationWorld | null;
  readonly demo: boolean;
  readonly onOpenXray: () => void;
  readonly onQuickReply: (prompt: string) => void;
  readonly onLightbox: (url: string, name: string) => void;
}) {
  const checks = checksLine(result.gates);
  const durationLabel = dur(result.duration_sec);
  const headline = resultHeadline(result, status, paused === true);
  const { seen, files } = groupProof(result.media);
  const summary = useMemo(() => clampSummary(result.summary), [result.summary]);
  const [moreSummary, setMoreSummary] = useState(false);
  const [moreChecks, setMoreChecks] = useState(false);
  const [asking, setAsking] = useState<"merge" | "changes" | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);

  const open = status === "pr_open" && result.outcome === "passed" && result.pr != null && paused !== true;
  const canRetry = (result.outcome === "failed" || result.outcome === "escalated" || result.outcome === "blocked") && status !== "dropped" && status !== "merged" && status !== "running" && status !== "queued" && paused !== true;

  const act = async (what: string, op: ChatOperation): Promise<void> => {
    if (world === null || demo) return;
    setBusy(true);
    try {
      setSaid({ ok: true, text: await runOperation(`result:${result.run_id}:${what}`, op, world) });
      setAsking(null);
      setNote("");
    } catch (err) {
      setSaid({ ok: false, text: err instanceof OperationRefused ? err.message : `GitHub said no: ${err instanceof Error ? err.message.slice(0, 160) : "something went wrong"}.` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`chat-result-card res-${result.outcome}`}>
      <div className="chat-result-head">
        <span className={`chat-status-dot st-${result.outcome === "passed" ? "pr_open" : result.outcome}`} />
        <strong>{headline}</strong>
      </div>
      <div className="chat-result-title">
        <span>{result.title}</span>
        <span className="chat-pipe-badge">{result.pipeline.replace("_", " ")}</span>
      </div>
      <div className="chat-result-quiet">
        {result.pr && (
          <Link href={`/request/?id=${encodeURIComponent(result.work_item_id)}&tab=pr`} className="chat-pr-link">
            <GitPullRequest size={13} /> PR #{result.pr}
          </Link>
        )}
        <span>{formatCost(result.cost_usd, billingMode, { compact: true })}{durationLabel ? ` · ${durationLabel}` : ""}</span>
        <button type="button" className="link small" onClick={onOpenXray}>Run log</button>
      </div>

      <div className={`chat-checks tone-${checks.tone}`}>
        <span className="chat-checks-line">{checks.tone === "pass" ? <Check size={14} /> : checks.tone === "fail" ? <X size={14} /> : null}{checks.line}</span>
        {checks.each.length > 1 && (
          <button type="button" className="link small" aria-expanded={moreChecks} onClick={() => setMoreChecks((m) => !m)}>{moreChecks ? "Hide" : "Details"}</button>
        )}
      </div>
      {moreChecks && (
        <div className="chat-gate-row">
          {checks.each.map((c) => <span key={c.label} className={`chat-gate g-${c.tone}`}>{c.label}: {c.result}</span>)}
        </div>
      )}

      {result.summary.trim() !== "" && (
        <div className="chat-result-summary">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{moreSummary ? result.summary : summary.short}</ReactMarkdown>
          {summary.more && (
            <button type="button" className="link small" onClick={() => setMoreSummary((m) => !m)}>{moreSummary ? "Show less" : "Show more"}</button>
          )}
        </div>
      )}

      {seen.length > 0 && (
        <div className="chat-thumbs">
          {seen.slice(0, 6).map((m) => <ProofThumb key={m.path} client={client} media={m} onLightbox={onLightbox} />)}
          {seen.length > 6 && <span className="muted small">+{seen.length - 6} more in the run log</span>}
        </div>
      )}
      <ProofFiles client={client} files={files} />

      {(open || canRetry) && (
        <div className="chat-result-actions">
          {open && (
            <>
              <Link href={`/request/?id=${encodeURIComponent(result.work_item_id)}&tab=pr`} className="btn small">Review the changes</Link>
              <button type="button" className="btn small" disabled={busy || demo} onClick={() => { setAsking(asking === "changes" ? null : "changes"); setSaid(null); }}>Request changes</button>
              <button type="button" className="btn go small" disabled={busy || demo} onClick={() => { setAsking(asking === "merge" ? null : "merge"); setSaid(null); }}>Merge</button>
            </>
          )}
          {canRetry && <button type="button" className="btn go small" disabled={busy || demo} onClick={() => void act("retry", { op: "retry_request", work_item: result.work_item_id })}>Try again</button>}
        </div>
      )}
      {asking === "merge" && result.pr != null && (
        <div className="chat-result-ask">
          <span>Merge PR #{result.pr} into the main branch? This cannot be undone.</span>
          <button type="button" className="btn go small" disabled={busy} onClick={() => void act("merge", { op: "merge_pr", pr: result.pr as number })}>{busy ? "Merging…" : "Yes, merge"}</button>
          <button type="button" className="chat-qr-btn" onClick={() => setAsking(null)}>Cancel</button>
        </div>
      )}
      {asking === "changes" && result.pr != null && (
        <div className="chat-result-ask col">
          <textarea className="field" rows={2} value={note} placeholder="What should change?" aria-label="What should change" onChange={(e) => setNote(e.target.value)} />
          <div className="row">
            <button type="button" className="btn go small" disabled={busy || note.trim() === ""} onClick={() => void act("changes", { op: "request_changes", pr: result.pr as number, body: note.trim() })}>{busy ? "Sending…" : "Send"}</button>
            <button type="button" className="chat-qr-btn" onClick={() => setAsking(null)}>Cancel</button>
          </div>
        </div>
      )}
      {said !== null && <p className={`chat-result-said ${said.ok ? "ok" : "bad"}`} role="status">{said.text}</p>}

      <div className="chat-quick-replies">
        <button type="button" className="chat-qr-btn" onClick={() => onQuickReply(`Review the result of "${result.title}"${result.pr ? ` (PR #${result.pr})` : ""} and tell me what we should do next.`)}>
          What should we do next?
        </button>
        {/* A guardrail protects a change that was made: only a finished, passing result suggests one, never a paused request. */}
        {suggestsGuardrail(result.outcome, paused === true) && (
          <button type="button" className="chat-qr-btn" onClick={() => onQuickReply(`Add a guardrail to protect the changes from "${result.title}".`)}>
            Add a guardrail for this
          </button>
        )}
      </div>
    </div>
  );
}

export function ChatWorkspace() {
  const app = useApp();
  const { client } = app;
  const [isMobile, setIsMobile] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [pendingUploads, setPendingUploads] = useState<readonly PendingUpload[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [optimisticTurns, setOptimisticTurns] = useState<readonly ChatTurn[]>([]);
  const [optimisticChats, setOptimisticChats] = useState<readonly RecentChatSummary[]>([]);
  const [sending, setSending] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [prewarmed, setPrewarmed] = useState(false);
  const prevLiveRef = useRef<boolean>(false);
  const awaitingSinceRef = useRef<number>(0);
  const sendingRef = useRef<boolean>(false);
  const steeringRef = useRef<boolean>(false);
  const approvedSpecsRef = useRef<Set<string>>(new Set());
  const appliedEditsRef = useRef<Set<string>>(new Set());
  const [showJumpDown, setShowJumpDown] = useState(false);
  const [xray, setXray] = useState<{ path: string; title: string } | null>(null);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Responsive sidebar default: open on desktop, closed on mobile phones (<= 760px)
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 760px)");
    const sync = (matches: boolean) => {
      setIsMobile(matches);
      setSidebarOpen(!matches);
    };
    sync(mq.matches);
    const onChange = (e: MediaQueryListEvent) => sync(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Sync activeChatId from URL (?new=1, ?id=..., ?prefill=...) or sessionStorage
  const searchParams = useSearchParams();
  const searchKey = searchParams.toString();
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(searchKey || window.location.search);
    const storageKey = `bsf:active-chat:${app.repo ?? "default"}`;
    const prefill = params.get("prefill");
    if (prefill) setInput(prefill);
    if (params.get("new") === "1") {
      setActiveChatId(null);
      setOptimisticTurns([]);
      setAwaitingReply(false);
      try { sessionStorage.removeItem(storageKey); } catch { /* ignore */ }
      window.history.replaceState({}, "", window.location.pathname);
      return;
    }
    const urlId = params.get("id");
    if (urlId) {
      setActiveChatId(urlId);
      try { sessionStorage.setItem(storageKey, urlId); } catch { /* ignore */ }
      return;
    }
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) setActiveChatId(saved);
    } catch { /* ignore */ }
  }, [app.repo, searchKey]);

  const selectChat = useCallback((id: string | null) => {
    setActiveChatId(id);
    setOptimisticTurns([]);
    setAwaitingReply(false);
    if (typeof window === "undefined") return;
    const storageKey = `bsf:active-chat:${app.repo ?? "default"}`;
    try {
      if (id) sessionStorage.setItem(storageKey, id);
      else sessionStorage.removeItem(storageKey);
    } catch { /* ignore */ }
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("id", id);
    else url.searchParams.delete("id");
    url.searchParams.delete("new");
    window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  }, [app.repo]);

  const stateRes = useFactoryState(client, app.version);
  const state = stateRes.state === "ready" ? stateRes.data : null;
  const chatRes = useChatThread(client, activeChatId, app.version);
  const chatDoc: ChatDoc | null =
    activeChatId !== null && chatRes.state === "ready" && chatRes.data?.id === activeChatId
      ? chatRes.data
      : null;

  // Hydrate 0ms optimistic chats for this repo on mount/switch
  useEffect(() => {
    setOptimisticChats(loadOptimisticChats(app.repo));
  }, [app.repo]);

  const isWarm = useMemo(() => {
    if (!state?.warm_chat?.heartbeat_at) return false;
    return Date.now() - Date.parse(state.warm_chat.heartbeat_at) < 60_000;
  }, [state]);

  // Pre-warm the Chief of Staff cloud runner on Chat page open (60s cooldown)
  // so VM boot + checkout happen while the user types their first message.
  useEffect(() => {
    if (app.demo || !client || isWarm || prewarmed || stateRes.state !== "ready") return;
    if (typeof window === "undefined") return;
    const key = `bsf:prewarm:${app.repo ?? "default"}`;
    try {
      const last = Number(sessionStorage.getItem(key) ?? "0");
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch {
      // ignore
    }
    setPrewarmed(true);
    void client.dispatchFactoryChat("warm", { chatId: activeChatId ?? "warm_prewarm" }).catch(() => undefined);
  }, [app.demo, app.repo, client, isWarm, prewarmed, stateRes.state, activeChatId]);

  // The chat's live record exists only while a reply is being written. Ask for it only then:
  // after a send, while the last turn is still the person's, or while the list of live streams has it.
  const lastTurnIsPerson = chatDoc !== null && chatDoc.turns[chatDoc.turns.length - 1]?.role === "user";
  const listedLive = app.liveStreams?.state === "ready" && app.liveStreams.data.some((l) => l.id === activeChatId);
  const turnRunning = activeChatId !== null && (awaitingReply || sending || lastTurnIsPerson || listedLive);
  const liveChatRes = useLiveStream(client, turnRunning ? activeChatId : null, true);
  const liveChat = liveChatRes.state === "ready" ? liveChatRes.data : null;

  const mergedTurns = useMemo(() => {
    const base = chatDoc?.turns ?? [];
    const ids = new Set(base.map((t) => t.id));
    const isPersistedUserTurn = (opt: ChatTurn) =>
      opt.role === "user" &&
      base.some(
        (b) =>
          b.role === "user" &&
          b.text.trim() === opt.text.trim() &&
          Math.abs(Date.parse(b.at) - Date.parse(opt.at)) < 120_000,
      );
    return [
      ...base,
      ...optimisticTurns.filter((t) => !ids.has(t.id) && !isPersistedUserTurn(t)),
    ];
  }, [chatDoc, optimisticTurns]);

  useEffect(() => {
    if (!chatDoc) return;
    const persistedIds = new Set(chatDoc.turns.map((t) => t.id));
    const isPersistedUserTurn = (opt: ChatTurn) =>
      opt.role === "user" &&
      chatDoc.turns.some(
        (b) =>
          b.role === "user" &&
          b.text.trim() === opt.text.trim() &&
          Math.abs(Date.parse(b.at) - Date.parse(opt.at)) < 120_000,
      );
    setOptimisticTurns((prev) =>
      prev.filter((t) => !persistedIds.has(t.id) && !isPersistedUserTurn(t)),
    );
    const lastTurn = chatDoc.turns[chatDoc.turns.length - 1];
    if (
      lastTurn &&
      lastTurn.role === "assistant" &&
      Date.parse(lastTurn.at) >= awaitingSinceRef.current - 5_000
    ) {
      setAwaitingReply(false);
    }
  }, [chatDoc]);

  // When a live stream finishes (transitions from present -> null), bump immediately so persisted turns & sidebar refresh right away
  useEffect(() => {
    const hasLive = liveChat !== null;
    if (prevLiveRef.current && !hasLive) {
      app.bump();
    }
    prevLiveRef.current = hasLive;
  }, [liveChat, app]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  // Follow new messages to the bottom. An empty chat has nothing to follow, so it opens at the top
  // where its heading is.
  const emptyChat = mergedTurns.length === 0 && !liveChat && !awaitingReply;
  useEffect(() => {
    if (emptyChat) scrollRef.current?.scrollTo({ top: 0 });
    else if (!showJumpDown) scrollToBottom();
  }, [emptyChat, mergedTurns.length, liveChat?.streaming_markdown, showJumpDown, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowJumpDown(dist > 140);
  };

  const addFiles = (files: FileList | File[]) => {
    setUploadError(null);
    const list = Array.from(files);
    if (list.length === 0) return;
    let total = pendingUploads.reduce((s, u) => s + u.file.size, 0);
    const next: PendingUpload[] = [];
    for (const file of list) {
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        setUploadError(`${file.name} is larger than 10 MB.`);
        continue;
      }
      if (total + file.size > MAX_UPLOAD_TOTAL_BYTES) {
        setUploadError("Attachments are limited to 25 MB per message.");
        break;
      }
      total += file.size;
      const kind = classifyFileKind(file);
      const previewUrl = kind === "image" ? URL.createObjectURL(file) : undefined;
      next.push({ id: randomId("up"), file, kind, ...(previewUrl ? { previewUrl } : {}) });
    }
    if (next.length > 0) setPendingUploads((prev) => [...prev, ...next]);
  };

  const removePendingUpload = (id: string) => {
    setPendingUploads((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  };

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
    const hasFiles = !textOverride && pendingUploads.length > 0;
    if ((!text && !hasFiles) || !client || app.demo || sending || sendingRef.current) return;
    sendingRef.current = true;

    const chatId = activeChatId ?? randomId("chat");
    if (!activeChatId) selectChat(chatId);

    const turnId = randomId("t");
    const now = new Date().toISOString();
    const messageBody = text || `Attached ${pendingUploads.length} ${pendingUploads.length === 1 ? "file" : "files"}.`;
    const uploadsToSend = textOverride ? [] : [...pendingUploads];

    setInput("");
    setPendingUploads([]);
    setUploadError(null);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setSending(true);
    awaitingSinceRef.current = Date.now();
    setAwaitingReply(true);

    // 0ms optimistic render: show user bubble AND sidebar entry immediately before any network calls
    setOptimisticChats((prev) => {
      const existing = prev.find((c) => c.id === chatId);
      const nextEntry: RecentChatSummary = {
        id: chatId,
        title: existing?.title ?? messageBody.slice(0, 72),
        updated_at: now,
        spent_usd: existing?.spent_usd ?? 0,
        last_preview: messageBody.slice(0, 90),
      };
      const next = [nextEntry, ...prev.filter((c) => c.id !== chatId)];
      saveOptimisticChats(app.repo, next);
      return next;
    });
    setOptimisticTurns((prev) => [
      ...prev,
      {
        id: turnId,
        role: "user",
        actor: "you",
        at: now,
        text: messageBody,
      },
    ]);

    try {
      const uploadedAttachments: ChatAttachment[] = [];
      if (uploadsToSend.length > 0) {
        const mediaBatch: { path: string; bytes: Uint8Array }[] = [];
        for (const u of uploadsToSend) {
          const safeName = sanitizeFileName(u.file.name);
          const mediaPath = `chats/${chatId}/uploads/${turnId}/${safeName}`;
          const bytes = new Uint8Array(await u.file.arrayBuffer());
          mediaBatch.push({ path: mediaPath, bytes });
          uploadedAttachments.push({
            name: u.file.name,
            mime: u.file.type || "application/octet-stream",
            size: u.file.size,
            path: mediaPath,
            kind: u.kind,
          });
          if (u.previewUrl) URL.revokeObjectURL(u.previewUrl);
        }
        await client.uploadMediaFiles(mediaBatch, `chat-upload: ${chatId}/${turnId}`);
        setOptimisticTurns((prev) =>
          prev.map((t) => (t.id === turnId ? { ...t, attachments: uploadedAttachments } : t)),
        );
      }

      const envId = randomId("inb");
      await client.writeInboxEnvelope({
        id: envId,
        kind: "chat_turn",
        chat_id: chatId,
        actor: "owner",
        text: messageBody,
        title: messageBody.slice(0, 72),
        ...(uploadedAttachments.length > 0 ? { attachments: uploadedAttachments } : {}),
        at: now,
      });
      if (!isWarm) {
        await client.dispatchFactoryChat("warm", { chatId, inboxId: envId });
      }
      app.bump();
    } catch (err) {
      setAwaitingReply(false);
      setUploadError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const approveSpec = async (spec: ProposedSpec, candidates: 1 | 2, retryOf: string | null = null) => {
    if (!client || app.demo) return;
    const chatId = activeChatId ?? randomId("chat");
    const key = `${chatId}:${spec.title}:${spec.version}:${retryOf ?? ""}`;
    if (approvedSpecsRef.current.has(key)) return;
    approvedSpecsRef.current.add(key);

    const now = new Date().toISOString();
    // 0ms optimistic render across Requests & Runs tabs immediately on Approve & Start
    app.recordSentRequest({
      issue: 0,
      url: `https://github.com/${app.repo ?? ""}/actions`,
      kind: spec.pipeline === "gardening" ? "tidy" : spec.pipeline === "hardening" ? "harden" : "feature",
      pipeline: spec.pipeline,
      title: spec.title,
      details: spec.spec_markdown.slice(0, 300),
      goal: spec.title,
      created_at: now,
    });
    setOptimisticTurns((prev) => [
      ...prev,
      {
        id: randomId("t"),
        role: "assistant",
        actor: "chief-of-staff",
        at: now,
        text: `Approved **${spec.title}** (${candidates === 2 ? "2× Tournament" : "1× Standard"}) — dispatching the pipeline now…`,
      },
    ]);

    try {
      const envId = randomId("inb");
      await client.writeInboxEnvelope({
        id: envId,
        kind: "approve",
        chat_id: chatId,
        spec: { ...spec, candidates },
        actor: "owner",
        at: now,
      });
      await client.dispatchFactoryChat("approve", { chatId, inboxId: envId });
      app.bump();
    } catch (err) {
      approvedSpecsRef.current.delete(key);
      setUploadError(err instanceof Error ? err.message : "Could not approve plan.");
      throw err;
    }
  };

  const applyDefinitionEdit = async (edit: ProposedDefinitionEdit) => {
    if (!client || app.demo) return;
    const chatId = activeChatId ?? randomId("chat");
    const key = `${chatId}:${edit.id}`;
    if (appliedEditsRef.current.has(key)) return;
    appliedEditsRef.current.add(key);
    try {
      const envId = randomId("inb");
      await client.writeInboxEnvelope({
        id: envId,
        kind: "apply_definition_edit",
        chat_id: chatId,
        edit,
        actor: "owner",
        at: new Date().toISOString(),
      });
      await client.dispatchFactoryChat("apply-edit", { chatId, inboxId: envId });
      app.bump();
    } catch (err) {
      appliedEditsRef.current.delete(key);
      throw err;
    }
  };

  const steerRun = async (runId: string, note: string) => {
    if (!client || app.demo || steeringRef.current) return;
    steeringRef.current = true;
    try {
      await client.writeInboxEnvelope({
        id: randomId("inb"),
        kind: "steer",
        run_id: runId,
        actor: "owner",
        note,
        at: new Date().toISOString(),
      });
    } finally {
      steeringRef.current = false;
    }
  };

  const liveForOperations = app.live.state === "ready" ? app.live.data : null;
  const operationWorld: OperationWorld | null = useMemo(
    () => (client ? { client, state: state ?? null, live: liveForOperations ?? [] } : null),
    [client, state, liveForOperations],
  );

  const mergedChats = useMemo(
    () => mergeOptimisticChats(state?.recent_chats ?? [], optimisticChats),
    [state, optimisticChats],
  );
  const groups = useMemo(() => groupByRecency(mergedChats), [mergedChats]);
  const activeTitle = chatDoc?.title ?? mergedChats.find((c) => c.id === activeChatId)?.title ?? "Chief of Staff";
  const buildSha = process.env["NEXT_PUBLIC_BUILD_SHA"] ?? "dev";

  const startNewChat = () => {
    selectChat(null);
    if (isMobile) setSidebarOpen(false);
  };

  return (
    <div
      className="chat-shell"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
      }}
    >
      {isMobile && sidebarOpen && (
        <div className="chat-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
      )}

      <aside className={`chat-sidebar ${sidebarOpen ? "open" : "closed"}`} aria-label="Chat threads">
        <div className="chat-sidebar-top">
          <button type="button" className="chat-new-btn" onClick={startNewChat}>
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
                    selectChat(c.id);
                    if (isMobile) setSidebarOpen(false);
                  }}
                >
                  {c.active_work_item && (() => {
                    // The dot says what the request is doing now, not that it once had work: a held request is red, never green.
                    const open = state?.open_items.find((i) => i.id === c.active_work_item);
                    const st = open?.status;
                    if (st === "blocked" || st === "escalated") return <span className={`chat-status-dot st-${st}`} title="This request is blocked" role="img" aria-label="This request is blocked" />;
                    // Waiting for a usage limit: a calm ring, not the green pulse of a running job and never red.
                    if (isPausedItem(open)) return <span className="chat-pause-dot" title="Paused until the usage limit resets" role="img" aria-label="Paused until the usage limit resets" />;
                    if (st === undefined || st === "running" || st === "queued") return <span className="chat-pulse-dot" />;
                    return null;
                  })()}
                  <span className="chat-thread-title" title={c.title}>{c.title}</span>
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
              <span>
                {(() => {
                  const settingsText = app.settings.state === "ready" ? (app.settings.data ?? "") : "";
                  const billing = /\bauth:\s*["']?subscription["']?/m.test(settingsText)
                    ? "subscription"
                    : /\bdriver:\s*["']?copilot["']?/m.test(settingsText) && !/\bauth:\s*["']?api_key["']?/m.test(settingsText)
                      ? "credits"
                      : "api_key";
                  const liveExtra = app.liveStreams?.state === "ready"
                    ? app.liveStreams.data
                        .filter((d) => d.kind === "work" && !state.recent_runs.some((r) => r.id === d.id))
                        .reduce((s, d) => s + d.spent_usd, 0)
                    : 0;
                  return `${formatCost(state.metrics.total_cost_usd_30d + liveExtra, billing, { compact: true })} (30d)`;
                })()}
              </span>
              <span>{state.open_items.length} open</span>
            </div>
          )}
          <div className="chat-foot-build">
            <span>Build <code>{buildSha === "dev" ? "dev" : buildSha.slice(0, 7)}</code></span>
          </div>
        </div>
      </aside>

      <main className="chat-main">
        {(!sidebarOpen || isMobile) && (
          <div className="chat-topbar">
            <button type="button" className="chat-icon-btn" onClick={() => setSidebarOpen(true)} aria-label="Open sidebar">
              <PanelLeft size={18} />
            </button>
            <span className="chat-topbar-title">{activeTitle}</span>
            <button type="button" className="chat-icon-btn" onClick={startNewChat} aria-label="New chat">
              <Plus size={18} />
            </button>
          </div>
        )}

        {dragging && (
          <div className="chat-drop-overlay">
            <Paperclip size={26} />
            <span>Drop files to attach to Chief of Staff</span>
          </div>
        )}

        <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
          <div className="chat-column">
            {emptyChat ? (
              activeChatId && chatRes.state === "loading" ? (
                <div className="chat-welcome">
                  <div className="chat-tools-pill">
                    <span className="chat-pulse-dot" />
                    <span>Loading conversation…</span>
                  </div>
                </div>
              ) : (
              <div className="chat-welcome">
                <div className="chat-welcome-icon"><Sparkles size={24} /></div>
                <h1>What should the factory work on?</h1>
                <p>Ask anything about your codebase, recent runs, or spend—drop files, request interactive visuals, tweak factory settings, or launch a pipeline.</p>
                {!(isMobile && (composerFocused || input.trim().length > 0)) && (
                  <div className="chat-starters">
                    {STARTERS.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        className="chat-starter-chip"
                        onClick={() => {
                          if (app.demo) {
                            app.toast("Demo mode is read-only — sign in to send messages to Chief of Staff.");
                            return;
                          }
                          void sendMessage(s.prompt);
                        }}
                      >
                        <strong>{s.label}</strong>
                        <span>{s.prompt}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )
            ) : (
              <>
                {mergedTurns.map((turn, turnIndex) => {
                  const launchedAfter = mergedTurns.slice(turnIndex + 1).filter((t) => t.launched_work_item).at(-1)?.launched_work_item ?? null;
                  const stoppedLaunch = launchedAfter && state?.open_items.some((i) => i.id === launchedAfter && isStoppedStatus(i.status)) ? launchedAfter : null;
                  const openItem: WorkItemDoc | null = turn.launched_work_item
                    ? state?.open_items.find((i) => i.id === turn.launched_work_item) ?? null
                    : null;
                  const recentRun = turn.launched_work_item
                    ? state?.recent_runs.find((r) => r.work_item === turn.launched_work_item) ?? null
                    : null;
                  const cardItem = openItem ?? (recentRun
                    ? {
                        id: recentRun.work_item,
                        title: recentRun.title,
                        pipeline: recentRun.pipeline,
                        status: recentRun.outcome === "passed" ? "pr_open" : recentRun.outcome,
                        spent_usd: recentRun.cost_usd,
                        pr: recentRun.pr,
                      }
                    : null);
                  const matchingLive = turn.launched_work_item && app.live.state === "ready"
                    ? app.live.data.find((l) => l.work_item === turn.launched_work_item) ?? null
                    : null;

                  return (
                    <article key={turn.id} className={`chat-turn chat-turn-${turn.role}`}>
                      {turn.role === "user" ? (
                        <div className="chat-user-col">
                          {turn.attachments && turn.attachments.length > 0 && (
                            <div className="chat-artifacts-grid user-atts">
                              {turn.attachments.map((att) => (
                                <MediaArtifactCard
                                  key={att.path}
                                  client={client}
                                  item={att}
                                  compact
                                  onLightbox={(url, name) => setLightbox({ url, name })}
                                />
                              ))}
                            </div>
                          )}
                          <div className="chat-user-bubble">{turn.text}</div>
                        </div>
                      ) : (
                        <div className="chat-assistant-body">
                          {turn.tool_summary && <ToolAccordion pills={turn.tool_summary} />}
                          {turn.text && (
                            <div className="chat-prose">
                              <ReactMarkdown
                                remarkPlugins={[remarkGfm]}
                                rehypePlugins={[rehypeHighlight]}
                                components={{ code: CodeBlock }}
                              >
                                {turn.text}
                              </ReactMarkdown>
                            </div>
                          )}
                          {turn.artifacts && turn.artifacts.length > 0 && (
                            <div className="chat-artifacts-grid">
                              {turn.artifacts.map((art) => (
                                <MediaArtifactCard
                                  key={art.path}
                                  client={client}
                                  item={art}
                                  onLightbox={(url, name) => setLightbox({ url, name })}
                                />
                              ))}
                            </div>
                          )}
                          {turn.proposed_spec && (
                            <SpecCard
                              key={stoppedLaunch ?? "first"}
                              spec={turn.proposed_spec}
                              disabled={app.demo}
                              alreadyApproved={Boolean(launchedAfter) && !stoppedLaunch}
                              lastRunStopped={Boolean(stoppedLaunch)}
                              onApprove={(c) => approveSpec(turn.proposed_spec!, c, stoppedLaunch)}
                            />
                          )}
                          {turn.proposed_definition_edit && (
                            <DefinitionEditCard
                              edit={turn.proposed_definition_edit}
                              disabled={app.demo}
                              onApply={() => applyDefinitionEdit(turn.proposed_definition_edit!)}
                            />
                          )}
                          {cardItem && (
                            <LivePipelineCard
                              client={client}
                              item={cardItem}
                              liveId={matchingLive?.run ?? recentRun?.id ?? null}
                              billingMode={
                                recentRun?.billing_mode ??
                                (app.settings.state === "ready" && /\bauth:\s*["']?subscription["']?/m.test(app.settings.data ?? "")
                                  ? "subscription"
                                  : undefined)
                              }
                              onSteer={steerRun}
                              {...(recentRun
                                ? {
                                    onOpenXray: () =>
                                      setXray({
                                        path: `runs/${recentRun.id}/trajectories/builder-attempt-1.jsonl.gz`,
                                        title: cardItem.title,
                                      }),
                                  }
                                : {})}
                            />
                          )}
                          {turn.operations && turn.operations.length > 0 && (
                            <OperationList turnId={turn.id} turnAt={turn.at} operations={turn.operations} world={operationWorld} demo={app.demo} />
                          )}
                          {turn.pipeline_result && (
                            <PipelineResultView
                              client={client}
                              result={turn.pipeline_result}
                              status={state?.open_items.find((i) => i.id === turn.pipeline_result!.work_item_id)?.status}
                              world={operationWorld}
                              demo={app.demo}
                              paused={isPausedItem(state?.open_items.find((i) => i.id === turn.pipeline_result!.work_item_id))}
                              billingMode={
                                state?.recent_runs.find((r) => r.id === turn.pipeline_result!.run_id)?.billing_mode ??
                                (app.settings.state === "ready" && /\bauth:\s*["']?subscription["']?/m.test(app.settings.data ?? "")
                                  ? "subscription"
                                  : undefined)
                              }
                              onOpenXray={() => setXray({ path: `runs/${turn.pipeline_result!.run_id}/trajectories/builder-attempt-1.jsonl.gz`, title: turn.pipeline_result!.title })}
                              onQuickReply={(p) => void sendMessage(p)}
                              onLightbox={(url, name) => setLightbox({ url, name })}
                            />
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}

                {!liveChat && (awaitingReply || sending) && (
                  <article className="chat-turn chat-turn-assistant">
                    <div className="chat-assistant-body">
                      <div className="chat-tools">
                        <div className="chat-tools-pill">
                          <span className="chat-pulse-dot" />
                          <span>{isWarm ? "Chief of Staff is thinking…" : "Starting Chief of Staff runner (usually 15–30s)…"}</span>
                        </div>
                      </div>
                    </div>
                  </article>
                )}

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
          {uploadError && <div className="chat-upload-err">{uploadError}</div>}
          {pendingUploads.length > 0 && (
            <div className="chat-pending-atts">
              {pendingUploads.map((u) => (
                <div key={u.id} className="chat-att-chip">
                  {u.previewUrl ? (
                    <img src={u.previewUrl} alt={u.file.name} className="chat-att-thumb" />
                  ) : (
                    <AttachmentIcon kind={u.kind} />
                  )}
                  <span className="chat-att-name">{u.file.name}</span>
                  <button type="button" className="chat-att-rm" onClick={() => removePendingUpload(u.id)} aria-label={`Remove ${u.file.name}`}>
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="chat-composer">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <textarea
              ref={textareaRef}
              rows={1}
              className="chat-textarea"
              placeholder={app.demo ? "Demo: sign in to chat" : "Message Chief of Staff…"}
              value={input}
              disabled={app.demo || sending}
              onFocus={() => setComposerFocused(true)}
              onBlur={() => setComposerFocused(false)}
              onChange={(e) => handleInputChange(e.target.value)}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData?.files ?? []);
                if (files.length > 0) addFiles(files);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
            />
            <div className="chat-composer-bar">
              <button
                type="button"
                className="chat-attach-btn"
                disabled={app.demo || sending}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Attach files"
                title="Attach files, images, PDFs, or data"
              >
                <Paperclip size={17} />
              </button>
              <button
                type="button"
                className="chat-send-btn"
                disabled={app.demo || sending || (!input.trim() && pendingUploads.length === 0)}
                onClick={() => void sendMessage()}
                aria-label="Send message"
              >
                <ArrowUp size={17} />
              </button>
            </div>
          </div>
        </div>
      </main>

      {lightbox && (
        <div className="chat-lightbox" onClick={() => setLightbox(null)} role="dialog" aria-label={lightbox.name}>
          <button type="button" className="chat-lightbox-close" onClick={() => setLightbox(null)} aria-label="Close image">
            <X size={20} />
          </button>
          <img src={lightbox.url} alt={lightbox.name} onClick={(e) => e.stopPropagation()} />
        </div>
      )}

      <TrajectoryDrawer
        client={client}
        path={xray?.path ?? null}
        title={xray?.title ?? ""}
        onClose={() => setXray(null)}
      />
    </div>
  );
}
