"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";
import { formatCost, outcomeName, outcomeTone, statusName, toneOf, usd } from "@/lib/view";
import { blockWords, breakerWords, heldRunWords } from "@/lib/blocked";
import type { Blocked, HardeningBreaker } from "@/lib/types";

/**
 * The small shared pieces. Every look is a class in globals.css; nothing here
 * carries an inline style except a width that is data (a bar's fill).
 */

export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 26 26" aria-hidden="true">
      <rect x="1" y="1" width="24" height="24" rx="7" fill="currentColor" />
      <path d="M10 8.2v9.6l7.6-4.8z" fill="var(--paper)" />
    </svg>
  );
}

export function Check() {
  return (
    <svg className="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="8" fill="var(--done)" />
      <path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="var(--sheet)" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Cross() {
  return (
    <svg className="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="8" fill="var(--stop)" />
      <path d="M5.5 5.5l5 5m0-5l-5 5" stroke="var(--sheet)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** Nobody could check this. Amber with a question mark: not the red of a failure. */
export function Unchecked() {
  return (
    <svg className="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="8" fill="var(--care)" />
      <path d="M6.1 6.2c0-1 .8-1.7 1.9-1.7s1.9.7 1.9 1.6c0 1.5-1.9 1.4-1.9 3" stroke="var(--sheet)" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      <circle cx="8" cy="11.6" r=".95" fill="var(--sheet)" />
    </svg>
  );
}

export function Pending() {
  return (
    <svg className="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7" fill="none" stroke="var(--ink-3)" strokeWidth="2" strokeDasharray="3 3" />
    </svg>
  );
}

/** Two calm bars: waiting on purpose, nothing wrong. Never the colour of a stop or the pulse of a running job. */
export function PauseMark() {
  return (
    <svg className="ic pause-mark" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="8" fill="var(--ink-3)" opacity=".22" />
      <rect x="5.2" y="4.6" width="2" height="6.8" rx=".7" fill="var(--ink-2)" />
      <rect x="8.8" y="4.6" width="2" height="6.8" rx=".7" fill="var(--ink-2)" />
    </svg>
  );
}

export const Spin = () => <span className="spinner" aria-hidden="true" />;

export function SearchIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function Chev() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Ext() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M5 2H2v8h8V7M7 2h3v3M10 2L5.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function PlayIcon() {
  return (
    <svg width="30" height="34" viewBox="0 0 30 34" aria-hidden="true">
      <path d="M2 2.5v29L28 17z" fill="#111" />
    </svg>
  );
}

/** A link that leaves the dashboard, marked as one. */
export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="out" href={href} target="_blank" rel="noopener noreferrer">
      {children} <Ext />
    </a>
  );
}

/** `blocked`: when the request is held, the badge says so in the shared words instead of "Queued" or "Running". */
export function Badge({ status, blocked }: { status: string; blocked?: Blocked | undefined }) {
  if (blocked !== undefined) {
    const words = blockWords(blocked);
    return (
      <span className="badge you" title={words.status}>
        {blocked.kind === "settings" ? "Needs setup" : blocked.kind === "budget" ? "Budget cap" : "Blocked"}
      </span>
    );
  }
  if (status === "paused") {
    return (
      <span className="badge calm">
        <PauseMark />
        Paused
      </span>
    );
  }
  return <span className={`badge ${toneOf(status)}`}>{statusName(status)}</span>;
}

/**
 * A run that opened a pull request is "Opened PR #N", whatever the run's own
 * outcome says: the work exists and is waiting, which is not a failure.
 */
export function OutcomeBadge({ outcome, pr, blocked }: { outcome: string; pr?: number | null | undefined; blocked?: Blocked | undefined }) {
  const held = heldRunWords(outcome, blocked);
  if (held !== null) return <span className="badge you">{held}</span>;
  if (pr != null && (outcome === "failed" || outcome === "draft_pr")) {
    return <span className="badge">Opened PR #{pr}</span>;
  }
  if (outcome === "running") {
    return (
      <span className="badge busy">
        <Spin />
        Running
      </span>
    );
  }
  if (outcome === "paused") {
    return (
      <span className="badge calm">
        <PauseMark />
        Paused
      </span>
    );
  }
  return <span className={`badge ${outcomeTone(outcome)}`}>{outcomeName(outcome)}</span>;
}

/** The hardening breaker's sentence, shown on Spend and Factory when it has tripped; nothing otherwise. */
export function BreakerNote({ breaker }: { breaker: HardeningBreaker | undefined }) {
  const words = breakerWords(breaker);
  if (words === null) return null;
  return (
    <p className="warn" role="status">
      {words}
    </p>
  );
}

/** "Attempt 2 of 3" as a counter running out. */
export function Tries({ attempt, of }: { attempt: number; of: number }) {
  return (
    <span className="tries" role="img" aria-label={`attempt ${attempt} of ${of}`}>
      {Array.from({ length: Math.max(of, attempt) }, (_, i) => (
        <i key={i} className={i < attempt - 1 ? "used" : i === attempt - 1 ? "now" : ""} />
      ))}
    </span>
  );
}

/** A filled bar with an optional line the fill must not cross. */
export function Bar({ fraction, mark, label, size }: { fraction: number; mark?: number; label: string; size?: "big" }) {
  const f = Math.max(0, Math.min(1, fraction));
  return (
    <div className={size === "big" ? "rail-bar big" : "rail-bar"} role="img" aria-label={label}>
      <i style={{ width: `${f * 100}%` }} />
      {mark !== undefined && <b style={{ left: `${Math.max(0, Math.min(1, mark)) * 100}%` }} />}
    </div>
  );
}

export function Loading({ what }: { what: string }) {
  return (
    <p className="loading" role="status">
      <Spin /> Reading {what}
    </p>
  );
}

/**
 * A grey bar standing where text will be, so a page keeps its final shape while it loads and never
 * shows a raw id or the word "nothing" for something that simply has not arrived.
 *
 * size: roughly how much text it stands for. `head` is a page heading.
 */
export function Skel({ size = "mid" }: { size?: "short" | "mid" | "long" | "head" }) {
  return <span className={`skel ${size}`} aria-hidden="true" />;
}

/**
 * The one look for "there is nothing here". It states the fact in one line, says in a smaller line
 * what will appear here, and carries the next action as a real button, so every empty list on every
 * page looks the same and none of them looks like an error.
 *
 * title: the one-line fact, for example "Nothing is waiting on you."
 * children: the smaller explanation and, optionally, the action.
 */
export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Check />
      <div>
        <p className="empty-title">{title}</p>
        {children !== undefined && <div className="empty-note">{children}</div>}
      </div>
    </div>
  );
}

