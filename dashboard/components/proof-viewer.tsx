"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui";
import { previewLines } from "@/lib/evidence";

/**
 * The one way the dashboard shows proof: a small preview in the page, and a click that opens it large.
 *
 * Every kind of proof goes through here (a screenshot, a recording, a log, a document), so each looks
 * and behaves alike. The preview is a button: Enter or Space opens the viewer, Esc or the Close
 * button closes it, focus is kept inside while it is open and goes back to the preview afterwards.
 * Nothing is drawn larger than the file's own size, so a phone capture is never stretched.
 */

/** The preview, as a button that opens `large` in a viewer. `label` is what a screen reader hears. */
export function ProofFrame({ label, kind, preview, large, title }: { label: string; kind: "image" | "video" | "text"; preview: ReactNode; large: () => ReactNode; title?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className={`proof-thumb ${kind}`} aria-haspopup="dialog" aria-label={label} title={title ?? "Open large"} onClick={() => setOpen(true)}>
        {preview}
      </button>
      {open && <ProofViewer label={label} onClose={close}>{large()}</ProofViewer>}
    </>
  );
}

/** The large view: a modal over the page that holds whatever `children` draws. */
export function ProofViewer({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  // The page behind does not scroll while the viewer is open.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);
  return (
    <Dialog onClose={onClose} size="proof" label={label}>
      <div className="proof-viewer-head">
        <span className="proof-viewer-title">{label}</span>
        <button className="btn small" type="button" onClick={onClose} data-autofocus>
          Close
        </button>
      </div>
      <div className="proof-viewer-body">{children}</div>
    </Dialog>
  );
}

/** A picture, small in the page and large in the viewer. Never drawn bigger than its own size. */
export function ProofImage({ url, alt, label }: { url: string; alt: string; label: string }) {
  return <ProofFrame label={label} kind="image" preview={<img src={url} alt={alt} />} large={() => <img className="proof-large-img" src={url} alt={alt} />} />;
}

/** A log or document: a short preview in the page, all of it in the viewer. Markdown is drawn as Markdown by the caller. */
export function ProofText({ text, label, whole }: { text: string; label: string; whole?: () => ReactNode }) {
  return (
    <ProofFrame
      label={label}
      kind="text"
      preview={<pre className="proof-text-preview">{previewLines(text)}</pre>}
      large={() => whole?.() ?? <pre className="proof-text-full">{text}</pre>}
    />
  );
}
