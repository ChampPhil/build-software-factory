"use client";

import { useEffect, useId, useState } from "react";

/**
 * A Mermaid diagram, drawn the way GitHub draws one on the pull request.
 *
 * Mermaid is large, so it is loaded only when a page has a diagram. It runs
 * with `securityLevel: "strict"`: a diagram's text cannot add links, HTML or
 * click handlers, because the text comes from agents. While it loads, and if
 * the source does not parse, the source itself is shown, so nothing is lost.
 *
 * source: the Mermaid text, as written in a ```mermaid block.
 */
export function Diagram({ source }: { source: string }) {
  const id = `d${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", fontFamily: "inherit" });
        const out = await mermaid.render(id, source);
        if (alive) setSvg(out.svg);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [id, source]);
  if (svg === null) {
    return (
      <figure className="diagram" aria-busy={!failed}>
        <pre>
          <code>{source}</code>
        </pre>
        {failed && <figcaption className="caption">This diagram could not be drawn, so its source is shown.</figcaption>}
      </figure>
    );
  }
  // Mermaid's own output, made under its strict security level from text with no HTML in it.
  return <figure className="diagram" role="img" dangerouslySetInnerHTML={{ __html: svg }} />;
}
