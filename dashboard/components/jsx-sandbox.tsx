"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Check, Code2, Copy, Eye, Maximize2, Minimize2 } from "lucide-react";

let runtimePromise: Promise<string> | null = null;

function loadSandboxRuntime(): Promise<string> {
  if (!runtimePromise) {
    runtimePromise = fetch("/sandbox-runtime.js")
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .catch((err) => {
        runtimePromise = null;
        throw err;
      });
  }
  return runtimePromise;
}

function readThemeVars(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const cs = getComputedStyle(document.documentElement);
  const keys = ["--paper", "--sheet", "--ink", "--ink-2", "--ink-3", "--rule", "--you", "--you-wash", "--done", "--warn", "--mono", "--voice"];
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = cs.getPropertyValue(k).trim();
    if (v) out[k] = v;
  }
  return out;
}

export function buildSandboxSrcDoc(opts: {
  readonly id: string;
  readonly code: string;
  readonly runtimeJs: string;
  readonly themeVars: Readonly<Record<string, string>>;
}): string {
  const cssVars = Object.entries(opts.themeVars)
    .map(([k, v]) => `${k}:${v};`)
    .join("");
  // Escape closing </script> tags safely inside inline script blocks
  const safeRuntime = opts.runtimeJs.replace(/<\/script>/gi, "<\\/script>");
  const encodedCode = JSON.stringify(opts.code).replace(/<\/script>/gi, "<\\/script>");
  const encodedId = JSON.stringify(opts.id);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;" />
<style>
  :root { ${cssVars} }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--sheet, #ffffff);
    color: var(--ink, #171717);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 14px;
    line-height: 1.5;
  }
  #root { padding: 14px; }
  button, input, select { font: inherit; color: inherit; }
</style>
</head>
<body>
<div id="root"></div>
<script>${safeRuntime}</script>
<script>
(function() {
  var widgetId = ${encodedId};
  var source = ${encodedCode};
  function post(payload) {
    try { window.parent.postMessage(Object.assign({ id: widgetId }, payload), "*"); } catch (_) {}
  }
  function reportHeight() {
    var h = Math.max(120, Math.min(900, Math.ceil(document.documentElement.scrollHeight)));
    post({ type: "bsf-jsx-height", height: h });
  }
  try {
    var sb = window.__BSF_SANDBOX__;
    if (!sb) throw new Error("Sandbox runtime did not load.");
    var React = sb.React;
    var stripped = source
      .replace(/^\\s*import\\s+[\\s\\S]*?from\\s+["'][^"']+["'];?\\s*$/gm, "")
      .replace(/^\\s*export\\s+default\\s+/m, "const __DefaultExport__ = ");
    var compiled = sb.transform(stripped, { transforms: ["jsx", "typescript"], production: true }).code;
    var factory = new Function(
      "React", "useState", "useEffect", "useMemo", "useCallback", "useRef", "useReducer", "Fragment",
      compiled + "\\nreturn typeof __DefaultExport__ !== 'undefined' ? __DefaultExport__ : (typeof App !== 'undefined' ? App : null);"
    );
    var Comp = factory(
      React, React.useState, React.useEffect, React.useMemo, React.useCallback, React.useRef, React.useReducer, React.Fragment
    );
    if (typeof Comp !== "function") {
      throw new Error("JSX artifact must export a default React component (export default function App() { ... }).");
    }
    var root = sb.createRoot(document.getElementById("root"));
    root.render(React.createElement(Comp));
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(reportHeight).observe(document.body);
    }
    setTimeout(reportHeight, 60);
    setTimeout(reportHeight, 250);
  } catch (err) {
    var msg = err && err.message ? err.message : String(err);
    document.getElementById("root").innerHTML = '<pre style="color:#b91c1c;white-space:pre-wrap;margin:0;font-size:12px;">' + msg.replace(/</g, "&lt;") + '</pre>';
    post({ type: "bsf-jsx-error", message: msg });
    reportHeight();
  }
})();
</script>
</body>
</html>`;
}

export function JsxSandbox({ code, title }: { readonly code: string; readonly title?: string }) {
  const widgetId = useId();
  const [mode, setMode] = useState<"preview" | "code">("preview");
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [height, setHeight] = useState(260);
  const [runtimeJs, setRuntimeJs] = useState<string | null>(null);
  const [runtimeErr, setRuntimeErr] = useState<string | null>(null);
  const [renderErr, setRenderErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadSandboxRuntime()
      .then((js) => { if (alive) setRuntimeJs(js); })
      .catch((err) => { if (alive) setRuntimeErr(err instanceof Error ? err.message : "Could not load sandbox runtime."); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { id?: string; type?: string; height?: number; message?: string } | null;
      if (!data || data.id !== widgetId) return;
      if (data.type === "bsf-jsx-height" && typeof data.height === "number") {
        setHeight(Math.max(120, Math.min(900, data.height)));
      } else if (data.type === "bsf-jsx-error" && typeof data.message === "string") {
        setRenderErr(data.message);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [widgetId]);

  const [themeEpoch, setThemeEpoch] = useState(0);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const bump = () => setThemeEpoch((n) => n + 1);
    const obs = new MutationObserver(bump);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener("change", bump);
    return () => {
      obs.disconnect();
      mq?.removeEventListener("change", bump);
    };
  }, []);

  const srcDoc = useMemo(() => {
    if (!runtimeJs) return null;
    void themeEpoch;
    return buildSandboxSrcDoc({ id: widgetId, code, runtimeJs, themeVars: readThemeVars() });
  }, [widgetId, code, runtimeJs, themeEpoch]);

  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_600);
    }
  };

  return (
    <div className={`jsx-card ${expanded ? "jsx-expanded" : ""}`}>
      <div className="jsx-card-bar">
        <span className="jsx-card-title">{title || "Interactive visualization"}</span>
        <div className="jsx-card-acts">
          <div className="chat-seg" role="group" aria-label="View mode">
            <button type="button" className={mode === "preview" ? "on" : ""} onClick={() => setMode("preview")}>
              <Eye size={12} /> Preview
            </button>
            <button type="button" className={mode === "code" ? "on" : ""} onClick={() => setMode("code")}>
              <Code2 size={12} /> Code
            </button>
          </div>
          <button type="button" className="chat-copy-btn" onClick={copy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            className="chat-copy-btn"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? "Exit fullscreen" : "Expand visualization"}
          >
            {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      {mode === "code" ? (
        <pre className="jsx-code-pre"><code>{code}</code></pre>
      ) : runtimeErr ? (
        <div className="jsx-err">Interactive runtime unavailable ({runtimeErr}). Switch to Code to inspect.</div>
      ) : !srcDoc ? (
        <div className="jsx-loading">Loading interactive preview…</div>
      ) : (
        <>
          {renderErr && <div className="jsx-err">Render error: {renderErr}</div>}
          <iframe
            className="jsx-frame"
            title={title || "Interactive JSX visualization"}
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            style={{ height: expanded ? "calc(100vh - 110px)" : `${height}px` }}
          />
        </>
      )}
    </div>
  );
}
