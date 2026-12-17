"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { GitHubClient } from "@/lib/github";
import type { RunAttemptRecord, RunProofMedia } from "@/lib/types";
import { dur, formatCost } from "@/lib/view";
import { JsxSandbox } from "./jsx-sandbox";
import { checkWords, guardrailsRan, stepsRan, triesWord } from "@/lib/run-words";

export interface GroupedRunMedia {
  readonly interactive: readonly RunProofMedia[];
  readonly visuals: readonly RunProofMedia[];
  readonly videos: readonly RunProofMedia[];
  readonly logs: readonly RunProofMedia[];
}

export function groupRunMedia(attempts: readonly RunAttemptRecord[] | undefined): GroupedRunMedia {
  const seen = new Set<string>();
  const interactive: RunProofMedia[] = [];
  const visuals: RunProofMedia[] = [];
  const videos: RunProofMedia[] = [];
  const logs: RunProofMedia[] = [];

  for (const a of attempts ?? []) {
    for (const m of a.media ?? []) {
      if (seen.has(m.path)) continue;
      seen.add(m.path);
      if (m.kind === "jsx") interactive.push(m);
      else if (m.kind === "image" || m.kind === "svg") visuals.push(m);
      else if (m.kind === "video") videos.push(m);
      else logs.push(m);
    }
  }
  return { interactive, visuals, videos, logs };
}

function JsxMediaCard({
  client,
  media,
  highlighted,
}: {
  readonly client: GitHubClient;
  readonly media: RunProofMedia;
  readonly highlighted: boolean;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let alive = true;
    client
      .mediaFile(media.path)
      .then(async (blob) => {
        if (!alive) return;
        if (!blob) {
          setError("This interactive proof could not be found for this run.");
          return;
        }
        setCode(await blob.text());
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : "Could not load interactive visualization.");
      });
    return () => { alive = false; };
  }, [client, media.path]);

  useEffect(() => {
    if (highlighted && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlighted, code]);

  const title = media.caption?.trim() || media.name.replace(/\.(jsx|tsx)$/i, "");
  return (
    <div ref={cardRef} className={`run-media-card${highlighted ? " highlighted" : ""}`}>
      {error && <p className="muted small">{error}</p>}
      {!error && code === null && <p className="muted small">Loading interactive visualization&hellip;</p>}
      {code !== null && <JsxSandbox code={code} title={title} />}
    </div>
  );
}

