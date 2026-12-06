"use client";

/**
 * Telling the person what changed when they are not looking at the page: the
 * tab title and the favicon carry the count of things waiting on them, and,
 * if they turned it on, a browser notification says when a run finishes,
 * stops, or needs them.
 */
import { useEffect, useRef, useState } from "react";
import type { Need } from "./view";

const KEY = "bsf:notify";

export function notifyEnabled(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(KEY) === "on" && "Notification" in window && Notification.permission === "granted";
  } catch {
    return false;
  }
}

/** Turn notifications on (asking the browser) or off. Returns whether they are on. */
export async function setNotify(on: boolean): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  if (!on) {
    window.localStorage.setItem(KEY, "off");
    return false;
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  window.localStorage.setItem(KEY, permission === "granted" ? "on" : "off");
  return permission === "granted";
}

export function useNotifySetting(): readonly [boolean, (on: boolean) => void, boolean] {
  const [on, setOn] = useState(false);
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    setSupported(typeof window !== "undefined" && "Notification" in window);
    setOn(notifyEnabled());
  }, []);
  return [on, (want: boolean) => void setNotify(want).then(setOn), supported] as const;
}

/** What changed between two looks: the notifications to send. Pure, for tests. */
export function changes(
  before: { readonly needs: readonly string[]; readonly running: readonly string[] },
  after: { readonly needs: readonly string[]; readonly running: readonly string[] },
  title: (id: string) => string,
): readonly string[] {
  const out: string[] = [];
  for (const n of after.needs) if (!before.needs.includes(n)) out.push(`Needs you: ${title(n)}`);
  for (const r of before.running) if (!after.running.includes(r) && !after.needs.includes(r)) out.push(`Finished running: ${title(r)}`);
  return out;
}

function badge(count: number): string | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const g = c.getContext("2d");
  if (g === null) return null;
  g.fillStyle = "#16181b";
  g.beginPath();
  g.roundRect(4, 4, 56, 56, 14);
  g.fill();
  g.fillStyle = "#2340d6";
  g.beginPath();
  g.arc(46, 18, 16, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#ffffff";
  g.font = "bold 22px system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(count > 9 ? "9+" : String(count), 46, 19);
  return c.toDataURL("image/png");
}

/**
 * Keep the title, the favicon and (if on) notifications in step with what
 * needs the person and what is running.
 */
export function useAttentionSignals(needs: readonly { readonly id: string; readonly title: string }[], running: readonly { readonly id: string; readonly title: string }[]): void {
  const last = useRef<{ needs: readonly string[]; running: readonly string[] } | null>(null);
  const baseTitle = useRef<string | null>(null);
  const baseIcon = useRef<string | null>(null);
  const needIds = needs.map((n) => n.id).join("|");
  const runIds = running.map((r) => r.id).join("|");
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (baseTitle.current === null) baseTitle.current = document.title.replace(/^\(\d+\+?\) /, "");
    const count = needs.length;
    document.title = count > 0 ? `(${count}) ${baseTitle.current}` : baseTitle.current;
    const link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    if (link !== null) {
      if (baseIcon.current === null) baseIcon.current = link.href;
      const url = count > 0 ? badge(count) : null;
      link.href = url ?? baseIcon.current;
    }
    const now = { needs: needs.map((n) => n.id), running: running.map((r) => r.id) };
    const before = last.current;
    last.current = now;
    if (before === null || !notifyEnabled()) return;
    const names = new Map([...needs, ...running].map((x) => [x.id, x.title]));
    for (const text of changes(before, now, (id) => names.get(id) ?? "a request")) {
      try {
        new Notification("Software factory", { body: text, tag: text });
      } catch {
        /* a browser that refuses is a browser that refuses */
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needIds, runIds]);
}

/** A need as one id and a name a person recognises. */
export function needSignal(n: Need): { readonly id: string; readonly title: string } {
  switch (n.kind) {
    case "question":
    case "trust":
      return { id: `${n.kind}:${n.item.work_item}`, title: n.issue !== null ? `issue #${n.issue}` : n.item.work_item };
    case "review":
    case "practice":
    case "failed":
      return { id: `${n.kind}:${n.pull.number}`, title: n.pull.title };
    case "escalated":
      return { id: `${n.kind}:${n.item.work_item}`, title: n.pull?.title ?? n.item.work_item };
    case "stalled":
    case "blocked":
      return { id: `${n.kind}:${n.item.work_item}`, title: n.item.work_item };
    case "outside":
    case "ask":
      return { id: `${n.kind}:${n.issue.number}`, title: n.issue.title };
    case "candidate":
      return { id: `${n.kind}:${n.candidate.id}`, title: n.candidate.problem_class };
  }
}
