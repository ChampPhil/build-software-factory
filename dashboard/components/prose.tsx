"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useAppOrNull } from "@/components/app";
import { parseMarkdown, repoMediaPath, type Block, type Inline } from "@/lib/markdown";
import { kindWord, shortLabel, unavailableWords } from "@/lib/evidence";

/**
 * Draws Markdown text as ordinary page elements, with no HTML pass-through and no dependency.
 *
 * It exists because the factory writes its messages, and GitHub stores pull request descriptions and
 * comments, as Markdown. Dropping that string into a `<div>` shows `##`, `**` and backticks to a
 * person. Every element here carries a class from `globals.css` (`.prose …`) and no inline style.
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
    <video className="prose-media" src={url} controls playsInline preload="metadata" />
  ) : (
    <a href={url} target="_blank" rel="noopener noreferrer" title="Open at full size">
      <img className="prose-media" src={url} alt={label} />
    </a>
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

/**
 * One run of inline pieces as React nodes. Links open in a new tab with `rel="noopener noreferrer"`.
 *
 * parts: the pieces from `parseInline`.
 */
function Inlines({ parts }: { parts: readonly Inline[] }): ReactNode {
  return parts.map((p, i) => {
    switch (p.t) {
      case "text":
        return p.v;
      case "br":
        return <br key={i} />;
      case "code":
        return <code key={i}>{p.v}</code>;
      case "strong":
        return (
          <strong key={i}>
            <Inlines parts={p.c} />
          </strong>
        );
      case "em":
        return (
          <em key={i}>
            <Inlines parts={p.c} />
          </em>
        );
      case "link":
        return (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer">
            <Inlines parts={p.c} />
          </a>
        );
      case "img":
        return <Picture key={i} src={p.src} alt={p.alt} />;
      case "sub":
        return (
          <sub key={i}>
            <Inlines parts={p.c} />
          </sub>
        );
      case "sup":
        return (
          <sup key={i}>
            <Inlines parts={p.c} />
          </sup>
        );
      case "kbd":
        return (
          <kbd key={i}>
            <Inlines parts={p.c} />
          </kbd>
        );
    }
  });
}

/**
 * One block as a React element.
 *
 * block: the block from `parseMarkdown`.
 */
function BlockView({ block }: { block: Block }): ReactNode {
  switch (block.t) {
    case "p":
      return (
        <p>
          <Inlines parts={block.c} />
        </p>
      );
    case "h": {
      // A message is never the page, so its headings start small and never become an h1 or h2.
      const Tag = block.level <= 2 ? "h3" : "h4";
      return (
        <Tag>
          <Inlines parts={block.c} />
        </Tag>
      );
    }
    case "list": {
      const items = block.items.map((it, i) => (
        <li key={i} className={it.checked === null ? undefined : "task"}>
          {it.checked !== null && <input type="checkbox" checked={it.checked} readOnly disabled aria-label={it.checked ? "Done" : "Not done"} />}
          <Inlines parts={it.c} />
          {it.sub?.map((b, j) => <BlockView key={j} block={b} />)}
        </li>
      ));
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>;
    }
    case "quote":
      return (
        <blockquote>
          {block.blocks.map((b, i) => (
            <BlockView key={i} block={b} />
          ))}
        </blockquote>
      );
    case "code":
      return (
        <pre>
          <code>{block.v}</code>
        </pre>
      );
    case "table":
      return (
        <div className="prose-table">
          <table>
            <thead>
              <tr>
                {block.head.map((c, i) => (
                  <th key={i}>
                    <Inlines parts={c} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => (
                    <td key={j}>
                      <Inlines parts={c} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "details":
      return (
        <details>
          <summary>
            <Inlines parts={block.summary} />
          </summary>
          {block.blocks.map((b, i) => (
            <BlockView key={i} block={b} />
          ))}
        </details>
      );
    case "hr":
      return <hr />;
  }
}

/**
 * Markdown text as a column of paragraphs, lists, quotes and code.
 *
 * text: the Markdown, or null for nothing.
 * breaks: keep a single newline as a line break. True for chat messages, false for a pull request description.
 * className: extra classes on the wrapper, for example `serif` to set it in the factory's typeface.
 */
export function Prose({ text, breaks = true, className }: { text: string | null | undefined; breaks?: boolean; className?: string }) {
  const blocks = parseMarkdown(text, { breaks });
  if (blocks.length === 0) return null;
  return (
    <div className={className === undefined ? "prose" : `prose ${className}`}>
      {blocks.map((b, i) => (
        <BlockView key={i} block={b} />
      ))}
    </div>
  );
}