function ImageMediaCard({ client, media }: { readonly client: GitHubClient; readonly media: RunProofMedia }) {
  const [url, setUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    client
      .mediaFile(media.path)
      .then((blob) => {
        if (!alive || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, media.path]);

  const caption = media.caption?.trim() || media.name;
  return (
    <figure className="run-proof-figure">
      {url ? (
        <button type="button" className="run-proof-img-btn" onClick={() => setZoom((z) => !z)} aria-label={`Toggle zoom for ${caption}`}>
          <img src={url} alt={caption} className={zoom ? "zoomed" : undefined} />
        </button>
      ) : (
        <div className="run-proof-placeholder muted small">Loading {media.name}&hellip;</div>
      )}
      <figcaption className="muted small">
        <span>{caption}</span> · <span>{media.role}</span>
      </figcaption>
    </figure>
  );
}

function VideoMediaCard({ client, media }: { readonly client: GitHubClient; readonly media: RunProofMedia }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let objectUrl: string | null = null;
    client
      .mediaFile(media.path)
      .then((blob) => {
        if (!alive || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, media.path]);

  return (
    <figure className="run-proof-figure">
      {url ? (
        <video src={url} controls preload="metadata" className="run-proof-video" />
      ) : (
        <div className="run-proof-placeholder muted small">Loading {media.name}&hellip;</div>
      )}
      <figcaption className="muted small">{media.caption?.trim() || media.name}</figcaption>
    </figure>
  );
}

function LogMediaRow({ client, media }: { readonly client: GitHubClient; readonly media: RunProofMedia }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);

  async function toggle() {
    if (!open && text === null) {
      const blob = await client.mediaFile(media.path).catch(() => null);
      setText(blob ? await blob.text() : "Unable to load file.");
    }
    setOpen((v) => !v);
  }

  return (
    <div className="run-log-item">
      <button type="button" className="run-log-toggle" onClick={() => void toggle()}>
        <span>{media.name}</span>
        <span className="muted small">{media.role} · {open ? "Hide" : "Inspect"}</span>
      </button>
      {open && <pre className="run-log-pre">{text ?? "Loading..."}</pre>}
    </div>
  );
}

/** What really ran: the build and the check, and a guardrail kind only if it ran. */
export function WhatRan({ tries, gates }: { readonly tries: readonly RunAttemptRecord[] | undefined; readonly gates: Readonly<Record<string, string>> | null }) {
  const steps = [...stepsRan(tries), ...guardrailsRan(gates)];
  if (steps.length === 0) return null;
  return (
    <>
      <h2 className="sect">What ran{(tries?.length ?? 0) > 1 ? `, in ${triesWord(tries?.length ?? 0)}` : ""}</h2>
      <div className="chat-gate-row">
        {steps.map((s) => (
          <span key={s.label} className={`chat-gate g-${s.tone}`}>{s.label}: {s.result}</span>
        ))}
      </div>
    </>
  );
}

export function RunProofGallery({
  client,
  attempts,
  highlightArtifact,
}: {
  readonly client: GitHubClient | null;
  readonly attempts: readonly RunAttemptRecord[] | undefined;
  readonly highlightArtifact?: string | null | undefined;
}) {
  const grouped = useMemo(() => groupRunMedia(attempts), [attempts]);
  const hasAttempts = (attempts?.length ?? 0) > 0;
  const hasAnyMedia =
    grouped.interactive.length > 0 ||
    grouped.visuals.length > 0 ||
    grouped.videos.length > 0 ||
    grouped.logs.length > 0;

  if (!hasAttempts && !hasAnyMedia) return null;

  return (
    <div className="run-proof-gallery">
      {client && grouped.interactive.length > 0 && (
        <>
          <h2 className="sect">Interactive visualizations</h2>
          <div className="run-interactive-list">
            {grouped.interactive.map((m) => (
              <JsxMediaCard
                key={m.path}
                client={client}
                media={m}
                highlighted={Boolean(highlightArtifact && (m.name === highlightArtifact || m.path.endsWith(`/${highlightArtifact}`)))}
              />
            ))}
          </div>
        </>
      )}

      {client && grouped.visuals.length > 0 && (
        <>
          <h2 className="sect">Visual proof</h2>
          <div className="run-visual-grid">
            {grouped.visuals.map((m) => (
              <ImageMediaCard key={m.path} client={client} media={m} />
            ))}
          </div>
        </>
      )}

      {client && grouped.videos.length > 0 && (
        <>
          <h2 className="sect">Recordings</h2>
          <div className="run-visual-grid">
            {grouped.videos.map((m) => (
              <VideoMediaCard key={m.path} client={client} media={m} />
            ))}
          </div>
        </>
      )}

      {client && grouped.logs.length > 0 && (
        <>
          <h2 className="sect">Proof transcripts and logs</h2>
          <div className="run-log-list">
            {grouped.logs.map((m) => (
              <LogMediaRow key={m.path} client={client} media={m} />
            ))}
          </div>
        </>
      )}

      {hasAttempts && (
        <>
          <h2 className="sect">Each try</h2>
          <div className="run-attempts-list">
            {(attempts ?? []).map((a) => (
              <div key={`${a.attempt}-${a.candidate ?? "main"}`} className="run-attempt-card">
                <div className="run-attempt-head">
                  <strong>Try {a.attempt}{a.candidate ? ` (version ${a.candidate})` : ""}: the check {checkWords(a.verifier_verdict).toLowerCase()}</strong>
                  <span className="muted small">
                    {dur(a.duration_sec) ? `${dur(a.duration_sec)} · ` : ""}
                    {formatCost(a.cost_usd, (a as unknown as { billing_mode?: string }).billing_mode, { compact: true })}
                  </span>
                </div>
                {a.builder_report.trim() && (
                  <p className="run-attempt-body"><strong>What the builder said:</strong> {a.builder_report}</p>
                )}
                {a.verifier_breakdown.trim() && (
                  <p className="run-attempt-body"><strong>What the check found:</strong> {a.verifier_breakdown}</p>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
