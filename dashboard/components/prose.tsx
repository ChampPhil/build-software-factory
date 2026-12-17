"use client";

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { useAppOrNull } from "@/components/app";
import { ProofFrame, ProofImage } from "@/components/proof-viewer";
import { PlayIcon } from "@/components/ui";
import { Diagram } from "@/components/diagram";
import { readable, repoMediaPath } from "@/lib/markdown";
import { kindWord, shortLabel, unavailableWords } from "@/lib/evidence";

/**
 * Draws Markdown text as ordinary page elements, the way GitHub reads it.
 *
 * The factory writes its messages, and GitHub stores pull request descriptions and comments, as
 * Markdown. This reads them with a full CommonMark parser plus GitHub's tables, task lists and
 * strikethrough (react-markdown, remark-gfm), so the dashboard shows what GitHub shows.
 *
 * Text comes from agents and strangers, so HTML in it is passed through only after GitHub's own
 * sanitizing rules (rehype-sanitize's default schema): `<details>`, `<sub>` and `<kbd>` work, and a
 * `<script>`, an event handler or a `javascript:` link is removed. Mermaid code blocks are drawn as
 * diagrams. Every element carries a class from `globals.css` (`.prose …`) and no inline style.
 */

/**
 * An image from factory text. One stored in this repository (a `blob/<ref>/<path>`
 * address, which a private repo serves only to a signed-in person) loads through
 * the same sign-in as the rest of the dashboard; a video there plays. An image
 * from anywhere else, or one that cannot load, is a short labelled placeholder
 * ("Screenshot: waitlist at 390px, could not load" and Retry), never a link
 * whose text is the whole caption: the page's security policy does not load other hosts.
 */
