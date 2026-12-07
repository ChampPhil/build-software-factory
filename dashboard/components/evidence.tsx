"use client";

import { useEffect, useState } from "react";
import type { GitHubClient } from "@/lib/github";
import { evidenceOf, shortLabel, unavailableWords, type EvidenceItem } from "@/lib/evidence";
import type { StoredRoleReport } from "@/lib/types";
import { Check, Cross, PlayIcon } from "@/components/ui";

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

/** A recording, with its poster and a play button until someone asks for it. */
export function Film({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const [open, setOpen] = useState(false);
  const clip = useMedia(client, open ? item.path : null);
  const poster = useMedia(client, item.posterPath);
  const length = clock(item.seconds);
  if (open && clip.error !== null) {
    return (
      <figure className="film-fig">
        <Unavailable words={unavailableWords(item.file, item.caption)} onRetry={clip.retry} />
        <Caption text={item.caption} />
      </figure>
    );
  }
  return (
    <figure className="film-fig">
      <div className={open ? "film playing" : "film"}>
        {open && clip.url !== null ? (
          // A recording of an interface has no speech to caption; the caption below says what it shows.
          <video src={clip.url} controls autoPlay playsInline />
        ) : (
          <>
            {poster.url !== null ? <img src={poster.url} alt="" /> : <div className="film-blank" />}
            <button className="play" type="button" onClick={() => setOpen(true)} aria-label={`Play the recording${length === "" ? "" : `, ${length}`}: ${item.caption}`}>
              <span className="disc">
                <PlayIcon />
              </span>
            </button>
            <div className="bar">
              <span>{open ? (clip.error ?? "Loading the recording…") : "Recording"}</span>
              <span className="track"><i /></span>
              <span>{[length, size(item.bytes)].filter((x) => x !== "").join(", ")}</span>
            </div>
          </>
        )}
      </div>
      <Caption text={item.caption} />
    </figure>
  );
}

export function Still({ client, item }: { client: GitHubClient; item: EvidenceItem }) {
  const img = useMedia(client, item.path);
  // Shown once, at the column's width; a click opens the file itself at full size. The caption sits below as a caption, and the alt text is a few words.
  return (
    <figure className="still">
      {img.error !== null ? (
        <Unavailable words={unavailableWords(item.file, item.caption)} onRetry={img.retry} />
      ) : (
        <div className="block-img">
          {img.url !== null ? (
            <a href={img.url} target="_blank" rel="noopener noreferrer" title="Open at full size">
              <img src={img.url} alt={shortLabel(item.caption)} />
            </a>
          ) : (
            <p className="muted small">Loading {shortLabel(item.caption).toLowerCase()}…</p>
          )}
        </div>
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
