"use client";

import type { ReactNode } from "react";
import { parseMarkdown, type Block, type Inline } from "@/lib/markdown";

/**
 * Draws Markdown text as ordinary page elements, with no HTML pass-through and no dependency.
 *
 * It exists because the factory writes its messages, and GitHub stores pull request descriptions and
 * comments, as Markdown. Dropping that string into a `<div>` shows `##`, `**` and backticks to a
 * person. Every element here carries a class from `globals.css` (`.prose …`) and no inline style.
 */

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
        </li>
      ));
      return block.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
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