function Picture({ src, alt }: { src: string; alt: string }): ReactNode {
  const app = useAppOrNull();
  const own = app === null ? null : repoMediaPath(src, app.client.repo);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const ownPath = own?.path ?? null;
  const ownRef = own?.ref ?? null;
  useEffect(() => {
    if (app === null || ownPath === null || ownRef === null) return;
    let alive = true;
    let made: string | null = null;
    app.client.mediaFile(ownPath, ownRef).then(
      (blob) => {
        if (!alive) return;
        if (blob === null) {
          setFailed(true);
          return;
        }
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [app, ownPath, ownRef, tries]);
  // Never a link whose text is the whole caption: a short labelled stand-in, with the caption (if it says more) below the picture.
  const file = own?.path ?? src.split(/[?#]/)[0] ?? src;
  const label = shortLabel(alt);
  if (own === null || url === null) {
    const words = own === null ? `${kindWord(file)}: ${label}` : failed ? unavailableWords(file, alt) : `${kindWord(file)}: ${label}, loading`;
    return (
      <span className="media-missing" role="group" aria-label={words}>
        <span>{words}</span>
        {own === null ? (
          <a href={src} target="_blank" rel="noopener noreferrer" className="prose-img-link">
            Open
          </a>
        ) : failed ? (
          <button
            className="btn small"
            type="button"
            onClick={() => {
              setFailed(false);
              setTries((n) => n + 1);
            }}
          >
            Retry
          </button>
        ) : null}
      </span>
    );
  }
  const media = /\.(mp4|webm|mov)$/i.test(own.path) ? (
    <ProofFrame
      label={`Recording: ${label}`}
      kind="video"
      title="Play the recording large"
      preview={
        <span className="film-preview">
          <video src={`${url}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} />
          <span className="disc"><PlayIcon /></span>
          <span className="film-facts">Recording</span>
        </span>
      }
      large={() => <video className="proof-large-video" src={url} controls autoPlay playsInline />}
    />
  ) : (
    <ProofImage url={url} alt={label} label={`${kindWord(file)}: ${label}`} />
  );
  return alt.trim().length > label.length + 2 ? (
    <span className="prose-figure">
      {media}
      <span className="caption">{alt}</span>
    </span>
  ) : (
    media
  );
}

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

const ALERTS: Readonly<Record<string, string>> = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" };

/**
 * GitHub's alert quotes: `> [!WARNING]` as the first line of a quote makes a coloured box with a title,
 * not a quote with the marker showing. Runs after the sanitizer, so the class names it adds are kept.
 */
export function rehypeAlerts() {
  const walk = (node: HNode): void => {
    for (const child of node.children ?? []) walk(child);
    if (node.type !== "element" || node.tagName !== "blockquote") return;
    const kids = node.children ?? [];
    const first = kids.find((c) => c.type === "element");
    if (first === undefined || first.tagName !== "p") return;
    const text = (first.children ?? [])[0];
    const m = text?.type === "text" ? /^\[!(note|tip|important|warning|caution)\][ \t]*\r?\n?/i.exec(text.value ?? "") : null;
    if (m === null || text === undefined) {
      // The factory's own status box: a quote headed "Agent status". GitHub shows it as a plain quote, so the
      // colour here comes from the first words of the line under it.
      const head = (first.children ?? []).map((c) => (c.type === "element" ? (c.children ?? []).map((g) => g.value ?? "").join("") : c.value ?? "")).join("").trim();
      if (head !== "Agent status") return;
      const next = kids.filter((c) => c.type === "element")[1];
      const said = ((next?.children ?? [])[0]?.children ?? [])[0]?.value ?? "";
      const kind = /^Ready/.test(said) ? "tip" : /^Paused/.test(said) ? "note" : /^Action needed/.test(said) ? "warning" : "caution";
      node.properties = { ...(node.properties ?? {}), className: ["alert", `alert-${kind}`] };
      kids.splice(kids.indexOf(first), 1, { type: "element", tagName: "p", properties: { className: ["alert-title"] }, children: [{ type: "text", value: "Agent status" }] });
      node.children = kids;
      return;
    }
    const kind = m[1]!.toLowerCase();
    text.value = (text.value ?? "").slice(m[0].length);
    const rest = first.children ?? [];
    if (text.value === "") rest.shift();
    // With line breaks kept, the line after the marker starts with a break element.
    if (rest[0]?.type === "element" && rest[0].tagName === "br") rest.shift();
    first.children = rest;
    if (rest.length === 0) kids.splice(kids.indexOf(first), 1);
    node.properties = { ...(node.properties ?? {}), className: ["alert", `alert-${kind}`] };
    kids.unshift({ type: "element", tagName: "p", properties: { className: ["alert-title"] }, children: [{ type: "text", value: ALERTS[kind]! }] });
    node.children = kids;
  };
  return (tree: HNode): void => walk(tree);
}

/** Links leave the dashboard in a new tab; a message's headings never outrank the page's own. */
const COMPONENTS: Components = {
  a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" />,
  img: ({ src, alt }) => (typeof src === "string" && src !== "" ? <Picture src={src} alt={alt ?? ""} /> : null),
  h1: ({ node: _n, ...p }) => <h3 {...p} />,
  h2: ({ node: _n, ...p }) => <h3 {...p} />,
  h3: ({ node: _n, ...p }) => <h4 {...p} />,
  h4: ({ node: _n, ...p }) => <h4 {...p} />,
  h5: ({ node: _n, ...p }) => <h4 {...p} />,
  h6: ({ node: _n, ...p }) => <h4 {...p} />,
  table: ({ node: _n, ...p }) => (
    <div className="prose-table">
      <table {...p} />
    </div>
  ),
  input: ({ node: _n, checked, ...p }: ComponentProps<"input"> & { node?: unknown }) => (
    <input {...p} checked={checked === true} readOnly disabled aria-label={checked === true ? "Done" : "Not done"} />
  ),
  code: ({ node: _n, className, children, ...p }) => {
    // A code block's children are its text.
    const text = typeof children === "string" ? children : Array.isArray(children) ? children.filter((c): c is string => typeof c === "string").join("") : "";
    if (/(^|\s)language-mermaid(\s|$)/.test(className ?? "")) return <Diagram source={text.replace(/\n$/, "")} />;
    return (
      <code className={className} {...p}>
        {children}
      </code>
    );
  },
};

/**
 * Markdown text as a column of paragraphs, lists, quotes, tables, code and diagrams.
 *
 * text: the Markdown, or null for nothing.
 * breaks: keep a single newline as a line break, as GitHub does in comments. False for a pull request description.
 * className: extra classes on the wrapper, for example `serif` to set it in the factory's typeface.
 */
export function Prose({ text, breaks = true, className }: { text: string | null | undefined; breaks?: boolean; className?: string }) {
  const md = readable(text);
  if (md === "") return null;
  return (
    <div className={className === undefined ? "prose" : `prose ${className}`}>
      <ReactMarkdown remarkPlugins={breaks ? [remarkGfm, remarkBreaks] : [remarkGfm]} rehypePlugins={[rehypeRaw, [rehypeSanitize, defaultSchema], rehypeAlerts]} components={COMPONENTS}>
        {md}
      </ReactMarkdown>
    </div>
  );
}
