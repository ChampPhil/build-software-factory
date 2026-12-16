"use client";

import { tidyMermaid } from "@bsf/shared";
import { useEffect, useId, useState } from "react";

/**
 * A Mermaid diagram, drawn the way GitHub draws one on the pull request.
 *
 * Mermaid is large, so it is loaded only when a page has a diagram. It runs
 * with `securityLevel: "strict"`: a diagram's text cannot add links, HTML or
 * click handlers, because the text comes from agents. While it loads, and if
 * the source does not parse, the source itself is shown, so nothing is lost.
 *
 * Two things keep a diagram that cannot be drawn from spoiling the page. Labels
 * Mermaid cannot read as written are quoted first (`tidyMermaid`). And the text
 * is checked with `mermaid.parse` before it is drawn, with Mermaid's own error
 * graphic turned off: left on, Mermaid drops that graphic ("Syntax error in
 * text") into the end of the page and leaves it there.
 *
 * source: the Mermaid text, as written in a ```mermaid block.
 */
function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
}

export function Diagram({ source }: { source: string }) {
  const id = `d${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(isDarkTheme);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const sync = () => setDark(isDarkTheme());
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener("change", sync);
    return () => {
      obs.disconnect();
      mq?.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const renderId = `${id}${dark ? "dk" : "lt"}`;
    void import("mermaid")
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral", fontFamily: "inherit", suppressErrorRendering: true });
        const text = tidyMermaid(source);
        await mermaid.parse(text);
        const out = await mermaid.render(renderId, text);
        if (alive) setSvg(out.svg);
      })
      .catch(() => {
        // Whatever Mermaid started drawing into the page is taken away again.
        document.getElementById(renderId)?.remove();
        document.getElementById(`d${renderId}`)?.remove();
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [id, source, dark]);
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
