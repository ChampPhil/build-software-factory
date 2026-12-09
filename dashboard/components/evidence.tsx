"use client";

import { useEffect, useState } from "react";
import type { GitHubClient } from "@/lib/github";
import { evidenceOf, shortLabel, unavailableWords, type EvidenceItem } from "@/lib/evidence";
import type { StoredRoleReport } from "@/lib/types";
import { Check, Cross, PlayIcon } from "@/components/ui";
import { ProofFrame, ProofImage, ProofText } from "@/components/proof-viewer";
import { Prose } from "@/components/prose";

/**
 * The proof a verifier kept: the recording first, then stills. Files live on
 * the media ref and are read as blobs with the same sign-in, so a private
 * repository's proof plays here when GitHub's own page can only link to it.
 */

const size = (b: number | null): string => (b === null ? "" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const clock = (s: number | null): string => (s === null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

/** A file from the media ref as an object URL. `retry` loads it again after a failure. */
function useMedia(client: GitHubClient, path: string | null): { url: string | null; error: string | null; retry: () => void } {
  const [state, setState] = useState<{ url: string | null; error: string | null }>({ url: null, error: null });
  const [tries, setTries] = useState(0);
  const retry = (): void => {
    setState({ url: null, error: null });
    setTries((n) => n + 1);
  };
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    let made: string | null = null;
    client.mediaFile(path).then(
      (blob) => {
        if (!alive) return;
        if (blob === null) {
          setState({ url: null, error: "This file is no longer kept." });
          return;
        }
        made = URL.createObjectURL(blob);
        setState({ url: made, error: null });
      },
      (e: unknown) => {
        if (alive) setState({ url: null, error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [client, path, tries]);
  return { ...state, retry };
}

/**
 * What stands in for a capture that cannot load: a short label and a Retry, never the caption as a link.
 *
 * words: "Screenshot: waitlist at 390px, could not load".
 */
export function Unavailable({ words, onRetry }: { words: string; onRetry: () => void }) {
  return (
    <div className="media-missing" role="group" aria-label={words}>
      <span>{words}</span>
      <button className="btn small" type="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/**
 * The words under a recording or screenshot.
 *
 * The verifier writes captions such as "FAIL: the loading screen never appears". The leading verdict
 * becomes a red cross or a green tick, so a reviewer sees the result before reading the sentence.
 *
 * text: the caption as the verifier wrote it.
 */
function Caption({ text }: { text: string }) {
  const m = /^\s*(FAIL(?:ED)?|PASS(?:ED)?)\b\s*[:\-\u2013\u2014]?\s*(.*)$/i.exec(text);
  if (m === null) return <figcaption className="caption">{text}</figcaption>;
  const failed = /^fail/i.test(m[1] ?? "");
  return (
    <figcaption className={failed ? "caption verdict-fail" : "caption verdict-pass"}>
      {failed ? <Cross /> : <Check />} <span>{m[2] === "" ? (failed ? "Failed" : "Passed") : m[2]}</span>
    </figcaption>
  );
}

/** The recording itself, in the viewer: loaded when the viewer opens, with a Retry when it cannot load. */
function FilmLarge({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const clip = useMedia(client, item.path);
  if (clip.error !== null) return <Unavailable words={unavailableWords(item.file, item.caption)} onRetry={clip.retry} />;
  if (clip.url === null) return <p className="muted">Loading the recording…</p>;
  // A recording of an interface has no speech to caption; the caption below says what it shows.
  return <video className="proof-large-video" src={clip.url} controls autoPlay playsInline />;
}

/** A recording: its first frame as a small preview with its length, and the whole recording in the viewer. */
export function Film({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const poster = useMedia(client, item.posterPath);
  const length = clock(item.seconds);
  const facts = [length, size(item.bytes)].filter((x) => x !== "").join(", ");
  return (
    <figure className="film-fig">
      <ProofFrame
        label={`Recording${length === "" ? "" : `, ${length}`}: ${item.caption}`}
        kind="video"
        title="Play the recording large"
        preview={
          <span className="film-preview">
            {poster.url !== null ? <img src={poster.url} alt="" /> : <span className="film-blank" />}
            <span className="disc"><PlayIcon /></span>
            <span className="film-facts">Recording{facts === "" ? "" : `, ${facts}`}</span>
          </span>
        }
        large={() => <FilmLarge client={client} item={item} />}
      />
      <Caption text={item.caption} />
    </figure>
  );
}

/** A screenshot: small in the page, never drawn past its own size, large in the viewer. */
export function Still({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const img = useMedia(client, item.path);
  return (
    <figure className="still">
      {img.error !== null ? (
        <Unavailable words={unavailableWords(item.file, item.caption)} onRetry={img.retry} />
      ) : img.url !== null ? (
        <ProofImage url={img.url} alt={shortLabel(item.caption)} label={`Screenshot: ${shortLabel(item.caption)}`} />
      ) : (
        <p className="muted small">Loading {shortLabel(item.caption).toLowerCase()}…</p>
      )}
      <Caption text={item.caption} />
    </figure>
  );
}

/** A file's text from the media ref. */
function useMediaText(client: GitHubClient, path: string | null): { text: string | null; error: string | null; retry: () => void } {
  const [state, setState] = useState<{ text: string | null; error: string | null }>({ text: null, error: null });
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    client.mediaFile(path).then(
      async (blob) => {
        const text = blob === null ? null : await blob.text();
        if (alive) setState(text === null ? { text: null, error: "This file is no longer kept." } : { text, error: null });
      },
      (e: unknown) => {
        if (alive) setState({ text: null, error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      alive = false;
    };
  }, [client, path, tries]);
  return {
    ...state,
    retry: () => {
      setState({ text: null, error: null });
      setTries((n) => n + 1);
    },
  };
}

const MARKDOWN = /\.(md|markdown)$/i;

/** A log or a document: its first lines in the page, all of it in the viewer. A Markdown file is drawn as Markdown there. */
export function Document({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const doc = useMediaText(client, item.path);
  const markdown = MARKDOWN.test(item.file);
  const words = `${markdown ? "Document" : "Text"}: ${item.file}`;
  return (
    <figure className="still">
      {doc.error !== null ? (
        <Unavailable words={`${words}, could not load`} onRetry={doc.retry} />
      ) : doc.text !== null ? (
        <ProofText text={doc.text} label={words} {...(markdown ? { whole: () => <Prose text={doc.text ?? ""} /> } : {})} />
      ) : (
        <p className="muted small">Loading {item.file}…</p>
      )}
      <Caption text={item.caption} />
    </figure>
  );
}

/** Everything a report kept, or nothing at all when it kept nothing. */
export function Evidence({ client, report, max, skip }: { client: GitHubClient; report: StoredRoleReport | null; max?: number; skip?: ReadonlySet<string> }) {
  const items = evidenceOf(report).filter((i) => i.kind !== "text" && skip?.has(i.file.toLowerCase()) !== true).slice(0, max ?? 99);
  if (items.length === 0) return null;
  return (
    <div className="evidence">
      {items.map((item) => (item.kind === "video" ? <Film key={item.path} client={client} item={item} /> : <Still key={item.path} client={client} item={item} />))}
    </div>
  );
}

/** The file names the given reports already show, lower-cased, so a later report leaves them out. */
export function shownBefore(reports: readonly (StoredRoleReport | null)[]): ReadonlySet<string> {
  return new Set(reports.flatMap((r) => evidenceOf(r).filter((i) => i.kind !== "text").map((i) => i.file.toLowerCase())));
}

export const hasEvidence =(report: StoredRoleReport | null): boolean => evidenceOf(report).some((i) => i.kind !== "text");