/**
 * A section heading with the number of things under it on the right and a hairline above, so
 * sections are told apart by structure and not by a slightly different grey.
 *
 * id: the heading's id, for `aria-labelledby`.
 * count: how many things are listed, or undefined to show none.
 */
export function Part({ id, children, count }: { id?: string; children: ReactNode; count?: number }) {
  return (
    <h2 className="part" {...(id === undefined ? {} : { id })}>
      <span>{children}</span>
      {count !== undefined && count > 0 && <span className="part-count">{count}</span>}
    </h2>
  );
}

/** A failure says what happened and offers the one thing that might fix it. */
export function Problem({ error, retry }: { error: string; retry?: () => void }) {
  return (
    <div className="callout stop" role="alert">
      <p>{error}</p>
      {retry !== undefined && (
        <div className="acts">
          <button className="btn small" type="button" onClick={retry}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * A modal. Escape and the scrim close it; focus moves into it on open and goes
 * back where it was on close, so a keyboard user is never left on a button
 * that no longer exists.
 */
export function Dialog({
  title,
  onClose,
  children,
  size,
  label,
}: {
  title?: string;
  onClose: () => void;
  children: ReactNode;
  size?: "small" | "sheet" | "pal" | "drawer" | "proof";
  label?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Kept in a ref so a parent that re-renders (the dashboard does, every few seconds) with a new
  // `onClose` does not run this again, which would pull focus back to the first button.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const focusable = (): HTMLElement[] =>
      Array.from(box.current?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, video[controls], [tabindex]:not([tabindex="-1"])') ?? []);
    const target = box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>("input, textarea, select, button");
    target?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      // Tab stays inside the dialog: from the last control it goes to the first, and back.
      if (e.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const at = document.activeElement;
      if (!box.current?.contains(at)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, []);
  return (
    <>
      <div className="scrim" onClick={() => closeRef.current()} aria-hidden="true" />
      <div ref={box} className={`dialog${size === undefined ? "" : ` ${size}`}`} role="dialog" aria-modal="true" aria-label={label ?? title}>
        {title !== undefined && <h2>{title}</h2>}
        {children}
      </div>
    </>
  );
}

/** Grows with what is typed, up to the CSS max-height. */
export function autoGrow(el: HTMLTextAreaElement | null): void {
  if (el === null) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/**
 * A cost with its words, true for the plan: "$1.46 spent so far" on an API key, "Included" with its estimate on a plan.
 *
 * cost: the recorded figure.
 * billing: the plan, from `useBilling`.
 * label: the words after a real amount, such as "spent so far".
 */
export function Cost({ cost, billing, label }: { cost: number | null | undefined; billing: string; label: string }) {
  return billing === "api_key" ? (
    <>
      <b>{usd(cost)}</b> {label}
    </>
  ) : (
    <b>{formatCost(cost, billing)}</b>
  );
}
